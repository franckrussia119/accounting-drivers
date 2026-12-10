/**
 * v4.33 — API Suivi conteneurs / Détention
 *
 *  Agent au port (agent_port) : voit les conteneurs dehors, note les étapes
 *  (chez le client, déchargé, vide en retour) et la restitution avec l'EIR.
 *  Bureau (editor / superadmin) : tout, plus franchise, factures, responsabilité,
 *  refacturation client, retenue chauffeur, compagnies et rapport.
 */
import express from 'express';
import path from 'path';
import fs from 'fs';
import multer from 'multer';
import { db, setSetting } from '../db.js';
import { requireRole, logAudit } from '../auth.js';
import { notifyRoles } from '../lib/push.js';
import { runDetentionAlerts } from '../lib/detentionAlerts.js';
import {
  BASE_SELECT, enrich, compute, settings, today, addEvent, freeDaysFor, detectLine,
  STATUS_LABEL, STEPS, RESPONSIBILITY, RECHARGE, lines
  , redetectMissing, addDays
} from '../lib/containers.js';

export const containersRouter = express.Router();

const STAFF = ['superadmin', 'editor'];
const FIELD = ['superadmin', 'editor', 'agent_port'];
const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const clean = v => (v === undefined || v === null ? null : String(v).trim() || null);
const toInt = v => { const n = parseInt(String(v ?? '').replace(/[^\d-]/g, ''), 10); return Number.isFinite(n) && n >= 0 ? n : 0; };
const money = n => `${Math.round(n || 0).toLocaleString('fr-FR')} FCFA`;
const dFr = iso => iso ? iso.split('-').reverse().join('/') : '—';

// ── Photo EIR ────────────────────────────────────────────────────────────────
// Rangées à côté de la base (dossier data/, volume persistant) : elles survivent
// aux redéploiements et ne sont servies qu'aux utilisateurs connectés.
const dbPath = process.env.DATABASE_PATH || path.join(process.cwd(), 'data', 'flotte.db');
const uploadsDir = path.join(path.dirname(dbPath), 'eir');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadsDir),
    filename: (req, file, cb) => cb(null, `eir_${req.params.id}_${Date.now()}${(path.extname(file.originalname) || '.jpg').toLowerCase()}`)
  }),
  limits: { fileSize: 12 * 1024 * 1024 },
  fileFilter: (req, file, cb) => (['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(file.mimetype) ? cb(null, true) : cb(new Error('Photo de l\'EIR : JPG, PNG ou PDF.')))
});

function getOne(id) {
  const c = db.prepare(`${BASE_SELECT} WHERE c.id = ?`).get(id);
  return c ? enrich([c])[0] : null;
}
function full(id) {
  const c = getOne(id);
  if (!c) return null;
  c.events = db.prepare('SELECT * FROM container_events WHERE container_id = ? ORDER BY id DESC').all(id);
  if (c.trip_id) c.trip = db.prepare('SELECT id, trip_date, route, recette FROM trips WHERE id = ?').get(c.trip_id) || null;
  // v4.35 : documents et retards du suivi chauffeur
  const docs = {}; for (const d of db.prepare('SELECT * FROM container_docs WHERE container_id = ? ORDER BY id').all(id)) docs[d.doc_type] = `/api/containers/eir/${d.file}`;
  c.docs = docs;
  c.delays = db.prepare('SELECT * FROM container_delays WHERE container_id = ? ORDER BY id').all(id);
  if (c.driver_advance_id) c.driver_advance = db.prepare('SELECT id, advance_date, amount_fcfa FROM driver_advances WHERE id = ?').get(c.driver_advance_id) || null;
  return c;
}
const who = c => [c.truck_code, c.driver_name].filter(Boolean).join(' · ');
const label = c => `${c.container_number}${c.container_size ? ' ' + c.container_size + "'" : ''}`;

// ═════════════════════════════════════════════════════════════════════════════
// Lecture
// ═════════════════════════════════════════════════════════════════════════════
containersRouter.get('/meta', (req, res) => {
  res.json({ status: STATUS_LABEL, steps: STEPS, responsibility: RESPONSIBILITY, recharge: RECHARGE, settings: settings(), lines: lines(), today: today() });
});

/**
 * Liste.  scope = urgent (≤ alerte, aujourd'hui, dépassés) | open | returned | all
 */
containersRouter.get('/', (req, res) => {
  try {
    const { scope = 'open', q, line, client, driver, from, to } = req.query;
    let sql = `${BASE_SELECT} WHERE 1=1`;
    const p = [];
    if (scope === 'open' || scope === 'urgent') sql += ` AND c.status NOT IN ('restitue','annule')`;
    else if (scope === 'returned') sql += ` AND c.status = 'restitue'`;
    else if (scope === 'cancelled') sql += ` AND c.status = 'annule'`;
    if (line) { sql += ' AND c.shipping_line_id = ?'; p.push(+line); }
    if (driver) { sql += ' AND c.driver_id = ?'; p.push(+driver); }
    if (client) { sql += ' AND UPPER(c.client_name) = UPPER(?)'; p.push(client); }
    if (isDate(from)) { sql += ' AND c.exit_date >= ?'; p.push(from); }
    if (isDate(to)) { sql += ' AND c.exit_date <= ?'; p.push(to); }
    if (q && q.trim()) {
      sql += ' AND (c.container_number LIKE ? OR c.bl_number LIKE ? OR c.client_name LIKE ? OR c.truck_code LIKE ? OR c.driver_name LIKE ? OR c.eir_number LIKE ?)';
      const t = `%${q.trim().replace(/\s/g, '')}%`, t2 = `%${q.trim()}%`;
      p.push(t, t, t2, t2, t2, t2);
    }
    sql += scope === 'returned' ? ' ORDER BY c.returned_at DESC, c.id DESC LIMIT 400' : ' ORDER BY c.exit_date ASC, c.id ASC LIMIT 1000';
    let rows = enrich(db.prepare(sql).all(...p));
    if (scope === 'urgent') rows = rows.filter(c => ['depasse', 'aujourdhui', 'bientot'].includes(c.level));
    if (scope === 'open' || scope === 'urgent') rows.sort((a, b) => a.days_left - b.days_left || a.id - b.id);
    res.json(rows);
  } catch (err) {
    console.error('Erreur liste conteneurs:', err);
    res.status(500).json({ error: 'Erreur lors du chargement des conteneurs.' });
  }
});

/** Compteurs (badge du menu, bandeau de l'agent, tableau de bord) */
containersRouter.get('/summary', (req, res) => {
  try {
    const open = enrich(db.prepare(`${BASE_SELECT} WHERE c.status NOT IN ('restitue','annule')`).all());
    const by = lv => open.filter(c => c.level === lv);
    const monthStart = today().slice(0, 8) + '01';
    const returnedMonth = enrich(db.prepare(`${BASE_SELECT} WHERE c.status = 'restitue' AND c.returned_at >= ?`).all(monthStart));
    const invoicedMonth = db.prepare(`SELECT COALESCE(SUM(invoice_amount),0) AS s FROM containers WHERE invoice_date >= ?`).get(monthStart).s;
    const missingRates = db.prepare(`SELECT COUNT(*) AS c FROM shipping_lines WHERE is_active = 1 AND (COALESCE(rate_20,0) = 0 OR COALESCE(rate_40,0) = 0) AND id IN (SELECT DISTINCT shipping_line_id FROM containers WHERE status NOT IN ('restitue','annule'))`).get().c;
    res.json({
      open: open.length,
      ok: by('ok').length,
      soon: by('bientot').length,
      today: by('aujourdhui').length,
      overdue: by('depasse').length,
      overdue_cost: by('depasse').reduce((s, c) => s + c.est_cost, 0),
      overdue_days: by('depasse').reduce((s, c) => s + c.detention_days, 0),
      urgent: by('bientot').length + by('aujourdhui').length + by('depasse').length,
      month_returned: returnedMonth.length,
      month_on_time: returnedMonth.filter(c => c.detention_days === 0).length,
      month_late: returnedMonth.filter(c => c.detention_days > 0).length,
      month_invoiced: invoicedMonth,
      to_recharge: db.prepare(`SELECT COUNT(*) AS c, COALESCE(SUM(invoice_amount),0) AS s FROM containers WHERE recharge_status = 'a_refacturer'`).get(),
      missing_rates: missingRates,
      no_line: open.filter(c => !c.shipping_line_id).length,
      legacy: open.filter(c => c.counted_from).length,
      settings: settings()
    });
  } catch (err) {
    console.error('Erreur résumé conteneurs:', err);
    res.status(500).json({ error: 'Erreur du résumé.' });
  }
});

/** Rapport détention : par client, compagnie, chauffeur, mois */
containersRouter.get('/report', requireRole(...STAFF), (req, res) => {
  try {
    const from = isDate(req.query.from) ? req.query.from : today().slice(0, 4) + '-01-01';
    const to = isDate(req.query.to) ? req.query.to : today();
    const all = enrich(db.prepare(`${BASE_SELECT} WHERE c.status <> 'annule' AND c.exit_date BETWEEN ? AND ?`).all(from, to));
    const group = keyFn => {
      const m = new Map();
      for (const c of all) {
        const k = keyFn(c) || 'Non renseigné';
        const g = m.get(k) || { key: k, containers: 0, returned: 0, on_time: 0, late: 0, open: 0, overdue_open: 0, detention_days: 0, est_cost: 0, invoiced: 0, to_recharge: 0, avg_days_out: 0, _out: 0 };
        g.containers++;
        if (c.status === 'restitue') { g.returned++; if (c.detention_days > 0) g.late++; else g.on_time++; g._out += c.days_out; }
        else { g.open++; if (c.level === 'depasse') g.overdue_open++; }
        g.detention_days += c.detention_days;
        g.est_cost += c.est_cost;
        g.invoiced += c.invoice_amount || 0;
        if (c.recharge_status === 'a_refacturer') g.to_recharge += c.invoice_amount || c.est_cost || 0;
        m.set(k, g);
      }
      return [...m.values()].map(g => { g.avg_days_out = g.returned ? Math.round((g._out / g.returned) * 10) / 10 : null; g.on_time_rate = g.returned ? Math.round((g.on_time / g.returned) * 100) : null; delete g._out; return g; })
        .sort((a, b) => (b.invoiced + b.est_cost) - (a.invoiced + a.est_cost) || b.containers - a.containers);
    };
    const responsibility = {};
    for (const c of all.filter(c => c.invoice_amount)) {
      const k = c.responsibility || 'non_affecte';
      responsibility[k] = (responsibility[k] || 0) + c.invoice_amount;
    }
    const totals = group(() => 'Total')[0] || { containers: 0 };
    res.json({
      from, to, totals,
      by_client: group(c => c.client_name),
      by_line: group(c => c.line_name),
      by_driver: group(c => c.is_external ? `${c.truck_code || 'Externe'} (externe)` : (c.driver_name || c.truck_code)),
      by_month: group(c => c.exit_date.slice(0, 7)).sort((a, b) => a.key.localeCompare(b.key)),
      responsibility,
      // Temps chez le client (déchargement) : preuve pour la refacturation
      client_time: (() => {
        const m = new Map();
        for (const c of all.filter(c => c.delivered_at && c.unloaded_at)) {
          const k = c.client_name || 'Non renseigné';
          const g = m.get(k) || { key: k, n: 0, days: 0 };
          g.n++; g.days += Math.max(0, (Date.parse(c.unloaded_at) - Date.parse(c.delivered_at)) / 86400000);
          m.set(k, g);
        }
        return [...m.values()].map(g => ({ key: g.key, n: g.n, avg_unload_days: Math.round((g.days / g.n) * 10) / 10 })).sort((a, b) => b.avg_unload_days - a.avg_unload_days);
      })(),
      rows: all
    });
  } catch (err) {
    console.error('Erreur rapport détention:', err);
    res.status(500).json({ error: 'Erreur du rapport.' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// Compagnies maritimes & paramètres (bureau)
// ═════════════════════════════════════════════════════════════════════════════
containersRouter.get('/lines', (req, res) => res.json(lines()));

/** Photo / PDF de l'EIR (utilisateurs connectés uniquement) */
containersRouter.get('/eir/:file', (req, res) => {
  const f = path.basename(String(req.params.file || ''));
  if (!/^(eir|doc)_\d+_\d+\.(jpe?g|png|webp|heic|heif|pdf)$/i.test(f)) return res.status(400).end();
  const full = path.join(uploadsDir, f);
  if (!fs.existsSync(full)) return res.status(404).json({ error: 'Photo introuvable.' });
  res.set('Cache-Control', 'private, max-age=86400');
  res.sendFile(full);
});

/** Lancer les alertes maintenant (test / rattrapage) — superadmin */
containersRouter.post('/alerts/run', requireRole('superadmin'), (req, res) => res.json({ sent: runDetentionAlerts({ force: true }) }));

function linePayload(b, ex = {}) {
  const pos = (v, d) => (v === undefined ? d : (v === '' || v === null ? null : Math.max(0, parseInt(v, 10) || 0) || null));
  return {
    name: clean(b.name) ?? ex.name,
    prefixes: b.prefixes !== undefined ? (String(b.prefixes || '').toUpperCase().split(/[\s,;]+/).filter(x => /^[A-Z]{4}$/.test(x)).join(',') || null) : ex.prefixes,
    bl_prefixes: b.bl_prefixes !== undefined ? (String(b.bl_prefixes || '').toUpperCase().split(/[\s,;]+/).map(x => x.replace(/[^A-Z0-9]/g, '')).filter(x => x.length >= 3 && x.length <= 8).join(',') || null) : ex.bl_prefixes,
    free_days_20: pos(b.free_days_20, ex.free_days_20 ?? null),
    free_days_40: pos(b.free_days_40, ex.free_days_40 ?? null),
    rate_20: b.rate_20 !== undefined ? toInt(b.rate_20) : (ex.rate_20 || 0),
    rate_40: b.rate_40 !== undefined ? toInt(b.rate_40) : (ex.rate_40 || 0),
    depots: b.depots !== undefined ? clean(b.depots) : ex.depots,
    is_active: b.is_active !== undefined ? (b.is_active ? 1 : 0) : (ex.is_active ?? 1),
    notes: b.notes !== undefined ? clean(b.notes) : ex.notes
  };
}

/** Recalcule la franchise des conteneurs en cours quand une compagnie change (sauf franchise manuelle) */
function refreshFreeDays(lineId, username) {
  const open = db.prepare(`SELECT * FROM containers WHERE shipping_line_id = ? AND status NOT IN ('restitue','annule') AND free_days_source <> 'manuel'`).all(lineId);
  for (const c of open) {
    const fd = freeDaysFor(lineId, c.container_size);
    if (fd.days !== c.free_days) {
      db.prepare('UPDATE containers SET free_days = ?, free_days_source = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(fd.days, fd.source, c.id);
      addEvent(c.id, 'franchise', `Franchise mise à jour : ${c.free_days} → ${fd.days} j (paramètres de la compagnie).`, username);
    }
  }
}

containersRouter.post('/lines', requireRole(...STAFF), (req, res) => {
  const v = linePayload(req.body || {});
  if (!v.name) return res.status(400).json({ error: 'Nom de la compagnie obligatoire.' });
  if (db.prepare('SELECT 1 FROM shipping_lines WHERE LOWER(name) = LOWER(?)').get(v.name)) return res.status(409).json({ error: 'Cette compagnie existe déjà.' });
  const r = db.prepare(`INSERT INTO shipping_lines (name, prefixes, bl_prefixes, free_days_20, free_days_40, rate_20, rate_40, depots, is_active, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(v.name, v.prefixes, v.bl_prefixes, v.free_days_20, v.free_days_40, v.rate_20, v.rate_40, v.depots, v.is_active, v.notes);
  redetectMissing(req.user.username);
  logAudit({ username: req.user.username, role: req.user.role, action: 'CREATE', entity: 'shipping_line', entity_id: r.lastInsertRowid, detail: `Compagnie ${v.name}`, ip: req.ip });
  res.status(201).json(lines());
});

containersRouter.put('/lines/:id', requireRole(...STAFF), (req, res) => {
  const ex = db.prepare('SELECT * FROM shipping_lines WHERE id = ?').get(req.params.id);
  if (!ex) return res.status(404).json({ error: 'Compagnie introuvable.' });
  const v = linePayload(req.body || {}, ex);
  db.prepare(`UPDATE shipping_lines SET name=?, prefixes=?, bl_prefixes=?, free_days_20=?, free_days_40=?, rate_20=?, rate_40=?, depots=?, is_active=?, notes=? WHERE id=?`)
    .run(v.name, v.prefixes, v.bl_prefixes, v.free_days_20, v.free_days_40, v.rate_20, v.rate_40, v.depots, v.is_active, v.notes, ex.id);
  refreshFreeDays(ex.id, req.user.username);
  redetectMissing(req.user.username);
  logAudit({ username: req.user.username, role: req.user.role, action: 'UPDATE', entity: 'shipping_line', entity_id: ex.id,
    detail: `Compagnie ${v.name} : franchise ${v.free_days_20 ?? '-'}/${v.free_days_40 ?? '-'} j, tarif ${v.rate_20}/${v.rate_40} FCFA/j`, ip: req.ip });
  res.json(lines());
});

containersRouter.delete('/lines/:id', requireRole('superadmin'), (req, res) => {
  const used = db.prepare('SELECT COUNT(*) AS c FROM containers WHERE shipping_line_id = ?').get(req.params.id).c;
  if (used) {
    db.prepare('UPDATE shipping_lines SET is_active = 0 WHERE id = ?').run(req.params.id);
    return res.json({ deactivated: true, lines: lines() });
  }
  db.prepare('DELETE FROM shipping_lines WHERE id = ?').run(req.params.id);
  res.json({ deleted: true, lines: lines() });
});

containersRouter.put('/settings', requireRole(...STAFF), (req, res) => {
  const b = req.body || {};
  const old = settings();
  if (b.default_free_days !== undefined) { const n = parseInt(b.default_free_days, 10); if (!(n >= 1 && n <= 60)) return res.status(400).json({ error: 'Franchise par défaut : entre 1 et 60 jours.' }); setSetting('det_default_free_days', String(n), req.user.username); }
  if (b.alert_days !== undefined) { const n = parseInt(b.alert_days, 10); if (!(n >= 1 && n <= 10)) return res.status(400).json({ error: 'Alerte : entre 1 et 10 jours avant.' }); setSetting('det_alert_days', String(n), req.user.username); }
  if (b.start_date !== undefined) {
    if (!isDate(b.start_date) || b.start_date > today()) return res.status(400).json({ error: 'Date de mise en service invalide (pas dans le futur).' });
    setSetting('det_start_date', b.start_date, req.user.username);
  }
  const s = settings();
  if (s.default_free_days !== old.default_free_days) {
    // conteneurs en cours sans franchise de compagnie → nouvelle valeur par défaut
    for (const c of db.prepare(`SELECT * FROM containers WHERE status NOT IN ('restitue','annule') AND free_days_source = 'defaut'`).all()) {
      db.prepare('UPDATE containers SET free_days = ? WHERE id = ?').run(s.default_free_days, c.id);
      addEvent(c.id, 'franchise', `Franchise par défaut modifiée : ${c.free_days} → ${s.default_free_days} j.`, req.user.username);
    }
  }
  logAudit({ username: req.user.username, role: req.user.role, action: 'UPDATE', entity: 'settings', detail: `Détention : franchise par défaut ${s.default_free_days} j, alerte ${s.alert_days} j avant, comptage depuis le ${s.start_date}`, ip: req.ip });
  res.json(s);
});

// ═════════════════════════════════════════════════════════════════════════════
// Un conteneur
// ═════════════════════════════════════════════════════════════════════════════

// ═════════════════════════════════════════════════════════════════════════════
// v4.34 — Actions groupées (bureau)
// ═════════════════════════════════════════════════════════════════════════════
function bulkIds(b) {
  const ids = [...new Set((Array.isArray(b?.ids) ? b.ids : []).map(x => parseInt(x, 10)).filter(x => x > 0))];
  if (!ids.length) throw Object.assign(new Error('Aucun conteneur sélectionné.'), { code: 400 });
  if (ids.length > 500) throw Object.assign(new Error('500 conteneurs maximum à la fois.'), { code: 400 });
  return ids;
}
function bulkRun(req, res, fn, label) {
  let ids;
  try { ids = bulkIds(req.body); } catch (e) { return res.status(e.code || 400).json({ error: e.message }); }
  const done = [], skipped = [];
  db.exec('BEGIN');
  try {
    for (const id of ids) {
      const c = getOne(id);
      if (!c) { skipped.push({ id, reason: 'introuvable' }); continue; }
      const r = fn(c);
      if (r === true) done.push(id); else skipped.push({ id, number: c.container_number, reason: r });
    }
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (_) {}
    if (e.code === 400) return res.status(400).json({ error: e.message });
    console.error('Erreur action groupée:', e);
    return res.status(500).json({ error: 'Erreur lors de l\'action groupée.' });
  }
  logAudit({ username: req.user.username, role: req.user.role, action: 'UPDATE', entity: 'container', detail: `${label} : ${done.length} conteneur(s)${skipped.length ? `, ${skipped.length} ignoré(s)` : ''}`, ip: req.ip });
  res.json({ done: done.length, skipped });
}

/**
 * Marquer comme rendus en une fois (rattrapage de la mise en service).
 * mode 'avant_service' : rendu avant la mise en service, date exacte inconnue → aucune détention comptée.
 * mode 'date' : rendu à la date indiquée.
 */
containersRouter.post('/bulk/close', requireRole(...STAFF), (req, res) => {
  const b = req.body || {};
  const reason = clean(b.reason);
  if (!reason) return res.status(400).json({ error: 'Indiquez un motif (ex : rendus avant la mise en service du suivi).' });
  const mode = b.mode === 'date' ? 'date' : 'avant_service';
  const s = settings();
  if (mode === 'date' && (!isDate(b.return_date) || b.return_date > today())) return res.status(400).json({ error: 'Date de retour invalide.' });
  bulkRun(req, res, c => {
    if (c.status === 'restitue') return 'déjà restitué';
    if (c.status === 'annule') return 'sortie annulée';
    let date = mode === 'date' ? b.return_date : addDays(s.start_date, -1);
    if (date < c.exit_date) {
      if (mode === 'date') return `retour avant la sortie (${dFr(c.exit_date)})`;
      date = c.exit_date; // sorti après… ne devrait pas arriver, sécurité
    }
    if (mode === 'avant_service' && c.exit_date >= s.start_date) return 'sorti après la mise en service : indiquez une date';
    db.prepare(`UPDATE containers SET status = 'restitue', returned_at = ?, returned_by = ?, admin_close_reason = ?, eir_number = COALESCE(?, eir_number), updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .run(date, req.user.username, reason, clean(b.eir_number), c.id);
    addEvent(c.id, 'cloture', mode === 'avant_service'
      ? `Marqué rendu avant la mise en service du suivi (${dFr(s.start_date)}), date exacte inconnue : ${reason}`
      : `Marqué rendu le ${dFr(date)} (action groupée, sans photo EIR) : ${reason}`, req.user.username, date);
    return true;
  }, mode === 'avant_service' ? 'Rendus avant la mise en service' : 'Restitution groupée');
});

/** Attribuer la compagnie maritime à plusieurs conteneurs */
containersRouter.post('/bulk/line', requireRole(...STAFF), (req, res) => {
  const lineId = parseInt(req.body?.shipping_line_id, 10) || null;
  const line = lineId ? db.prepare('SELECT * FROM shipping_lines WHERE id = ?').get(lineId) : null;
  if (!line) return res.status(400).json({ error: 'Choisissez une compagnie.' });
  bulkRun(req, res, c => {
    if (c.status === 'annule') return 'sortie annulée';
    const fd = c.free_days_source === 'manuel' || c.status === 'restitue' ? { days: c.free_days, source: c.free_days_source } : freeDaysFor(line.id, c.container_size);
    db.prepare('UPDATE containers SET shipping_line_id = ?, free_days = ?, free_days_source = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(line.id, fd.days, fd.source, c.id);
    addEvent(c.id, 'modif', `Compagnie : ${line.name}${fd.days !== c.free_days ? ` · franchise ${c.free_days} → ${fd.days} j` : ''}`, req.user.username);
    return true;
  }, `Compagnie ${line.name}`);
});

/** Même franchise négociée pour plusieurs conteneurs (ex : tous les conteneurs d'un BL) */
containersRouter.post('/bulk/free-days', requireRole(...STAFF), (req, res) => {
  const n = parseInt(req.body?.free_days, 10);
  const reason = clean(req.body?.reason);
  if (!(n >= 1 && n <= 120)) return res.status(400).json({ error: 'Franchise : entre 1 et 120 jours.' });
  if (!reason) return res.status(400).json({ error: 'Indiquez pourquoi la franchise change.' });
  bulkRun(req, res, c => {
    if (['restitue', 'annule'].includes(c.status)) return c.status === 'restitue' ? 'déjà restitué' : 'sortie annulée';
    db.prepare(`UPDATE containers SET free_days = ?, free_days_source = 'manuel', updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(n, c.id);
    addEvent(c.id, 'franchise', `Franchise ${c.free_days} → ${n} j (action groupée) : ${reason}`, req.user.username);
    return true;
  }, `Franchise ${n} j`);
});

containersRouter.get('/:id', (req, res) => {
  const c = full(req.params.id);
  if (!c) return res.status(404).json({ error: 'Conteneur introuvable.' });
  res.json(c);
});

/** Étapes terrain : chez le client → déchargé → vide en retour (agent ou bureau) */
containersRouter.post('/:id/step', requireRole(...FIELD), (req, res) => {
  const c = getOne(req.params.id);
  if (!c) return res.status(404).json({ error: 'Conteneur introuvable.' });
  if (['restitue', 'annule'].includes(c.status)) return res.status(409).json({ error: `Conteneur ${STATUS_LABEL[c.status].toLowerCase()} : étape impossible.` });
  const step = req.body?.step;
  const col = { en_livraison: 'departed_at', chez_client: 'delivered_at', decharge: 'unloaded_at', vide_retour: 'empty_at' }[step];
  if (!col) return res.status(400).json({ error: 'Étape inconnue.' });
  const date = isDate(req.body?.date) ? req.body.date : today();
  if (date < c.exit_date) return res.status(400).json({ error: `La date ne peut pas être avant la sortie du port (${dFr(c.exit_date)}).` });
  if (date > today()) return res.status(400).json({ error: 'La date ne peut pas être dans le futur.' });
  // Seule l'étape annoncée est datée : on n'invente pas la date des étapes sautées
  db.prepare(`UPDATE containers SET ${col} = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(date, step, c.id);
  addEvent(c.id, step, `${STATUS_LABEL[step]} le ${dFr(date)}${clean(req.body?.note) ? ' — ' + clean(req.body.note) : ''}`, req.user.username, date);
  res.json(full(c.id));
});

/**
 * Restitution du vide : EIR obligatoire (numéro + photo). C'est le SEUL moyen
 * normal d'arrêter le compteur.
 */
containersRouter.post('/:id/return', requireRole(...FIELD), (req, res, next) => {
  upload.single('eir')(req, res, err => {
    if (err) return res.status(400).json({ error: err.message || 'Photo invalide.' });
    next();
  });
}, (req, res) => {
  const drop = () => { if (req.file) fs.unlink(req.file.path, () => {}); };
  try {
    const c = getOne(req.params.id);
    if (!c) { drop(); return res.status(404).json({ error: 'Conteneur introuvable.' }); }
    if (c.status === 'restitue') { drop(); return res.status(409).json({ error: 'Déjà restitué.' }); }
    if (c.status === 'annule') { drop(); return res.status(409).json({ error: 'Sortie annulée : rien à restituer.' }); }
    const b = req.body || {};
    const eirNo = clean(b.eir_number);
    const depot = clean(b.depot);
    const date = isDate(b.return_date) ? b.return_date : today();
    if (!req.file) return res.status(400).json({ error: 'Photo de l\'EIR obligatoire : sans EIR, le conteneur n\'est pas considéré comme rendu.' });
    if (!eirNo) { drop(); return res.status(400).json({ error: 'Numéro de l\'EIR obligatoire.' }); }
    if (date < c.exit_date) { drop(); return res.status(400).json({ error: `Date de retour avant la sortie du port (${dFr(c.exit_date)}).` }); }
    if (date > today()) { drop(); return res.status(400).json({ error: 'La date de retour ne peut pas être dans le futur.' }); }
    const photo = `/api/containers/eir/${req.file.filename}`;
    db.prepare(`
      UPDATE containers SET status = 'restitue', returned_at = ?, return_depot = ?, eir_number = ?, eir_photo = ?, returned_by = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?`).run(date, depot, eirNo, photo, req.user.username, c.id);
    const after = getOne(c.id);
    const late = after.detention_days > 0;
    addEvent(c.id, 'restitue', `Vide restitué le ${dFr(date)}${depot ? ' au ' + depot : ''} — EIR ${eirNo}. ${late ? `En retard de ${after.detention_days} j${after.est_cost ? ' (~' + money(after.est_cost) + ')' : ''}.` : 'Dans la franchise : aucune détention.'}`, req.user.username, date);
    logAudit({ username: req.user.username, role: req.user.role, action: 'UPDATE', entity: 'container', entity_id: c.id, detail: `${label(c)} restitué le ${date} (EIR ${eirNo})${late ? ` — ${after.detention_days} j de détention` : ''}`, ip: req.ip });
    if (req.user.role === 'agent_port') {
      notifyRoles(STAFF, {
        title: late ? `Restitué en retard : ${c.container_number}` : `Vide restitué : ${c.container_number}`,
        body: `${c.client_name || ''}${c.client_name ? ' · ' : ''}EIR ${eirNo}${late ? ` · ${after.detention_days} j de détention${after.est_cost ? ' ≈ ' + money(after.est_cost) : ''}` : ' · dans la franchise'}`,
        url: `/?tab=detention&ctn=${c.id}`, tag: `ctn-${c.id}`
      });
    }
    res.json(full(c.id));
  } catch (err) {
    drop();
    console.error('Erreur restitution:', err);
    res.status(500).json({ error: 'Erreur lors de la restitution.' });
  }
});

/** Clôture administrative sans EIR (anciennes sorties, conteneur rendu avant la v4.33) — superadmin */
containersRouter.post('/:id/admin-close', requireRole('superadmin'), (req, res) => {
  const c = getOne(req.params.id);
  if (!c) return res.status(404).json({ error: 'Conteneur introuvable.' });
  if (c.status === 'restitue') return res.status(409).json({ error: 'Déjà restitué.' });
  const reason = clean(req.body?.reason);
  if (!reason) return res.status(400).json({ error: 'Motif obligatoire pour une clôture sans EIR.' });
  const date = isDate(req.body?.return_date) ? req.body.return_date : today();
  if (date < c.exit_date) return res.status(400).json({ error: 'Date de retour avant la sortie.' });
  db.prepare(`UPDATE containers SET status = 'restitue', returned_at = ?, returned_by = ?, admin_close_reason = ?, eir_number = COALESCE(?, eir_number), updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
    .run(date, req.user.username, reason, clean(req.body?.eir_number), c.id);
  addEvent(c.id, 'cloture', `Clôture administrative (sans photo EIR) au ${dFr(date)} : ${reason}`, req.user.username, date);
  logAudit({ username: req.user.username, role: req.user.role, action: 'UPDATE', entity: 'container', entity_id: c.id, detail: `${label(c)} clôturé sans EIR : ${reason}`, ip: req.ip });
  res.json(full(c.id));
});

/** Annuler une restitution saisie par erreur — superadmin */
containersRouter.post('/:id/undo-return', requireRole('superadmin'), (req, res) => {
  const c = getOne(req.params.id);
  if (!c) return res.status(404).json({ error: 'Conteneur introuvable.' });
  if (c.status !== 'restitue') return res.status(409).json({ error: 'Conteneur non restitué.' });
  db.prepare(`UPDATE containers SET status = ?, returned_at = NULL, return_depot = NULL, returned_by = NULL, admin_close_reason = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
    .run(c.empty_at ? 'vide_retour' : c.unloaded_at ? 'decharge' : c.delivered_at ? 'chez_client' : 'en_route', c.id);
  addEvent(c.id, 'modif', `Restitution annulée (EIR ${c.eir_number || '—'} conservé dans l'historique). Le compteur reprend.`, req.user.username);
  logAudit({ username: req.user.username, role: req.user.role, action: 'UPDATE', entity: 'container', entity_id: c.id, detail: `${label(c)} : restitution annulée`, ip: req.ip });
  res.json(full(c.id));
});

/** Bureau : franchise négociée, compagnie, notes */
containersRouter.put('/:id', requireRole(...STAFF), (req, res) => {
  const c = getOne(req.params.id);
  if (!c) return res.status(404).json({ error: 'Conteneur introuvable.' });
  const b = req.body || {};
  const changes = [];
  let freeDays = c.free_days, source = c.free_days_source, lineId = c.shipping_line_id;
  if (b.shipping_line_id !== undefined) {
    const nl = parseInt(b.shipping_line_id, 10) || null;
    if (nl !== lineId) {
      lineId = nl;
      changes.push(`compagnie → ${nl ? db.prepare('SELECT name FROM shipping_lines WHERE id = ?').get(nl)?.name : 'aucune'}`);
      if (source !== 'manuel') { const fd = freeDaysFor(lineId, c.container_size); freeDays = fd.days; source = fd.source; }
    }
  }
  if (b.free_days !== undefined && b.free_days !== '' && b.free_days !== null) {
    const n = parseInt(b.free_days, 10);
    if (!(n >= 1 && n <= 120)) return res.status(400).json({ error: 'Franchise : entre 1 et 120 jours.' });
    if (n !== freeDays || source !== 'manuel') {
      const reason = clean(b.free_days_reason);
      if (!reason) return res.status(400).json({ error: 'Indiquez pourquoi la franchise change (ex : accord client, BL négocié).' });
      changes.push(`franchise ${c.free_days} → ${n} j (${reason})`);
      freeDays = n; source = 'manuel';
    }
  } else if (b.free_days === '' || b.free_days === null) {
    if (source === 'manuel') { const fd = freeDaysFor(lineId, c.container_size); freeDays = fd.days; source = fd.source; changes.push(`franchise remise à ${fd.days} j`); }
  }
  const notes = b.notes !== undefined ? clean(b.notes) : c.notes;
  db.prepare('UPDATE containers SET shipping_line_id = ?, free_days = ?, free_days_source = ?, notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .run(lineId, freeDays, source, notes, c.id);
  if (changes.length) {
    addEvent(c.id, 'franchise', changes.join(' · '), req.user.username);
    logAudit({ username: req.user.username, role: req.user.role, action: 'UPDATE', entity: 'container', entity_id: c.id, detail: `${label(c)} : ${changes.join(' · ')}`, ip: req.ip });
  }
  res.json(full(c.id));
});

/**
 * Facture de détention : montant réel, responsabilité, refacturation client,
 * retenue au chauffeur (crée une avance à rembourser dans son compte).
 */
containersRouter.put('/:id/invoice', requireRole(...STAFF), (req, res) => {
  const c = getOne(req.params.id);
  if (!c) return res.status(404).json({ error: 'Conteneur introuvable.' });
  const b = req.body || {};
  const amount = b.invoice_amount === '' || b.invoice_amount === null ? null : toInt(b.invoice_amount);
  const resp = b.responsibility && RESPONSIBILITY[b.responsibility] ? b.responsibility : null;
  let recharge = b.recharge_status && RECHARGE[b.recharge_status] ? b.recharge_status : null;
  if (resp === 'client' && !recharge && amount) recharge = 'a_refacturer';
  if (resp !== 'client') recharge = null;
  const invDate = isDate(b.invoice_date) ? b.invoice_date : (amount ? today() : null);

  let advanceId = c.driver_advance_id;
  const wantDeduct = !!b.deduct_driver && resp === 'chauffeur';
  const deductAmount = b.deduct_amount !== undefined ? toInt(b.deduct_amount) : (amount || 0);
  db.exec('BEGIN');
  try {
    if (wantDeduct && !advanceId) {
      if (!c.driver_id) throw Object.assign(new Error('Aucun chauffeur YM-TRANSIT lié à ce conteneur.'), { code: 400 });
      if (!deductAmount) throw Object.assign(new Error('Montant de la retenue manquant.'), { code: 400 });
      advanceId = db.prepare(`INSERT INTO driver_advances (driver_id, advance_date, type, amount_fcfa, motif, notes, created_by) VALUES (?, ?, 'avance', ?, ?, ?, ?)`)
        .run(c.driver_id, invDate || today(), deductAmount, `Retenue détention ${c.container_number}`, `${c.client_name || ''} — ${c.detention_days} j de retard`, req.user.username).lastInsertRowid;
    } else if (!wantDeduct && advanceId && b.deduct_driver === false) {
      db.prepare('DELETE FROM driver_advances WHERE id = ?').run(advanceId);
      advanceId = null;
    }
    db.prepare(`UPDATE containers SET invoice_amount = ?, invoice_ref = ?, invoice_date = ?, responsibility = ?, recharge_status = ?, driver_advance_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .run(amount, clean(b.invoice_ref), invDate, resp, recharge, advanceId, c.id);
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (_) {}
    if (e.code) return res.status(e.code).json({ error: e.message });
    console.error('Erreur facture détention:', e);
    return res.status(500).json({ error: 'Erreur lors de l\'enregistrement.' });
  }
  const parts = [amount ? `facture ${money(amount)}${clean(b.invoice_ref) ? ' (' + clean(b.invoice_ref) + ')' : ''}` : 'facture retirée', resp ? `responsable : ${RESPONSIBILITY[resp]}` : null, recharge ? RECHARGE[recharge] : null, advanceId && !c.driver_advance_id ? `retenue chauffeur ${money(deductAmount)}` : null, !advanceId && c.driver_advance_id ? 'retenue chauffeur annulée' : null].filter(Boolean);
  addEvent(c.id, 'facture', parts.join(' · '), req.user.username);
  logAudit({ username: req.user.username, role: req.user.role, action: 'UPDATE', entity: 'container', entity_id: c.id, detail: `${label(c)} : ${parts.join(' · ')}`, ip: req.ip });
  res.json(full(c.id));
});
