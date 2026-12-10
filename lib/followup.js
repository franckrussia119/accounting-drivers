/**
 * v4.35 — Suivi des chauffeurs par lien WhatsApp (sans application à installer)
 *
 *  1. L'agent au port enregistre la sortie → notification au superadmin :
 *     « Envoyer au chauffeur » (lien personnel) + « Partager au groupe » (rapport).
 *  2. Le chauffeur ouvre son lien : un seul gros bouton à la fois
 *     En route pour livraison → Chez le client → Déchargé → Vide en retour → Vide restitué
 *     (3 photos : EIR plein, EIR vide, bon de livraison).
 *  3. Points de contrôle automatiques selon la destination (zones) :
 *     « devrait être déchargé », puis « le vide devrait être restitué ».
 *  4. Étape en retard → le superadmin saisit le motif (liste + note), enregistré.
 *  Chaque action du chauffeur → notification + rapport prêt à partager au groupe.
 */
import crypto from 'crypto';
import { db, getSetting } from '../db.js';
import { notifyRoles } from './push.js';
import { BASE_SELECT, enrich, addEvent, zoneFor, hooks, today, syncFromRow, addDays } from './containers.js';

export const STEP_ORDER = ['en_livraison', 'chez_client', 'decharge', 'vide_retour', 'restitue'];
export const STEP = {
  en_livraison: { label: 'En route pour livraison', date: 'departed_at', ts: 'departed_ts' },
  chez_client: { label: 'Chez le client', date: 'delivered_at', ts: 'delivered_ts' },
  decharge: { label: 'Déchargé', date: 'unloaded_at', ts: 'unloaded_ts' },
  vide_retour: { label: 'Vide en retour', date: 'empty_at', ts: 'empty_ts' },
  restitue: { label: 'Vide restitué', date: 'returned_at', ts: 'returned_ts' }
};
export const DOCS = {
  eir_plein: 'Interchange (EIR) — sortie du plein',
  eir_vide: 'Interchange (EIR) — retour du vide',
  bon_livraison: 'Bon de livraison signé'
};
export const REASONS = {
  client_pas_pret: 'Client pas prêt / magasin fermé',
  attente_dechargement: 'Attente du déchargement chez le client',
  panne: 'Panne du camion',
  route: 'Route, embouteillages, contrôles',
  attente_depot: 'Attente au dépôt / terminal',
  documents: 'Problème de documents',
  carburant_frais: 'Carburant ou frais de route',
  chauffeur: 'Chauffeur (retard, absence, injoignable)',
  bureau: 'Bureau (retour pas organisé à temps)',
  autre: 'Autre'
};
export const STAGES = {
  en_route: 'Départ vers le client',
  dechargement: 'Livraison et déchargement',
  restitution: 'Restitution du vide'
};

const H = 3600 * 1000;
const iso = ms => new Date(ms).toISOString();
const ms = v => (v ? Date.parse(v.includes('T') ? v : v.replace(' ', 'T') + 'Z') : null);
export const fmtTs = v => v ? new Date(ms(v)).toLocaleString('fr-FR', { timeZone: 'Africa/Douala', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(' ', ' à ') : '—';
const dFr = d => d ? d.split('-').reverse().slice(0, 2).join('/') : '—';
const first = n => String(n || '').trim().split(/\s+/).pop() || '';

export function fuSettings() {
  const n = (k, d) => { const v = parseFloat(getSetting(k)); return Number.isFinite(v) && v > 0 ? v : d; };
  return {
    en_route_hours: n('fu_en_route_hours', 3),
    grace_hours: n('fu_grace_hours', 2),
    notify_editors: getSetting('fu_notify_editors') === '1',
    quiet_start: 22, quiet_end: 6
  };
}
const roles = () => (fuSettings().notify_editors ? ['superadmin', 'editor'] : ['superadmin']);

/** Numéro WhatsApp international (Cameroun par défaut) */
export function waPhone(p) {
  let d = String(p || '').replace(/[^\d]/g, '');
  if (!d) return null;
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 9 && /^[62]/.test(d)) d = '237' + d;
  return d.length >= 11 ? d : null;
}

function hourDouala() {
  return Number(new Intl.DateTimeFormat('fr-FR', { timeZone: 'Africa/Douala', hour: '2-digit', hour12: false }).format(new Date()));
}
const quietNow = () => { const h = hourDouala(), s = fuSettings(); return h >= s.quiet_start || h < s.quiet_end; };

export function getContainer(id) {
  const c = db.prepare(`${BASE_SELECT} WHERE c.id = ?`).get(id);
  return c ? enrich([c])[0] : null;
}
export function zoneOf(c) {
  return (c.zone_id && db.prepare('SELECT * FROM delivery_zones WHERE id = ?').get(c.zone_id)) || zoneFor(c.client_town, c.destination);
}

/** Échéances attendues de chaque étape (horodatages UTC) */
export function dues(c) {
  const z = zoneOf(c) || { unload_hours: 15, return_hours: 18, name: 'Autre destination' };
  const s = fuSettings();
  const realExit = ms(c.exit_ts) || ms(c.created_at) || Date.now();
  // Conteneur repris dans le suivi après coup : les délais partent de la reprise
  // (le chauffeur n'avait pas encore de lien), pas de la vraie sortie.
  const exit = Math.max(realExit, ms(c.fu_base_ts) || 0);
  const s1 = exit + s.en_route_hours * H;
  const s2 = exit + z.unload_hours * H;
  const s3 = (ms(c.unloaded_ts) || s2) + z.return_hours * H;
  return { zone: z, exit: iso(realExit), en_route: iso(s1), dechargement: iso(s2), restitution: iso(s3) };
}
const stageDone = (c, stage) => stage === 'en_route' ? !!(c.departed_ts || c.delivered_ts || c.unloaded_ts || c.returned_at)
  : stage === 'dechargement' ? !!(c.unloaded_ts || c.unloaded_at || c.returned_at)
  : !!c.returned_at;
const stageDoneTs = (c, stage) => stage === 'en_route' ? (c.departed_ts || c.delivered_ts || c.unloaded_ts || c.returned_ts)
  : stage === 'dechargement' ? (c.unloaded_ts || c.returned_ts) : c.returned_ts;

// ── Liens chauffeurs ─────────────────────────────────────────────────────────
function newToken() { return crypto.randomBytes(12).toString('base64url'); }
export function activeLink(cid, leg) {
  return db.prepare('SELECT * FROM container_links WHERE container_id = ? AND leg = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1').get(cid, leg);
}
export function ensureLink(c, leg, by = 'system') {
  const ex = activeLink(c.id, leg);
  const driverId = leg === 'retour' ? c.return_driver_id : c.driver_id;
  const driverName = leg === 'retour' ? c.return_driver_name : c.driver_name;
  if (ex && (ex.driver_id || null) === (driverId || null)) return ex;
  if (ex) db.prepare('UPDATE container_links SET revoked_at = CURRENT_TIMESTAMP WHERE token = ?').run(ex.token);
  const phone = driverId ? db.prepare('SELECT phone FROM drivers WHERE id = ?').get(driverId)?.phone : null;
  const token = newToken();
  db.prepare('INSERT INTO container_links (token, container_id, leg, driver_id, driver_name, phone, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(token, c.id, leg, driverId || null, driverName || null, phone || null, by);
  return db.prepare('SELECT * FROM container_links WHERE token = ?').get(token);
}
export const linkPath = l => (l ? `/c/${l.token}` : null);

// ── Textes WhatsApp ─────────────────────────────────────────────────────────
function franchiseText(c) {
  if (c.status === 'restitue') return c.detention_days ? `rendu avec ${c.detention_days} j de détention` : 'rendu dans la franchise';
  if (c.level === 'depasse') return `jusqu'au ${dFr(c.deadline)} — *${c.detention_days} j de détention*`;
  if (c.level === 'aujourdhui') return `jusqu'au ${dFr(c.deadline)} — *dernier jour*`;
  return `jusqu'au ${dFr(c.deadline)} (J-${c.days_left})`;
}
export function report(c, headline, extra = []) {
  const who = c.return_driver_name && ['vide_retour', 'restitue'].includes(c.status) ? `${c.return_truck_code || ''} · ${c.return_driver_name}` : `${c.truck_code || ''} · ${c.driver_name || 'chauffeur ?'}`;
  return [
    headline,
    `*${who.replace(/^ · /, '')}*`,
    `Client : *${c.client_name || '—'}*${c.client_town ? ' — ' + c.client_town : (c.destination ? ' — ' + c.destination : '')}`,
    `Marchandise : ${c.goods || '—'}`,
    `BL : ${c.bl_number || '—'}`,
    `Conteneur : ${c.container_number}${c.container_size ? ' ' + c.container_size + "'" : ''}${c.line_name ? ' (' + c.line_name + ')' : ''}`,
    `Sortie du port : ${fmtTs(c.exit_ts)}`,
    `Franchise : ${franchiseText(c)}`,
    ...extra
  ].join('\n');
}
export function driverText(c, kind, name) {
  const hi = `Bonjour ${first(name) || ''},`.replace(' ,', ',');
  const what = `le conteneur *${c.container_number}*${c.container_size ? ' ' + c.container_size + "'" : ''} pour *${c.client_name || '—'}*${c.client_town ? ' (' + c.client_town + ')' : ''}`;
  const goods = `Marchandise : ${c.goods || '—'} · BL ${c.bl_number || '—'}`;
  if (kind === 'cp_dechargement') return `${hi}\n${what} devrait être *déchargé* maintenant.\n${goods}\n\nOuvrez le lien et appuyez sur le bouton :\n{{LIEN}}`;
  if (kind === 'cp_retour') return `${hi}\nle *vide* ${c.container_number} (${c.client_name || '—'}) doit être *rendu*.\nAu dépôt, photographiez : *l'EIR plein*, *l'EIR vide* et *le bon de livraison*.\n\nOuvrez le lien :\n{{LIEN}}`;
  if (kind === 'retard') return `${hi}\nnous attendons votre mise à jour pour ${what}.\n\nOuvrez le lien et appuyez sur le bouton :\n{{LIEN}}`;
  return `${hi}\nvous transportez ${what}.\n${goods}\n\nOuvrez ce lien et appuyez sur *EN ROUTE* quand vous partez :\n{{LIEN}}`;
}

// ── Boîte « À envoyer » du superadmin ────────────────────────────────────────
let silent = false; // reprise en masse : un seul message récapitulatif
function pushItem(item, c) {
  if (silent || quietNow()) return; // la nuit : envoyé dans le résumé de 6 h
  db.prepare('UPDATE followup_items SET pushed_at = CURRENT_TIMESTAMP WHERE id = ?').run(item.id);
  notifyRoles(roles(), {
    title: item.title,
    body: `${c.container_number} · ${c.client_name || ''}${c.client_town ? ' (' + c.client_town + ')' : ''} · ${[c.truck_code, c.driver_name].filter(Boolean).join(' · ')}`,
    url: `/suivi?item=${item.id}`, tag: `fu-${item.id}`, urgency: item.kind === 'retard' ? 'high' : 'normal'
  });
}
export function createItem(c, kind, ref, title, detail = null, driverMsg = 0) {
  const r = db.prepare('INSERT OR IGNORE INTO followup_items (container_id, kind, ref, title, detail, driver_msg) VALUES (?, ?, ?, ?, ?, ?)')
    .run(c.id, kind, ref || '', title, detail, driverMsg ? 1 : 0);
  if (!r.changes) return null;
  const item = db.prepare('SELECT * FROM followup_items WHERE id = ?').get(r.lastInsertRowid);
  pushItem(item, c);
  return item;
}

/** Appelé par lib/containers.js quand l'agent enregistre une sortie */
export function onContainerCreated(id) {
  const c = getContainer(id);
  if (!c || !c.followup) return;
  ensureLink(c, 'aller', 'system');
  createItem(c, 'depart', 'depart', `Nouvelle sortie : ${c.truck_code || ''} · ${first(c.driver_name) || 'chauffeur ?'} → ${c.client_name || '—'}`, null, 1);
}
hooks.created = onContainerCreated;

// ── Étapes (chauffeur par son lien, ou bureau à sa place) ────────────────────
export function allowedSteps(c, link) {
  if (['restitue', 'annule'].includes(c.status)) return [];
  const doneIdx = Math.max(-1, ...STEP_ORDER.map((k, i) => (c[STEP[k].ts] || c[STEP[k].date] ? i : -1)));
  let pool = STEP_ORDER;
  if (link) {
    const returnByOther = c.return_driver_id && link.leg === 'aller' && c.return_driver_id !== link.driver_id;
    if (link.leg === 'retour') pool = ['vide_retour', 'restitue'];
    else if (returnByOther) pool = ['en_livraison', 'chez_client', 'decharge'];
  }
  return pool.filter(k => STEP_ORDER.indexOf(k) > doneIdx);
}
export function nextStep(c, link) { return allowedSteps(c, link)[0] || null; }

export function docsOf(cid) {
  const rows = db.prepare('SELECT * FROM container_docs WHERE container_id = ? ORDER BY id').all(cid);
  const latest = {};
  for (const r of rows) latest[r.doc_type] = r;
  return latest;
}
export const missingDocs = cid => { const d = docsOf(cid); return Object.keys(DOCS).filter(k => !d[k]); };

/**
 * Applique une étape. actor = { by: 'chauffeur:Eric' | 'bureau:admin', token?, label }
 */
export function applyStep(cid, step, actor) {
  const c = getContainer(cid);
  if (!c) throw Object.assign(new Error('Conteneur introuvable.'), { code: 404 });
  if (!STEP[step]) throw Object.assign(new Error('Étape inconnue.'), { code: 400 });
  if (['restitue', 'annule'].includes(c.status)) throw Object.assign(new Error(c.status === 'restitue' ? 'Ce conteneur est déjà rendu. Merci !' : 'Cette sortie a été annulée par le bureau.'), { code: 409 });
  const link = actor.token ? db.prepare('SELECT * FROM container_links WHERE token = ?').get(actor.token) : null;
  if (link && !allowedSteps(c, link).includes(step)) throw Object.assign(new Error('Cette étape n\'est pas (ou plus) possible.'), { code: 409 });
  if (step === 'restitue') {
    const miss = missingDocs(c.id);
    if (miss.length) throw Object.assign(new Error(`Photos manquantes : ${miss.map(k => DOCS[k]).join(', ')}.`), { code: 400, missing: miss });
  }
  const now = new Date().toISOString();
  const day = today();
  const prev = JSON.stringify({ status: c.status, step });
  const sets = [`${STEP[step].date} = ?`, `${STEP[step].ts} = ?`, 'status = ?', 'last_step_ts = ?', 'last_step_by = ?', 'last_step_prev = ?', 'updated_at = CURRENT_TIMESTAMP'];
  const vals = [day, now, step, now, actor.token || actor.by, prev];
  if (step === 'restitue') {
    const d = docsOf(c.id);
    sets.push('eir_photo = ?', 'returned_by = ?');
    vals.push(d.eir_vide ? `/api/containers/eir/${d.eir_vide.file}` : null, actor.by);
  }
  db.prepare(`UPDATE containers SET ${sets.join(', ')} WHERE id = ?`).run(...vals, c.id);
  addEvent(c.id, step, `${STEP[step].label} — ${actor.label}`, actor.by, day);

  // Étapes terminées : on ferme les retards correspondants (le motif reste à saisir s'il y a eu retard)
  const after = getContainer(c.id);
  for (const st of Object.keys(STAGES)) if (stageDone(after, st)) db.prepare('UPDATE container_delays SET done_ts = COALESCE(done_ts, ?) WHERE container_id = ? AND stage = ?').run(now, c.id, st);
  // Points de contrôle devenus inutiles
  if (stageDone(after, 'dechargement')) db.prepare(`UPDATE followup_items SET done_at = CURRENT_TIMESTAMP, done_by = 'auto' WHERE container_id = ? AND kind = 'cp_dechargement' AND done_at IS NULL AND sent_driver_at IS NULL`).run(c.id);
  if (step === 'restitue') {
    db.prepare(`UPDATE followup_items SET done_at = CURRENT_TIMESTAMP, done_by = 'auto' WHERE container_id = ? AND kind IN ('cp_dechargement','cp_retour','depart') AND done_at IS NULL AND sent_driver_at IS NULL`).run(c.id);
    db.prepare('UPDATE container_links SET revoked_at = CURRENT_TIMESTAMP WHERE container_id = ? AND revoked_at IS NULL').run(c.id);
  }
  // Rapport pour le groupe
  const extra = step === 'restitue' ? ['Documents reçus : EIR plein, EIR vide, bon de livraison'] : [];
  createItem(after, 'event', `${step}-${now}`, `${STEP[step].label} : ${after.truck_code || ''} · ${first(actor.name || after.driver_name)}`,
    report(after, `*${STEP[step].label.toUpperCase()}*`, [...extra, `Heure : ${fmtTs(now)}${actor.by.startsWith('bureau') ? ' (saisi par le bureau)' : ''}`]));
  return after;
}

/** Annuler la dernière étape (5 minutes, même lien) */
export function undoStep(cid, token) {
  const c = getContainer(cid);
  if (!c || !c.last_step_ts || c.last_step_by !== token) throw Object.assign(new Error('Rien à annuler.'), { code: 409 });
  if (Date.now() - ms(c.last_step_ts) > 5 * 60 * 1000) throw Object.assign(new Error('Plus de 5 minutes : demandez au bureau de corriger.'), { code: 409 });
  const prev = JSON.parse(c.last_step_prev || '{}');
  if (!STEP[prev.step]) throw Object.assign(new Error('Rien à annuler.'), { code: 409 });
  db.prepare(`UPDATE containers SET ${STEP[prev.step].date} = NULL, ${STEP[prev.step].ts} = NULL, status = ?, last_step_ts = NULL, last_step_by = NULL, last_step_prev = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
    .run(prev.status || 'en_route', c.id);
  addEvent(c.id, 'modif', `Étape « ${STEP[prev.step].label} » annulée par le chauffeur (erreur).`, 'chauffeur');
  // Le rapport non encore partagé est retiré de la boîte
  db.prepare(`UPDATE followup_items SET done_at = CURRENT_TIMESTAMP, done_by = 'annulé' WHERE container_id = ? AND kind = 'event' AND ref LIKE ? AND sent_group_at IS NULL AND done_at IS NULL`).run(c.id, `${prev.step}-%`);
  if (prev.step === 'restitue') db.prepare('UPDATE container_links SET revoked_at = NULL WHERE container_id = ? AND token = ?').run(c.id, token);
  return getContainer(c.id);
}

/** Retour du vide confié à un chauffeur (frais de route = avance) */
export function assignReturn(cid, driverId, frais, staff) {
  const c = getContainer(cid);
  if (!c) throw Object.assign(new Error('Conteneur introuvable.'), { code: 404 });
  if (['restitue', 'annule'].includes(c.status)) throw Object.assign(new Error('Conteneur déjà clos.'), { code: 409 });
  const d = db.prepare('SELECT id, name, assigned_truck FROM drivers WHERE id = ?').get(driverId);
  if (!d) throw Object.assign(new Error('Chauffeur introuvable.'), { code: 400 });
  const amount = Math.max(0, parseInt(String(frais || '').replace(/[^\d]/g, ''), 10) || 0);
  db.exec('BEGIN');
  try {
    if (c.return_advance_id) db.prepare('DELETE FROM driver_advances WHERE id = ?').run(c.return_advance_id);
    let adv = null;
    if (amount) adv = db.prepare(`INSERT INTO driver_advances (driver_id, advance_date, type, amount_fcfa, motif, notes, created_by) VALUES (?, ?, 'avance', ?, ?, ?, ?)`)
      .run(d.id, today(), amount, `Frais de route — retour du vide ${c.container_number}`, `${c.client_name || ''}${c.client_town ? ' (' + c.client_town + ')' : ''} · BL ${c.bl_number || '—'}`, staff).lastInsertRowid;
    db.prepare('UPDATE containers SET return_driver_id = ?, return_driver_name = ?, return_truck_code = ?, return_advance_id = ?, return_assigned_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(d.id, d.name, d.assigned_truck || null, adv, c.id);
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
  addEvent(c.id, 'retour', `Retour du vide confié à ${d.name}${d.assigned_truck ? ' (' + d.assigned_truck + ')' : ''}${amount ? ` · frais de route ${amount.toLocaleString('fr-FR')} FCFA (avance)` : ''}`, staff);
  const after = getContainer(c.id);
  const link = ensureLink(after, 'retour', staff);
  return { container: after, link };
}

// ── Contrôle périodique : points de contrôle et retards ──────────────────────
export function tick() {
  const now = Date.now();
  const s = fuSettings();
  const open = enrich(db.prepare(`${BASE_SELECT} WHERE c.followup = 1 AND c.status NOT IN ('restitue','annule')`).all());
  for (const c of open) {
    const d = dues(c);
    // Point de contrôle 2 : devrait être déchargé
    if (now >= ms(d.dechargement) && !stageDone(c, 'dechargement'))
      createItem(c, 'cp_dechargement', 'cp2', `Devrait être déchargé : ${c.truck_code || ''} · ${first(c.driver_name)} chez ${c.client_name || '—'}`, null, 1);
    // Point de contrôle 3 : le vide devrait être restitué
    if (now >= ms(d.restitution) && !c.returned_at)
      createItem(c, 'cp_retour', 'cp3', `Vide à restituer : ${c.container_number} (${c.client_name || '—'})`, null, 1);
    // Retards : motif à saisir par le superadmin
    for (const stage of Object.keys(STAGES)) {
      const limit = ms(d[stage]) + (stage === 'en_route' ? 0 : s.grace_hours * H);
      if (now < limit || stageDone(c, stage)) continue;
      const drv = stage === 'restitution' && c.return_driver_id ? { id: c.return_driver_id, name: c.return_driver_name } : { id: c.driver_id, name: c.driver_name };
      const r = db.prepare('INSERT OR IGNORE INTO container_delays (container_id, stage, driver_id, driver_name, due_ts) VALUES (?, ?, ?, ?, ?)').run(c.id, stage, drv.id || null, drv.name || null, d[stage]);
      if (r.changes) createItem(c, 'retard', stage, `Retard — ${STAGES[stage]} : ${first(drv.name) || '?'} · ${c.container_number}`, null, 1);
    }
  }
  // Après la nuit : un seul résumé des notifications retenues
  if (!quietNow()) {
    const held = db.prepare('SELECT COUNT(*) AS n FROM followup_items WHERE pushed_at IS NULL AND done_at IS NULL').get().n;
    if (held) {
      db.prepare('UPDATE followup_items SET pushed_at = CURRENT_TIMESTAMP WHERE pushed_at IS NULL').run();
      notifyRoles(roles(), { title: `Suivi : ${held} action(s) en attente`, body: 'Sorties, points de contrôle et retards de la nuit. Touchez pour envoyer.', url: '/suivi', tag: 'fu-morning' });
    }
  }
}

/**
 * Reprise des sorties déjà saisies avant le suivi (ex : lundi, mardi, hier).
 * Tous les conteneurs encore dehors (vide pas rendu), importés en voyage ou non,
 * sortis depuis `days` jours, entrent dans le suivi : lien chauffeur créé,
 * « Sortie à suivre » dans À faire, et les délais partent de maintenant.
 */
export function backfillFollowup(days = 7, by = 'system') {
  const since = addDays(today(), -Math.max(1, Math.min(60, days)));
  // 1) Lignes de fiches avec conteneur mais pas encore de suivi détention
  const rows = db.prepare(`
    SELECT r.id FROM port_exit_rows r JOIN port_sheets s ON s.id = r.sheet_id
    WHERE r.container_number IS NOT NULL AND r.container_number <> '' AND r.status <> 'rejete' AND s.sheet_date >= ?
      AND NOT EXISTS (SELECT 1 FROM containers c WHERE c.port_row_id = r.id)`).all(since);
  for (const r of rows) syncFromRow(r.id, 'system');
  // 2) Conteneurs encore dehors, pas encore suivis
  const list = db.prepare(`SELECT id FROM containers WHERE followup = 0 AND status NOT IN ('restitue','annule') AND exit_date >= ? ORDER BY exit_date, id`).all(since);
  const now = new Date().toISOString();
  silent = true;
  try {
    for (const { id } of list) {
      db.prepare('UPDATE containers SET followup = 1, fu_base_ts = ? WHERE id = ?').run(now, id);
      const c = getContainer(id);
      ensureLink(c, 'aller', by);
      if (c.return_driver_id) ensureLink(c, 'retour', by);
      createItem(c, 'depart', 'depart', `Sortie à suivre (saisie le ${c.exit_date.split('-').reverse().slice(0, 2).join('/')}) : ${c.truck_code || ''} · ${first(c.driver_name) || 'chauffeur ?'} → ${c.client_name || '—'}`, null, 1);
      addEvent(id, 'info', 'Ajouté au suivi chauffeurs (sortie saisie avant la mise en service). Les délais partent de maintenant.', by);
    }
  } finally { silent = false; }
  if (list.length && !quietNow()) {
    db.prepare('UPDATE followup_items SET pushed_at = CURRENT_TIMESTAMP WHERE pushed_at IS NULL').run();
    notifyRoles(roles(), { title: `${list.length} conteneur(s) ajoutés au suivi`, body: 'Sorties des derniers jours encore dehors. Ouvrez « À faire » et envoyez les liens aux chauffeurs.', url: '/suivi', tag: 'fu-backfill' });
  }
  return list.length;
}

export function startFollowup() {
  // Une fois, à la mise à jour : reprise des 7 derniers jours
  try {
    if (!getSetting('fu_backfill_done')) {
      const n = backfillFollowup(7, 'system');
      db.prepare(`INSERT OR REPLACE INTO app_settings (key, value, updated_by) VALUES ('fu_backfill_done', ?, 'system')`).run(String(n));
      if (n) console.log(`[Suivi] ${n} conteneur(s) des 7 derniers jours ajoutés au suivi.`);
    }
  } catch (e) { console.error('[Suivi] Reprise:', e.message); }
  setTimeout(() => { try { tick(); } catch (e) { console.error('[Suivi]', e.message); } }, 15000);
  setInterval(() => { try { tick(); } catch (e) { console.error('[Suivi]', e.message); } }, 2 * 60 * 1000);
}
