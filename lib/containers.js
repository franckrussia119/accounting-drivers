/**
 * v4.33 — Suivi des conteneurs et prévention de la détention.
 *
 * Règle d'or : le compteur démarre AU MOMENT où l'agent au port enregistre la
 * sortie sur sa fiche. Date de sortie = date de la fiche = jour 1 de franchise.
 * Le bureau n'a rien à faire pour lancer le compteur ; l'import en voyage
 * ne fait que rattacher le voyage au conteneur.
 *
 * Le compteur s'arrête uniquement quand le vide est restitué avec un EIR
 * (numéro + photo), ou par une clôture administrative du superadmin.
 */
import { db, getSetting } from '../db.js';

export const STATUS_LABEL = {
  en_route: 'Sorti du port',
  en_livraison: 'En route pour livraison',
  chez_client: 'Chez le client',
  decharge: 'Déchargé',
  vide_retour: 'Vide en retour',
  restitue: 'Restitué',
  annule: 'Annulé'
};
export const STEPS = ['en_route', 'en_livraison', 'chez_client', 'decharge', 'vide_retour'];
export const RESPONSIBILITY = { client: 'Client', chauffeur: 'Chauffeur', societe: 'YM-TRANSIT', compagnie: 'Compagnie maritime (erreur)' };
export const RECHARGE = { a_refacturer: 'À refacturer', refacture: 'Refacturé', paye: 'Payé par le client' };

const DAY = 86400000;
const norm = v => String(v || '').toUpperCase().replace(/[\s\-_.]/g, '');

/** Date du jour à Douala (le serveur peut être en UTC) */
export function today() {
  const parts = new Intl.DateTimeFormat('fr-CA', { timeZone: process.env.APP_TZ || 'Africa/Douala', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const g = t => parts.find(p => p.type === t)?.value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
export const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
export const diffDays = (a, b) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / DAY); // a - b

export function settings() {
  const n = (k, d) => { const v = parseInt(getSetting(k), 10); return Number.isFinite(v) && v >= 0 ? v : d; };
  return {
    default_free_days: n('det_default_free_days', 10) || 10,
    alert_days: n('det_alert_days', 2) || 2,
    digest_hour: n('det_digest_hour', 7),
    // v4.34 : mise en service du suivi. Les conteneurs sortis avant cette date
    // ne comptent la détention qu'à partir de ce jour-là.
    start_date: (() => { const v = getSetting('det_start_date'); return /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '2026-12-01'; })()
  };
}

export function lines() {
  return db.prepare("SELECT * FROM shipping_lines ORDER BY is_active DESC, CASE WHEN name LIKE 'Autre%' THEN 1 ELSE 0 END, name").all();
}

/**
 * Reconnaît la compagnie maritime :
 *  1) par le préfixe du conteneur (MSCU → MSC…) ;
 *  2) sinon par le début du BL (MEDU… → MSC). Utile pour les conteneurs de
 *     sociétés de location (TIIU, TCNU, UETU…) qui ne disent rien de la compagnie.
 */
export function detectLine(containerNumber, blNumber = null) {
  const all = lines().filter(l => l.is_active);
  const p = norm(containerNumber).slice(0, 4);
  if (p.length === 4) {
    const byCtn = all.find(l => String(l.prefixes || '').split(',').map(s => norm(s)).includes(p));
    if (byCtn) return byCtn;
  }
  const bl = norm(blNumber);
  if (bl.length >= 3) {
    let best = null, bestLen = 0;
    for (const l of all) for (const pre of String(l.bl_prefixes || '').split(',').map(s => norm(s)).filter(Boolean)) {
      if (bl.startsWith(pre) && pre.length > bestLen) { best = l; bestLen = pre.length; }
    }
    if (best) return best;
  }
  return null;
}

/** Après un changement de préfixes : compagnie retrouvée pour les conteneurs en cours qui n'en ont pas */
export function redetectMissing(username) {
  let n = 0;
  for (const c of db.prepare(`SELECT * FROM containers WHERE shipping_line_id IS NULL AND status NOT IN ('restitue','annule')`).all()) {
    const l = detectLine(c.container_number, c.bl_number);
    if (!l) continue;
    const fd = c.free_days_source === 'manuel' ? { days: c.free_days, source: 'manuel' } : freeDaysFor(l.id, c.container_size);
    db.prepare('UPDATE containers SET shipping_line_id = ?, free_days = ?, free_days_source = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(l.id, fd.days, fd.source, c.id);
    addEvent(c.id, 'modif', `Compagnie reconnue : ${l.name} (par ${detectLine(c.container_number) ? 'le n° de conteneur' : 'le BL'}). Franchise ${fd.days} j.`, username || 'system');
    n++;
  }
  return n;
}

export function freeDaysFor(lineId, size) {
  const s = settings();
  if (lineId) {
    const l = db.prepare('SELECT * FROM shipping_lines WHERE id = ?').get(lineId);
    if (l) {
      const d = String(size) === '20' ? l.free_days_20 : l.free_days_40;
      if (d && d > 0) return { days: d, source: 'ligne' };
    }
  }
  return { days: s.default_free_days, source: 'defaut' };
}

export function rateFor(lineId, size) {
  if (!lineId) return 0;
  const l = db.prepare('SELECT rate_20, rate_40 FROM shipping_lines WHERE id = ?').get(lineId);
  if (!l) return 0;
  return (String(size) === '20' ? l.rate_20 : l.rate_40) || 0;
}

/** Statut à partir des étapes déjà franchies (utile après un rejet annulé) */
function statusFromMilestones(c) {
  if (c.returned_at) return 'restitue';
  if (c.empty_at) return 'vide_retour';
  if (c.unloaded_at) return 'decharge';
  if (c.delivered_at) return 'chez_client';
  if (c.departed_at) return 'en_livraison';
  return 'en_route';
}

// ── v4.35 : zones de livraison (délais attendus) ────────────────────────────
const fold = v => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
export function zones() { return db.prepare('SELECT * FROM delivery_zones ORDER BY sort, id').all(); }
/**
 * Zone d'après la ville du client (prioritaire) puis la destination.
 * Si plusieurs zones correspondent (ex : « Douala-Yaoundé »), on garde la plus
 * lointaine : mieux vaut un rappel un peu tard qu'une fausse alerte.
 */
export function zoneFor(town, destination) {
  const all = zones();
  const def = all.find(z => z.is_default) || all[all.length - 1] || null;
  const match = text => {
    const t = ' ' + fold(text).replace(/[^a-z0-9']+/g, ' ') + ' ';
    if (!t.trim()) return [];
    return all.filter(z => !z.is_default && String(z.keywords || '').split(',').map(k => fold(k).trim()).filter(Boolean)
      .some(k => t.includes(' ' + k.replace(/[^a-z0-9']+/g, ' ') + ' ')));
  };
  let found = match(town);
  if (!found.length) found = match(destination);
  if (!found.length) return def;
  return found.sort((a, b) => b.unload_hours - a.unload_hours)[0];
}
/** Heure de sortie (Douala = UTC+1, pas d'heure d'été) → horodatage ISO UTC */
export function exitTs(sheetDate, exitTime, fallbackIso) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(sheetDate || '') && /^\d{1,2}:\d{2}/.test(exitTime || '')) {
    const [h, m] = exitTime.split(':');
    const d = new Date(`${sheetDate}T${String(h).padStart(2, '0')}:${m.slice(0, 2)}:00+01:00`);
    if (!isNaN(d)) return d.toISOString();
  }
  return fallbackIso || new Date().toISOString();
}
// Crochets posés par lib/followup.js (évite un import circulaire)
export const hooks = { created: null };

export function addEvent(containerId, event, detail, username, eventDate = null) {
  db.prepare('INSERT INTO container_events (container_id, event, event_date, detail, username) VALUES (?, ?, ?, ?, ?)')
    .run(containerId, event, eventDate || today(), detail || null, username || null);
}

/**
 * Crée ou met à jour le conteneur lié à une ligne de fiche.
 * Appelé à CHAQUE enregistrement / modification / rejet par l'agent ou le bureau.
 */
export function syncFromRow(rowId, username) {
  const row = db.prepare('SELECT * FROM port_exit_rows WHERE id = ?').get(rowId);
  if (!row) return null;
  const sheet = db.prepare('SELECT * FROM port_sheets WHERE id = ?').get(row.sheet_id);
  if (!sheet) return null;
  const existing = db.prepare('SELECT * FROM containers WHERE port_row_id = ?').get(row.id);
  const number = norm(row.container_number);

  // Plus de numéro de conteneur sur la ligne → on retire le suivi (sauf s'il est déjà clos)
  if (!number) {
    if (existing && existing.status !== 'restitue' && !existing.invoice_amount) db.prepare('DELETE FROM containers WHERE id = ?').run(existing.id);
    return null;
  }

  const lineId = row.shipping_line_id || existing?.shipping_line_id || detectLine(number, row.bl_number)?.id || null;
  const lineChangedByRow = row.shipping_line_id && existing && row.shipping_line_id !== existing.shipping_line_id;
  const driverName = row.driver_id ? (db.prepare('SELECT name FROM drivers WHERE id = ?').get(row.driver_id)?.name || row.driver_name) : row.driver_name;
  const truck = row.is_external ? (row.truck_code || row.external_company) : row.truck_code;

  if (!existing) {
    if (row.status === 'rejete') return null;
    const fd = freeDaysFor(lineId, row.container_size);
    const r = db.prepare(`
      INSERT INTO containers (port_row_id, sheet_id, container_number, container_size, bl_number, shipping_line_id, client_name, destination,
        truck_code, is_external, driver_id, driver_name, trip_id, exit_date, exit_time, free_days, free_days_source, status, created_by,
        goods, client_town, zone_id, exit_ts, followup)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'en_route', ?, ?, ?, ?, ?, ?)`).run(
      row.id, sheet.id, number, row.container_size, row.bl_number, lineId, row.client_name, row.destination,
      truck, row.is_external ? 1 : 0, row.driver_id, driverName, row.trip_id, sheet.sheet_date, row.exit_time, fd.days, fd.source, username || row.created_by,
      row.goods || null, row.client_town || null, zoneFor(row.client_town, row.destination)?.id || null,
      exitTs(sheet.sheet_date, row.exit_time), username === 'system' ? 0 : 1);
    const id = r.lastInsertRowid;
    addEvent(id, 'sortie', `Sortie du port enregistrée${row.exit_time ? ' à ' + row.exit_time : ''} — fiche ${sheet.sheet_no}. Franchise ${fd.days} j (${fd.source === 'ligne' ? 'compagnie' : 'valeur par défaut'}). Le compteur démarre.`, username || row.created_by, sheet.sheet_date);
    if (username !== 'system' && hooks.created) { try { hooks.created(id); } catch (e) { console.error('[Suivi]', e.message); } }
    return id;
  }

  // Mise à jour des informations (le compteur ne redémarre pas)
  let freeDays = existing.free_days, source = existing.free_days_source;
  if (source !== 'manuel' && (existing.container_size !== row.container_size || lineChangedByRow || (!existing.shipping_line_id && lineId))) {
    const fd = freeDaysFor(lineId, row.container_size);
    freeDays = fd.days; source = fd.source;
  }
  let status = existing.status;
  if (row.status === 'rejete' && status !== 'restitue') {
    if (status !== 'annule') addEvent(existing.id, 'annule', `Sortie rejetée par le bureau : ${row.reject_reason || 'sans motif'}. Compteur arrêté.`, username);
    status = 'annule';
  } else if (status === 'annule' && row.status !== 'rejete') {
    status = statusFromMilestones(existing);
    addEvent(existing.id, 'reprise', 'Sortie remise en suivi. Le compteur reprend depuis la date de sortie.', username);
  }
  const exitDate = existing.status === 'restitue' ? existing.exit_date : sheet.sheet_date;
  if (exitDate !== existing.exit_date) addEvent(existing.id, 'modif', `Date de sortie corrigée : ${existing.exit_date} → ${exitDate}`, username);
  if (number !== existing.container_number) addEvent(existing.id, 'modif', `Numéro corrigé : ${existing.container_number} → ${number}`, username);

  db.prepare(`
    UPDATE containers SET container_number = ?, container_size = ?, bl_number = ?, shipping_line_id = ?, client_name = ?, destination = ?,
      truck_code = ?, is_external = ?, driver_id = ?, driver_name = ?, trip_id = ?, exit_date = ?, exit_time = ?, free_days = ?, free_days_source = ?,
      status = ?, goods = ?, client_town = ?, zone_id = ?, exit_ts = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(
    number, row.container_size, row.bl_number, lineId, row.client_name, row.destination,
    truck, row.is_external ? 1 : 0, row.driver_id, driverName, row.trip_id, exitDate, row.exit_time, freeDays, source, status,
    row.goods || null, row.client_town || null, zoneFor(row.client_town, row.destination)?.id || existing.zone_id || null,
    existing.status === 'restitue' ? existing.exit_ts : exitTs(exitDate, row.exit_time, existing.exit_ts), existing.id);
  return existing.id;
}

/** Ligne supprimée de la fiche : on retire le suivi s'il n'a pas d'historique important */
export function removeForRow(rowId) {
  const c = db.prepare('SELECT * FROM containers WHERE port_row_id = ?').get(rowId);
  if (!c) return;
  if (c.status === 'restitue' || c.invoice_amount) db.prepare('UPDATE containers SET port_row_id = NULL WHERE id = ?').run(c.id);
  else db.prepare('DELETE FROM containers WHERE id = ?').run(c.id);
}

export function syncSheet(sheetId, username) {
  for (const r of db.prepare('SELECT id FROM port_exit_rows WHERE sheet_id = ?').all(sheetId)) syncFromRow(r.id, username);
}

/**
 * Calculs : date limite, jours restants, jours de détention, coût estimé, niveau d'alerte.
 * Mise en service (start_date) : pour un conteneur sorti avant cette date dont la
 * franchise était déjà finie, la détention n'est comptée qu'à partir de start_date.
 */
export function compute(c, t = today(), s = settings()) {
  const realDeadline = addDays(c.exit_date, Math.max(1, c.free_days) - 1); // dernier jour gratuit
  const startEve = addDays(s.start_date, -1);
  const legacy = realDeadline < startEve;                 // franchise finie avant la mise en service
  const deadline = legacy ? startEve : realDeadline;      // la détention compte à partir de start_date
  const end = c.returned_at || t;
  const daysOut = diffDays(end, c.exit_date) + 1;
  const daysLeft = diffDays(deadline, t);
  const detentionDays = Math.max(0, diffDays(end, deadline));
  const rate = rateFor(c.shipping_line_id, c.container_size);
  let level;
  if (c.status === 'annule') level = 'annule';
  else if (c.status === 'restitue') level = detentionDays > 0 ? 'rendu_retard' : 'rendu_ok';
  else if (daysLeft < 0) level = 'depasse';
  else if (daysLeft === 0) level = 'aujourdhui';
  else if (daysLeft <= s.alert_days) level = 'bientot';
  else level = 'ok';
  return {
    deadline: realDeadline, counted_from: legacy ? s.start_date : null, days_out: daysOut, days_left: c.status === 'restitue' ? null : daysLeft,
    detention_days: detentionDays, rate, est_cost: detentionDays * rate, level,
    status_label: STATUS_LABEL[c.status] || c.status
  };
}

export const BASE_SELECT = `
  SELECT c.*, l.name AS line_name, s.sheet_no, s.created_by AS agent_username, s.agent_name
  FROM containers c
  LEFT JOIN shipping_lines l ON l.id = c.shipping_line_id
  LEFT JOIN port_sheets s ON s.id = c.sheet_id`;

export function enrich(rows) {
  const t = today(), s = settings();
  return rows.map(c => ({ ...c, ...compute(c, t, s) }));
}

/**
 * Au premier démarrage de la v4.33 : les sorties des 30 derniers jours déjà
 * saisies sont mises en suivi (elles peuvent encore être dehors).
 * Le bureau clôture celles déjà rendues.
 */
export function backfillRecent() {
  try {
    const done = db.prepare(`SELECT value FROM app_settings WHERE key = 'det_backfill_done'`).get();
    if (done) return;
    const since = addDays(today(), -30);
    const rows = db.prepare(`
      SELECT r.id FROM port_exit_rows r JOIN port_sheets s ON s.id = r.sheet_id
      WHERE r.container_number IS NOT NULL AND r.container_number <> '' AND r.status <> 'rejete' AND s.sheet_date >= ?`).all(since);
    for (const r of rows) {
      const id = syncFromRow(r.id, 'system');
      if (id) addEvent(id, 'info', 'Repris automatiquement à l\'installation de la v4.33 : vérifiez s\'il est déjà rendu.', 'system');
    }
    db.prepare(`INSERT INTO app_settings (key, value, updated_by) VALUES ('det_backfill_done', ?, 'system')`).run(String(rows.length));
    if (rows.length) console.log(`[Détention] ${rows.length} conteneur(s) récents mis en suivi.`);
  } catch (e) { console.error('[Détention] Reprise:', e.message); }
}
