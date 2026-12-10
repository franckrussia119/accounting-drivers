/**
 * v4.35 — API du suivi par lien
 *   publicLinkRouter  (/api/c/:token)   : page du chauffeur, SANS connexion (le lien est la clé)
 *   followupRouter    (/api/followup)   : application « Suivi » du superadmin (et du bureau)
 */
import express from 'express';
import path from 'path';
import fs from 'fs';
import multer from 'multer';
import { db, getSetting, setSetting } from '../db.js';
import { requireRole, logAudit } from '../auth.js';
import { notifyRoles } from '../lib/push.js';
import { zones, addEvent } from '../lib/containers.js';
import {
  STEP, STEP_ORDER, DOCS, REASONS, STAGES, getContainer, createItem, dues, ensureLink, activeLink, linkPath, report, driverText,
  allowedSteps, nextStep, applyStep, undoStep, assignReturn, docsOf, missingDocs, waPhone, fmtTs, fuSettings, tick, backfillFollowup
} from '../lib/followup.js';

export const publicLinkRouter = express.Router();
export const followupRouter = express.Router();

const dbPath = process.env.DATABASE_PATH || path.join(process.cwd(), 'data', 'flotte.db');
const docsDir = path.join(path.dirname(dbPath), 'eir');
if (!fs.existsSync(docsDir)) fs.mkdirSync(docsDir, { recursive: true });
const clean = v => (v === undefined || v === null ? null : String(v).trim() || null);
const first = n => String(n || '').trim().split(/\s+/).pop() || '';

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, docsDir),
    filename: (req, file, cb) => cb(null, `doc_${req.ctnId || 0}_${Date.now()}${(path.extname(file.originalname) || '.jpg').toLowerCase().replace(/[^.a-z0-9]/g, '')}`)
  }),
  limits: { fileSize: 12 * 1024 * 1024 },
  fileFilter: (req, file, cb) => (/^image\/(jpeg|png|webp|heic|heif)$|^application\/pdf$/.test(file.mimetype) ? cb(null, true) : cb(new Error('Photo invalide.')))
});

// ═════════════════════════════════════════════════════════════════════════════
// PAGE DU CHAUFFEUR (publique, par lien)
// ═════════════════════════════════════════════════════════════════════════════
const hits = new Map();
function limited(key) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter(t => now - t < 10 * 60 * 1000);
  arr.push(now); hits.set(key, arr);
  return arr.length > 80;
}
function loadLink(req, res, next) {
  const token = String(req.params.token || '');
  if (!/^[A-Za-z0-9_-]{10,40}$/.test(token)) return res.status(404).json({ error: 'Lien invalide.' });
  if (limited(token + req.ip)) return res.status(429).json({ error: 'Trop d\'essais, patientez quelques minutes.' });
  const link = db.prepare('SELECT * FROM container_links WHERE token = ?').get(token);
  if (!link) return res.status(404).json({ error: 'Ce lien n\'existe pas. Demandez un nouveau lien au bureau.' });
  const c = getContainer(link.container_id);
  if (!c) return res.status(404).json({ error: 'Conteneur introuvable.' });
  db.prepare('UPDATE container_links SET last_seen_at = CURRENT_TIMESTAMP WHERE token = ?').run(token);
  req.link = link; req.ctn = c; req.ctnId = c.id;
  next();
}
function driverView(link, c) {
  const allowed = link.revoked_at ? [] : allowedSteps(c, link);
  const docs = docsOf(c.id);
  const canUndo = c.last_step_by === link.token && c.last_step_ts && Date.now() - Date.parse(c.last_step_ts) < 5 * 60 * 1000;
  const prev = canUndo ? JSON.parse(c.last_step_prev || '{}').step : null;
  let finished = null;
  if (c.status === 'restitue') finished = 'Conteneur rendu. Merci, votre mission est terminée !';
  else if (c.status === 'annule') finished = 'Cette sortie a été annulée par le bureau.';
  else if (link.revoked_at) finished = 'Ce lien n\'est plus valable. Le bureau vous a envoyé un nouveau lien.';
  else if (!allowed.length) finished = 'Votre partie est terminée : un autre chauffeur ramène le vide. Merci !';
  return {
    driver: first(link.driver_name) || '',
    leg: link.leg,
    container: c.container_number, size: c.container_size, line: c.line_name,
    client: c.client_name, town: c.client_town || c.destination, goods: c.goods, bl: c.bl_number,
    truck: link.leg === 'retour' ? (c.return_truck_code || '') : c.truck_code,
    status: c.status,
    done: STEP_ORDER.filter(k => c[STEP[k].ts] || c[STEP[k].date]).map(k => ({ step: k, label: STEP[k].label, at: c[STEP[k].ts] ? fmtTs(c[STEP[k].ts]) : null })),
    next: finished ? null : (allowed[0] || null),
    steps: Object.fromEntries(Object.entries(STEP).map(([k, v]) => [k, v.label])),
    docs: Object.fromEntries(Object.keys(DOCS).map(k => [k, !!docs[k]])),
    doc_labels: DOCS,
    undo: canUndo ? { step: prev, label: STEP[prev]?.label } : null,
    finished
  };
}
publicLinkRouter.get('/:token', loadLink, (req, res) => res.json(driverView(req.link, req.ctn)));

publicLinkRouter.post('/:token/step', loadLink, (req, res) => {
  if (req.link.revoked_at) return res.status(409).json({ error: 'Ce lien n\'est plus valable.' });
  try {
    const c = applyStep(req.ctn.id, String(req.body?.step || ''), { by: `chauffeur:${req.link.driver_name || 'chauffeur'}`, name: req.link.driver_name, token: req.link.token, label: `confirmé par ${req.link.driver_name || 'le chauffeur'} (lien)` });
    res.json(driverView(req.link, c));
  } catch (e) { res.status(e.code || 500).json({ error: e.message, missing: e.missing }); }
});

publicLinkRouter.post('/:token/undo', loadLink, (req, res) => {
  try { res.json(driverView(req.link, undoStep(req.ctn.id, req.link.token))); }
  catch (e) { res.status(e.code || 500).json({ error: e.message }); }
});

publicLinkRouter.post('/:token/doc', loadLink, (req, res, next) => {
  if (req.link.revoked_at || ['restitue', 'annule'].includes(req.ctn.status)) return res.status(409).json({ error: 'Ce lien n\'est plus valable.' });
  upload.single('file')(req, res, err => err ? res.status(400).json({ error: err.message }) : next());
}, (req, res) => {
  const type = String(req.body?.type || '');
  if (!DOCS[type]) { if (req.file) fs.unlink(req.file.path, () => {}); return res.status(400).json({ error: 'Type de document inconnu.' }); }
  if (!req.file) return res.status(400).json({ error: 'Photo manquante.' });
  db.prepare('INSERT INTO container_docs (container_id, doc_type, file, uploaded_by) VALUES (?, ?, ?, ?)').run(req.ctn.id, type, req.file.filename, `chauffeur:${req.link.driver_name || ''}`);
  addEvent(req.ctn.id, 'document', `Photo reçue : ${DOCS[type]} (${req.link.driver_name || 'chauffeur'})`, `chauffeur:${req.link.driver_name || ''}`);
  res.json(driverView(req.link, getContainer(req.ctn.id)));
});

// ═════════════════════════════════════════════════════════════════════════════
// APPLICATION « SUIVI » (superadmin / bureau)
// ═════════════════════════════════════════════════════════════════════════════
const STAFF = ['superadmin', 'editor'];
followupRouter.use(requireRole(...STAFF));

function linkFor(c, kind) {
  const leg = kind === 'cp_retour' || (kind === 'retard' && c.unloaded_ts && c.return_driver_id) ? 'retour' : 'aller';
  if (leg === 'retour' && !c.return_driver_id) return { leg, link: null };
  return { leg, link: activeLink(c.id, leg) || (['restitue', 'annule'].includes(c.status) ? null : ensureLink(c, leg, 'system')) };
}
function driverPhone(id) { return id ? waPhone(db.prepare('SELECT phone FROM drivers WHERE id = ?').get(id)?.phone) : null; }

// Retire les emojis des anciens messages (v4.35 initiale) : uniquement du texte et des icônes vectorielles
const noEmoji = t => String(t || '').replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{23E9}-\u{23FA}\u{2B50}\u{FE0F}]\s*/gu, '');
function itemView(it) {
  const c = getContainer(it.container_id);
  if (!c) return null;
  const headline = {
    depart: '*SORTIE DU PORT*',
    cp_dechargement: '*CONTRÔLE : DEVRAIT ÊTRE DÉCHARGÉ*',
    cp_retour: '*CONTRÔLE : LE VIDE DEVRAIT ÊTRE RESTITUÉ*',
    retard: '*RETARD*'
  }[it.kind];
  let delay = null;
  if (it.kind === 'retard') delay = db.prepare('SELECT * FROM container_delays WHERE container_id = ? AND stage = ?').get(c.id, it.ref);
  const group = it.kind === 'event' ? noEmoji(it.detail) : report(c, headline, delay ? [`Étape en retard : ${STAGES[delay.stage]} (attendue le ${fmtTs(delay.due_ts)})`, delay.reason_code ? `Motif : ${REASONS[delay.reason_code]}${delay.note ? ' — ' + delay.note : ''}` : null].filter(Boolean) : []);
  let drv = null;
  if (it.driver_msg && !['restitue', 'annule'].includes(c.status)) {
    const { leg, link } = linkFor(c, it.kind);
    const name = leg === 'retour' ? c.return_driver_name : c.driver_name;
    const id = leg === 'retour' ? c.return_driver_id : c.driver_id;
    drv = { leg, name, driver_id: id || null, phone: driverPhone(id), link_path: linkPath(link), text: link ? driverText(c, it.kind, name) : null, needs_return_driver: leg === 'retour' && !c.return_driver_id };
  }
  return {
    id: it.id, kind: it.kind, ref: it.ref, title: noEmoji(it.title), created_at: it.created_at,
    sent_driver_at: it.sent_driver_at, sent_group_at: it.sent_group_at, done_at: it.done_at,
    container: { id: c.id, number: c.container_number, client: c.client_name, town: c.client_town, truck: c.truck_code, driver: c.driver_name, driver_id: c.driver_id, status: c.status, status_label: c.status_label, level: c.level, return_driver_id: c.return_driver_id, return_driver: c.return_driver_name },
    group_text: group,
    driver: drv,
    delay: delay ? { id: delay.id, stage: delay.stage, stage_label: STAGES[delay.stage], due: fmtTs(delay.due_ts), reason_code: delay.reason_code, note: delay.note, driver: delay.driver_name } : null
  };
}

followupRouter.get('/meta', (req, res) => {
  res.json({
    reasons: REASONS, stages: STAGES, steps: Object.fromEntries(Object.entries(STEP).map(([k, v]) => [k, v.label])), docs: DOCS,
    drivers: db.prepare('SELECT id, name, phone, assigned_truck FROM drivers WHERE is_active = 1 ORDER BY name').all(),
    zones: zones(), settings: fuSettings(), user: req.user
  });
});

/** Boîte « À faire » */
followupRouter.get('/inbox', (req, res) => {
  const items = db.prepare(`SELECT * FROM followup_items WHERE done_at IS NULL ORDER BY CASE kind WHEN 'retard' THEN 0 WHEN 'depart' THEN 1 WHEN 'cp_retour' THEN 2 WHEN 'cp_dechargement' THEN 3 ELSE 4 END, id DESC LIMIT 300`).all();
  const list = items.map(itemView).filter(Boolean);
  res.json({
    items: list,
    counts: {
      todo: list.length,
      retards: list.filter(i => i.kind === 'retard').length,
      reasons_missing: db.prepare('SELECT COUNT(*) AS n FROM container_delays WHERE reason_code IS NULL').get().n
    }
  });
});

followupRouter.get('/items/:id', (req, res) => {
  const it = db.prepare('SELECT * FROM followup_items WHERE id = ?').get(req.params.id);
  if (!it) return res.status(404).json({ error: 'Élément introuvable.' });
  res.json(itemView(it));
});

/** Marquer comme envoyé (au chauffeur / au groupe). L'élément se ferme quand tout est envoyé. */
followupRouter.post('/items/:id/sent', (req, res) => {
  const it = db.prepare('SELECT * FROM followup_items WHERE id = ?').get(req.params.id);
  if (!it) return res.status(404).json({ error: 'Élément introuvable.' });
  const target = req.body?.target === 'driver' ? 'driver' : 'group';
  db.prepare(`UPDATE followup_items SET ${target === 'driver' ? 'sent_driver_at' : 'sent_group_at'} = COALESCE(${target === 'driver' ? 'sent_driver_at' : 'sent_group_at'}, CURRENT_TIMESTAMP) WHERE id = ?`).run(it.id);
  const f = db.prepare('SELECT * FROM followup_items WHERE id = ?').get(it.id);
  const delayOk = f.kind !== 'retard' || !!db.prepare('SELECT reason_code FROM container_delays WHERE container_id = ? AND stage = ?').get(f.container_id, f.ref)?.reason_code;
  if (f.sent_group_at && (!f.driver_msg || f.sent_driver_at) && delayOk) db.prepare('UPDATE followup_items SET done_at = CURRENT_TIMESTAMP, done_by = ? WHERE id = ?').run(req.user.username, f.id);
  if (target === 'driver') addEvent(f.container_id, 'message', `Lien envoyé au chauffeur sur WhatsApp (${{ depart: 'sortie', cp_dechargement: 'contrôle déchargement', cp_retour: 'retour du vide', retard: 'relance' }[f.kind] || f.kind})`, req.user.username);
  res.json(itemView(db.prepare('SELECT * FROM followup_items WHERE id = ?').get(f.id)));
});

followupRouter.post('/items/:id/done', (req, res) => {
  const it = db.prepare('SELECT * FROM followup_items WHERE id = ?').get(req.params.id);
  if (!it) return res.status(404).json({ error: 'Élément introuvable.' });
  if (it.kind === 'retard') {
    const d = db.prepare('SELECT reason_code FROM container_delays WHERE container_id = ? AND stage = ?').get(it.container_id, it.ref);
    if (!d?.reason_code) return res.status(400).json({ error: 'Saisissez d\'abord le motif du retard.' });
  }
  db.prepare('UPDATE followup_items SET done_at = CURRENT_TIMESTAMP, done_by = ? WHERE id = ?').run(req.user.username, it.id);
  res.json({ ok: true });
});

/** Motif d'un retard (obligatoire) */
followupRouter.post('/delays/:id', (req, res) => {
  const d = db.prepare('SELECT * FROM container_delays WHERE id = ?').get(req.params.id);
  if (!d) return res.status(404).json({ error: 'Retard introuvable.' });
  const code = req.body?.reason_code;
  if (!REASONS[code]) return res.status(400).json({ error: 'Choisissez un motif.' });
  const note = clean(req.body?.note);
  if (code === 'autre' && !note) return res.status(400).json({ error: 'Précisez le motif « Autre ».' });
  db.prepare('UPDATE container_delays SET reason_code = ?, note = ?, recorded_by = ?, recorded_at = CURRENT_TIMESTAMP WHERE id = ?').run(code, note, req.user.username, d.id);
  addEvent(d.container_id, 'retard', `Retard (${STAGES[d.stage]}) — ${d.driver_name || ''} : ${REASONS[code]}${note ? ' — ' + note : ''}`, req.user.username);
  logAudit({ username: req.user.username, role: req.user.role, action: 'UPDATE', entity: 'container', entity_id: d.container_id, detail: `Motif de retard : ${REASONS[code]}`, ip: req.ip });
  const it = db.prepare(`SELECT * FROM followup_items WHERE container_id = ? AND kind = 'retard' AND ref = ?`).get(d.container_id, d.stage);
  res.json(it ? itemView(it) : { ok: true });
});

/** Liste des conteneurs suivis */
followupRouter.get('/containers', (req, res) => {
  const scope = req.query.scope === 'closed' ? 'closed' : 'open';
  const rows = db.prepare(`SELECT id FROM containers WHERE followup = 1 AND status ${scope === 'open' ? "NOT IN ('restitue','annule')" : "IN ('restitue','annule')"} ORDER BY ${scope === 'open' ? 'exit_ts ASC' : 'returned_ts DESC, id DESC'} LIMIT 300`).all();
  const now = Date.now();
  res.json(rows.map(r => {
    const c = getContainer(r.id);
    const d = dues(c);
    const nx = nextStep(c);
    const dueKey = !c.departed_ts && !c.delivered_ts && !c.unloaded_ts ? 'en_route' : !c.unloaded_ts ? 'dechargement' : 'restitution';
    return {
      id: c.id, number: c.container_number, size: c.container_size, client: c.client_name, town: c.client_town || c.destination, goods: c.goods, bl: c.bl_number,
      truck: c.truck_code, driver: c.driver_name, return_driver: c.return_driver_name, status: c.status, status_label: c.status_label, next: nx, next_label: nx ? STEP[nx].label : null,
      exit: fmtTs(c.exit_ts), zone: d.zone?.name, next_due: c.status === 'restitue' ? null : fmtTs(d[dueKey]), late: c.status !== 'restitue' && now > Date.parse(d[dueKey]),
      level: c.level, deadline: c.deadline, detention_days: c.detention_days,
      delays_open: db.prepare('SELECT COUNT(*) AS n FROM container_delays WHERE container_id = ? AND reason_code IS NULL').get(c.id).n
    };
  }));
});

followupRouter.get('/containers/:id', (req, res) => {
  const c = getContainer(req.params.id);
  if (!c) return res.status(404).json({ error: 'Conteneur introuvable.' });
  const d = dues(c);
  const docs = docsOf(c.id);
  res.json({
    ...c, zone: d.zone, dues: { en_route: fmtTs(d.en_route), dechargement: fmtTs(d.dechargement), restitution: fmtTs(d.restitution) },
    timeline: STEP_ORDER.map(k => ({ step: k, label: STEP[k].label, at: c[STEP[k].ts] ? fmtTs(c[STEP[k].ts]) : (c[STEP[k].date] ? c[STEP[k].date].split('-').reverse().join('/') : null) })),
    exit_at: fmtTs(c.exit_ts),
    next: nextStep(c), docs: Object.fromEntries(Object.entries(DOCS).map(([k, label]) => [k, { label, url: docs[k] ? `/api/containers/eir/${docs[k].file}` : null }])),
    delays: db.prepare('SELECT * FROM container_delays WHERE container_id = ? ORDER BY id').all(c.id).map(x => ({ ...x, stage_label: STAGES[x.stage], reason_label: REASONS[x.reason_code] || null, due: fmtTs(x.due_ts) })),
    links: ['aller', 'retour'].map(leg => { const l = activeLink(c.id, leg); return l ? { leg, path: linkPath(l), driver: l.driver_name, last_seen: l.last_seen_at } : null; }).filter(Boolean),
    driver_phone: driverPhone(c.driver_id), return_driver_phone: driverPhone(c.return_driver_id),
    driver_text: driverText(c, c.unloaded_ts ? 'cp_retour' : 'depart', c.unloaded_ts && c.return_driver_name ? c.return_driver_name : c.driver_name),
    group_text: report(c, `*POINT : ${c.status_label.toUpperCase()}*`),
    events: db.prepare('SELECT * FROM container_events WHERE container_id = ? ORDER BY id DESC LIMIT 40').all(c.id)
  });
});

/** Le bureau confirme une étape à la place du chauffeur (appel, message vocal…) */
followupRouter.post('/containers/:id/step', (req, res) => {
  try {
    const c = applyStep(+req.params.id, String(req.body?.step || ''), { by: `bureau:${req.user.username}`, name: null, label: `saisi par le bureau (${req.user.username})` });
    res.json({ ok: true, status: c.status });
  } catch (e) { res.status(e.code || 500).json({ error: e.message, missing: e.missing }); }
});

/** Photo ajoutée par le bureau (ex : document reçu sur WhatsApp) */
followupRouter.post('/containers/:id/doc', (req, res, next) => { req.ctnId = +req.params.id; upload.single('file')(req, res, err => err ? res.status(400).json({ error: err.message }) : next()); }, (req, res) => {
  const type = String(req.body?.type || '');
  if (!DOCS[type] || !req.file) { if (req.file) fs.unlink(req.file.path, () => {}); return res.status(400).json({ error: 'Type ou photo manquant.' }); }
  db.prepare('INSERT INTO container_docs (container_id, doc_type, file, uploaded_by) VALUES (?, ?, ?, ?)').run(req.ctnId, type, req.file.filename, `bureau:${req.user.username}`);
  addEvent(req.ctnId, 'document', `Photo ajoutée par le bureau : ${DOCS[type]}`, req.user.username);
  res.json({ ok: true });
});

/** Confier le retour du vide (frais de route enregistrés en avance) */
followupRouter.post('/containers/:id/return', (req, res) => {
  try {
    const r = assignReturn(+req.params.id, parseInt(req.body?.driver_id, 10), req.body?.frais_route, req.user.username);
    logAudit({ username: req.user.username, role: req.user.role, action: 'UPDATE', entity: 'container', entity_id: r.container.id, detail: `Retour du vide confié à ${r.container.return_driver_name}`, ip: req.ip });
    res.json({ ok: true, link_path: linkPath(r.link), driver: r.container.return_driver_name, phone: driverPhone(r.container.return_driver_id), text: driverText(r.container, 'cp_retour', r.container.return_driver_name) });
  } catch (e) { res.status(e.code || 500).json({ error: e.message }); }
});

/** Nouveau lien (téléphone perdu, mauvais chauffeur…) : l'ancien ne marche plus */
followupRouter.post('/containers/:id/new-link', (req, res) => {
  const c = getContainer(req.params.id);
  if (!c) return res.status(404).json({ error: 'Conteneur introuvable.' });
  const leg = req.body?.leg === 'retour' ? 'retour' : 'aller';
  if (leg === 'retour' && !c.return_driver_id) return res.status(400).json({ error: 'Confiez d\'abord le retour à un chauffeur.' });
  db.prepare('UPDATE container_links SET revoked_at = CURRENT_TIMESTAMP WHERE container_id = ? AND leg = ? AND revoked_at IS NULL').run(c.id, leg);
  const l = ensureLink(c, leg, req.user.username);
  res.json({ link_path: linkPath(l) });
});

/** Zones et délais */
followupRouter.put('/zones', requireRole('superadmin', 'editor'), (req, res) => {
  const list = Array.isArray(req.body?.zones) ? req.body.zones : [];
  const up = db.prepare('UPDATE delivery_zones SET name = ?, keywords = ?, unload_hours = ?, return_hours = ? WHERE id = ?');
  const ins = db.prepare('INSERT INTO delivery_zones (name, keywords, unload_hours, return_hours, sort) VALUES (?, ?, ?, ?, ?)');
  for (const z of list) {
    const u = Math.min(240, Math.max(1, parseInt(z.unload_hours, 10) || 0)), r = Math.min(480, Math.max(1, parseInt(z.return_hours, 10) || 0));
    if (!clean(z.name) || !u || !r) continue;
    if (z.id) up.run(clean(z.name), clean(z.keywords), u, r, z.id); else ins.run(clean(z.name), clean(z.keywords), u, r, 50);
  }
  if (req.body?.settings) {
    const s = req.body.settings;
    if (s.en_route_hours) setSetting('fu_en_route_hours', String(Math.max(1, Math.min(24, parseFloat(s.en_route_hours) || 3))), req.user.username);
    if (s.grace_hours) setSetting('fu_grace_hours', String(Math.max(0.5, Math.min(24, parseFloat(s.grace_hours) || 2))), req.user.username);
    if (s.notify_editors !== undefined) setSetting('fu_notify_editors', s.notify_editors ? '1' : '0', req.user.username);
  }
  logAudit({ username: req.user.username, role: req.user.role, action: 'UPDATE', entity: 'settings', detail: 'Suivi : zones et délais modifiés', ip: req.ip });
  res.json({ zones: zones(), settings: fuSettings() });
});

/** Rapport des retards (par chauffeur, motif, étape) */
followupRouter.get('/delays', (req, res) => {
  const rows = db.prepare(`SELECT d.*, c.container_number, c.client_name FROM container_delays d JOIN containers c ON c.id = d.container_id ORDER BY d.id DESC LIMIT 500`).all();
  const by = key => { const m = {}; rows.forEach(r => { const k = key(r) || '—'; m[k] = (m[k] || 0) + 1; }); return Object.entries(m).sort((a, b) => b[1] - a[1]); };
  res.json({
    rows: rows.map(r => ({ ...r, stage_label: STAGES[r.stage], reason_label: REASONS[r.reason_code] || null, due: fmtTs(r.due_ts) })),
    by_driver: by(r => r.driver_name), by_reason: by(r => REASONS[r.reason_code] || 'Motif à saisir'), by_stage: by(r => STAGES[r.stage])
  });
});

/** Numéro WhatsApp d'un chauffeur (corrigé depuis l'appli Suivi) */
followupRouter.put('/drivers/:id/phone', (req, res) => {
  const d = db.prepare('SELECT id, name, phone FROM drivers WHERE id = ?').get(req.params.id);
  if (!d) return res.status(404).json({ error: 'Chauffeur introuvable.' });
  const raw = clean(req.body?.phone);
  if (raw && !waPhone(raw)) return res.status(400).json({ error: 'Numéro invalide : ex. 677 12 34 56 ou +237 677 12 34 56.' });
  db.prepare('UPDATE drivers SET phone = ? WHERE id = ?').run(raw, d.id);
  logAudit({ username: req.user.username, role: req.user.role, action: 'UPDATE', entity: 'driver', entity_id: d.id, detail: `Téléphone de ${d.name} : ${d.phone || '—'} → ${raw || '—'}`, ip: req.ip });
  res.json({ id: d.id, phone: raw, wa: waPhone(raw) });
});

/** Reprendre dans le suivi les sorties des N derniers jours encore dehors */
followupRouter.post('/backfill', requireRole('superadmin', 'editor'), (req, res) => {
  const n = backfillFollowup(parseInt(req.body?.days, 10) || 7, req.user.username);
  logAudit({ username: req.user.username, role: req.user.role, action: 'UPDATE', entity: 'container', detail: `Suivi : ${n} conteneur(s) repris (${req.body?.days || 7} derniers jours)`, ip: req.ip });
  res.json({ added: n });
});

/** Ajouter un conteneur précis au suivi (bureau) */
followupRouter.post('/containers/:id/follow', (req, res) => {
  const c = getContainer(req.params.id);
  if (!c) return res.status(404).json({ error: 'Conteneur introuvable.' });
  if (['restitue', 'annule'].includes(c.status)) return res.status(409).json({ error: 'Conteneur déjà clos.' });
  if (c.followup) return res.json({ ok: true, already: true });
  db.prepare('UPDATE containers SET followup = 1, fu_base_ts = ? WHERE id = ?').run(new Date().toISOString(), c.id);
  const after = getContainer(c.id);
  ensureLink(after, 'aller', req.user.username);
  createItem(after, 'depart', 'depart', `Sortie à suivre : ${after.truck_code || ''} · ${first(after.driver_name) || 'chauffeur ?'} → ${after.client_name || '—'}`, null, 1);
  addEvent(c.id, 'info', 'Ajouté au suivi chauffeurs par le bureau.', req.user.username);
  res.json({ ok: true });
});

/** Forcer un contrôle (test) */
followupRouter.post('/tick', requireRole('superadmin'), (req, res) => { tick(); res.json({ ok: true }); });
