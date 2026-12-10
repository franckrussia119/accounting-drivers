/**
 * v4.31 — Assistant IA (Google Gemini, offre gratuite)
 *
 * Fonctionnement :
 *   1. Gemini traduit la question (français ou anglais) en UNE requête SQL SELECT
 *   2. Le serveur vérifie la requête (lecture seule, tables autorisées) et
 *      l'exécute sur une connexion SQLite OUVERTE EN LECTURE SEULE
 *   3. Gemini rédige la réponse dans la langue de la question, à partir des
 *      vrais résultats — il ne peut pas inventer de chiffres
 *
 * La clé API se règle dans l'application (superadmin) ou via GEMINI_API_KEY.
 */
import express from 'express';
import { getSetting, setSetting, getReadonlyDb } from '../db.js';
import { requireRole, logAudit } from '../auth.js';
import { todayISO } from '../lib/assignments.js';

export const assistantRouter = express.Router();

const BASE_URL = process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta';
// v4.34 : plus de liste figée. Le serveur demande à Google quels modèles la clé
// peut utiliser (models.list) et choisit le meilleur automatiquement. Si un modèle
// est refusé ou a épuisé son quota gratuit, il passe au suivant.
const DEFAULT_MODEL = 'auto';
const FALLBACK_MODELS = ['gemini-flash-latest', 'gemini-2.5-flash', 'gemini-flash-lite-latest', 'gemini-2.5-flash-lite'];
const MAX_ROWS = 200;
function apiKey() { return getSetting('gemini_api_key', process.env.GEMINI_API_KEY || null); }
function model() { return getSetting('gemini_model', process.env.GEMINI_MODEL || DEFAULT_MODEL) || DEFAULT_MODEL; }
let lastError = null; // dernière erreur (affichée dans le diagnostic)
const remember = e => { lastError = { at: new Date().toISOString(), code: e.code, message: e.message }; };

// ── Tables visibles par l'assistant (jamais users / audit_log / app_settings) ──
const ALLOWED_TABLES = [
  'trucks', 'drivers', 'trips', 'fuel_expenses', 'maintenance_records', 'other_expenses',
  'driver_advances', 'subcontractors', 'subcontractor_trips', 'truck_assignments',
  'port_sheets', 'port_exit_rows', 'fleet_documents', 'containers', 'shipping_lines', 'container_events', 'container_delays', 'delivery_zones'
];
const FORBIDDEN = /\b(insert|update|delete|drop|alter|create|attach|detach|pragma|vacuum|reindex|analyze|begin|commit|rollback|savepoint|release|load_extension)\b/i;

const SCHEMA = `
Base SQLite d'une société de transport routier de conteneurs (YM-TRANSIT, Douala, Cameroun). Montants en FCFA (entiers). Dates texte 'YYYY-MM-DD'.

trucks(id, code TEXT ex 'TR-01' — identifiant utilisé partout, brand_model, license_plate, year, current_km, status 'actif'|'en_maintenance'|'inactif')
drivers(id, name, assigned_truck TEXT = trucks.code du camion HABITUEL, is_contractor 0/1, is_active 0/1, phone)
trips(id, driver_id → drivers.id = chauffeur qui a CONDUIT, truck_id TEXT = trucks.code, trip_date, route TEXT = trajet/destination,
      recette = montant facturé au client, dep_carburant, pesee, peage, montant_remis = dep_carburant+pesee+peage remis au chauffeur,
      marge_nette = recette - montant_remis, cargo, bl_number, container_number, client_name, notes,
      usual_driver_id → drivers.id chauffeur habituel du camion, is_exchange 1 si le chauffeur n'était pas le chauffeur habituel du camion)
      → un voyage = un conteneur transporté. Nombre de conteneurs = COUNT des voyages avec container_number non vide.
fuel_expenses(id, driver_id, truck_id = trucks.code, expense_date, liters, amount_fcfa, station, km_at_fill)  -- pleins en station
maintenance_records(id, truck_id = trucks.code, driver_id, record_date, service_type ex 'vidange','pneus','freins','panne', description, amount_fcfa, garage, km)
other_expenses(id, driver_id, truck_id, expense_date, category ex 'péage','amende','assurance', description, amount_fcfa)
driver_advances(id, driver_id, advance_date, type 'avance'|'remboursement', amount_fcfa, motif)  -- solde dû = SUM(avance) - SUM(remboursement)
subcontractors(id, name, contact, phone, is_active)  -- transporteurs externes
subcontractor_trips(id, subcontractor_id, trip_date, destination, goods, bl_number, container_number, client_revenue, subcontractor_cost, margin = client_revenue - subcontractor_cost)
truck_assignments(id, truck_code = trucks.code, driver_id, start_date, end_date NULL=en cours, reason 'maladie'|'panne'|'conge'|'remplacement'|'autre')
      → échanges temporaires : pendant la période, driver_id conduit truck_code à la place du chauffeur habituel
port_sheets(id, sheet_no, sheet_date, port, agent_name, status 'brouillon'|'soumis'|'valide')  -- fiches de sortie port
port_exit_rows(id, sheet_id, exit_time, truck_code, is_external, external_company, driver_id, driver_name, bl_number, container_number, container_size '20'|'40', client_name, destination, frais_route = frais de route remis par l'agent, avance, carburant (anciennes fiches), status 'en_attente'|'a_corriger'|'importe'|'rejete')
fleet_documents(id, entity_type 'truck'|'driver', entity_id, doc_type, doc_name, issue_date, expiry_date, amount_fcfa)  -- assurance, visite technique, permis...
shipping_lines(id, name, free_days_20, free_days_40 = jours de franchise, rate_20, rate_40 = tarif détention FCFA/jour, depots)
containers(id, port_row_id, container_number, container_size, bl_number, shipping_line_id = shipping_lines.id, client_name, destination, truck_code, driver_id, driver_name, exit_date = sortie du port (jour 1), free_days, status 'en_route'|'chez_client'|'decharge'|'vide_retour'|'restitue'|'annule', delivered_at, unloaded_at, empty_at, returned_at = vide rendu, return_depot, eir_number, invoice_amount = détention facturée, responsibility 'client'|'chauffeur'|'societe'|'compagnie', recharge_status 'a_refacturer'|'refacture'|'paye')
  -> dernier jour gratuit = date(exit_date, '+' || (free_days-1) || ' day') ; en cours = status NOT IN ('restitue','annule')
  -> jours de détention = max(0, julianday(COALESCE(returned_at, date('now'))) - julianday(MAX(dernier jour gratuit, veille de la mise en service)))  [mise en service : voir contexte]
container_events(id, container_id, event, event_date, detail)  -- historique du conteneur
  containers a aussi : goods = marchandise, client_town = ville du client, departed_ts/delivered_ts/unloaded_ts/empty_ts/returned_ts = heures exactes des étapes (UTC), return_driver_id/return_driver_name = chauffeur qui ramène le vide
container_delays(id, container_id, stage 'en_route'|'dechargement'|'restitution', driver_id, driver_name, due_ts, reason_code 'client_pas_pret'|'attente_dechargement'|'panne'|'route'|'attente_depot'|'documents'|'carburant_frais'|'chauffeur'|'bureau'|'autre', note)  -- retards des chauffeurs et leurs motifs
delivery_zones(id, name, unload_hours, return_hours)  -- délais attendus par destination
`;

function dateContext() {
  const t = new Date(todayISO() + 'T12:00:00');
  const iso = d => d.toISOString().slice(0, 10);
  const dow = (t.getDay() + 6) % 7; // lundi = 0
  const monday = new Date(t); monday.setDate(t.getDate() - dow);
  const lastMonday = new Date(monday); lastMonday.setDate(monday.getDate() - 7);
  const lastSunday = new Date(monday); lastSunday.setDate(monday.getDate() - 1);
  const monthStart = new Date(t.getFullYear(), t.getMonth(), 1, 12);
  const prevMonthStart = new Date(t.getFullYear(), t.getMonth() - 1, 1, 12);
  const prevMonthEnd = new Date(t.getFullYear(), t.getMonth(), 0, 12);
  return `Aujourd'hui = ${iso(t)}. Cette semaine = ${iso(monday)} → ${iso(t)} (semaine du lundi). Semaine dernière = ${iso(lastMonday)} → ${iso(lastSunday)}. ` +
    `Ce mois = ${iso(monthStart)} → ${iso(t)}. Mois dernier = ${iso(prevMonthStart)} → ${iso(prevMonthEnd)}. Cette année = ${t.getFullYear()}-01-01 → ${iso(t)}.`;
}

// ── Appel Gemini ─────────────────────────────────────────────────────────────
const KEY_PROBLEM = /api[ _]?key|API_KEY_INVALID|unregistered callers|ACCESS_TOKEN_TYPE_UNSUPPORTED|credential|unauthenticated|PERMISSION_DENIED.*(key|project)/i;

/** Message clair quand le serveur n'arrive pas à joindre Google */
function networkError(e) {
  const c = e?.cause?.code || e?.code || '';
  let why = 'le serveur n\'arrive pas à joindre Google';
  if (e?.name === 'AbortError') why = 'Google n\'a pas répondu à temps (connexion lente ou coupée)';
  else if (/ENOTFOUND|EAI_AGAIN/.test(c)) why = 'le serveur ne trouve pas l\'adresse de Google (pas d\'internet ou DNS bloqué sur le serveur)';
  else if (/ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH/.test(c)) why = 'la connexion vers Google est bloquée (pare-feu ou réseau du serveur)';
  else if (/CERT|SSL|TLS/i.test(c)) why = 'problème de certificat HTTPS sur le serveur';
  return Object.assign(new Error(`Impossible de joindre Google Gemini : ${why}.${c ? ' [' + c + ']' : ''}`), { code: 'NETWORK' });
}

async function googleFetch(url, opts = {}, ms = 30000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctrl.signal }); }
  catch (e) { throw networkError(e); }
  finally { clearTimeout(timer); }
}

function classify(resp, data) {
  const g = data?.error?.message || `HTTP ${resp.status}`;
  const status = data?.error?.status || '';
  const err = new Error(g);
  err.http = resp.status;
  err.google = `${resp.status} ${status} — ${g}`.trim();
  if (resp.status === 429 || status === 'RESOURCE_EXHAUSTED') { err.code = 'QUOTA'; err.daily = /per ?day|PerDay|daily/i.test(g); }
  else if ((resp.status === 400 || resp.status === 401 || resp.status === 403) && KEY_PROBLEM.test(g + ' ' + status)) err.code = 'BAD_KEY';
  else if (/location is not supported|User location/i.test(g)) err.code = 'REGION';
  else if (resp.status === 403 || resp.status === 404 || (resp.status === 400 && /model/i.test(g))) err.code = 'MODEL';
  else err.code = 'API';
  return err;
}

// ── Découverte des modèles autorisés pour la clé (cache 6 h) ─────────────────
let modelCache = { key: null, at: 0, list: [] };
const EXCLUDE = /(image|tts|audio|live|embedding|vision|computer|robotics|native|learnlm|gemma|aqa|veo|imagen|nano|banana|thinking)/i;
function rankModel(name) {
  // Famille d'abord (flash = meilleur équilibre ; flash-lite = plus de quota ; pro = quota gratuit faible),
  // puis la version la plus récente (les alias « -latest » pointent sur la dernière).
  const family = /flash-lite/.test(name) ? 200 : /flash/.test(name) ? 300 : /pro/.test(name) ? 100 : 0;
  const v = /-latest$/.test(name) ? 9.9 : parseFloat((name.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1] || '0');
  return family + v * 10 - (/preview|exp/.test(name) ? 3 : 0);
}
export async function listModels(key, { fresh = false } = {}) {
  if (!fresh && modelCache.key === key && Date.now() - modelCache.at < 6 * 3600 * 1000 && modelCache.list.length) return modelCache.list;
  const resp = await googleFetch(`${BASE_URL}/models?pageSize=200`, { headers: { 'x-goog-api-key': key } }, 15000);
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw classify(resp, data);
  const list = (data.models || [])
    .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map(m => String(m.name || '').replace(/^models\//, ''))
    .filter(n => /^gemini-/.test(n) && !EXCLUDE.test(n))
    .sort((a, b) => rankModel(b) - rankModel(a));
  modelCache = { key, at: Date.now(), list };
  return list;
}

async function candidateModels(key) {
  const chosen = model();
  let list = [];
  try { list = await listModels(key); }
  catch (e) { if (e.code === 'BAD_KEY' || e.code === 'NETWORK' || e.code === 'REGION') throw e; list = []; }
  const discovered = list.length > 0;
  if (!discovered) list = FALLBACK_MODELS;
  // Un modèle choisi à la main n'est essayé en premier que s'il existe encore pour cette clé
  const useChosen = chosen && chosen !== 'auto' && (!discovered || list.includes(chosen));
  const ordered = useChosen ? [chosen, ...list.filter(m => m !== chosen)] : list;
  return [...new Set(ordered)].slice(0, 6);
}

async function callModel(m, key, body) {
  const resp = await googleFetch(`${BASE_URL}/models/${encodeURIComponent(m)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(body)
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw classify(resp, data);
  const text = (data?.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('').trim();
  if (!text) {
    const reason = data?.promptFeedback?.blockReason || data?.candidates?.[0]?.finishReason;
    throw Object.assign(new Error(`Réponse vide de Gemini${reason ? ' (' + reason + ')' : ''}.`), { code: 'API' });
  }
  return text;
}

let lastWorkingModel = null;
async function gemini(systemText, userText, { json = false, history = [] } = {}) {
  const key = apiKey();
  if (!key) throw Object.assign(new Error('NO_KEY'), { code: 'NO_KEY' });
  const contents = [
    ...history.slice(-6).map(h => ({ role: h.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(h.text || '').slice(0, 2000) }] })),
    { role: 'user', parts: [{ text: userText }] }
  ];
  const body = {
    systemInstruction: { parts: [{ text: systemText }] },
    contents,
    generationConfig: { temperature: json ? 0 : 0.3, ...(json ? { responseMimeType: 'application/json' } : {}) }
  };
  let candidates;
  try { candidates = await candidateModels(key); } catch (e) { return finalError(e); }
  // Le dernier modèle qui a marché passe en premier (évite de retenter un modèle à quota épuisé)
  if (lastWorkingModel && candidates.includes(lastWorkingModel) && model() === 'auto') candidates = [lastWorkingModel, ...candidates.filter(m => m !== lastWorkingModel)];
  const tried = [];
  let lastErr = null, quotaHit = null;
  for (const m of candidates) {
    try {
      const text = await callModel(m, key, body);
      lastWorkingModel = m;
      return text;
    } catch (e) {
      tried.push(`${m} (${e.code})`);
      lastErr = e;
      if (e.code === 'QUOTA') { quotaHit = e; continue; }   // quota propre à chaque modèle : on essaie le suivant
      if (e.code === 'MODEL' || e.code === 'API') continue;
      break; // clé, région ou réseau : changer de modèle n'y changera rien
    }
  }
  if (quotaHit && (!lastErr || lastErr.code !== 'BAD_KEY')) lastErr = quotaHit;
  lastErr.tried = tried;
  return finalError(lastErr);
}

function finalError(e) {
  const g = e.google ? ` [Google : ${e.google}]` : '';
  let out;
  if (e.code === 'BAD_KEY') out = Object.assign(new Error(`Clé API refusée par Google : elle est fausse, supprimée ou pas encore activée. Créez une nouvelle clé sur aistudio.google.com/apikey et collez-la dans les réglages (roue dentée).${g}`), { code: 'BAD_KEY' });
  else if (e.code === 'QUOTA') out = Object.assign(new Error(e.daily
    ? `Quota gratuit du jour épuisé sur tous les modèles disponibles : l'assistant revient demain (vers 9 h, heure de Douala). Pour ne plus être limité, activez la facturation sur le projet Google.${g}`
    : `Trop de questions en peu de temps pour l'offre gratuite de Google : réessayez dans une minute.${g}`), { code: 'QUOTA' });
  else if (e.code === 'REGION') out = Object.assign(new Error(`Google refuse l'accès depuis la région de votre serveur. Hébergez le serveur dans un pays où Gemini est ouvert (Europe, États-Unis…).${g}`), { code: 'REGION' });
  else if (e.code === 'MODEL') out = Object.assign(new Error(`Aucun modèle Gemini n'est autorisé pour cette clé${e.tried ? ' (essayés : ' + e.tried.join(', ') + ')' : ''}. Créez une nouvelle clé sur aistudio.google.com/apikey.${g}`), { code: 'MODEL' });
  else if (e.code === 'NETWORK') out = e;
  else out = Object.assign(new Error(`Erreur de Google Gemini : ${e.message}`), { code: 'API' });
  remember(out);
  throw out;
}

function parseJson(text) {
  try { return JSON.parse(text); } catch (_) {}
  const m = text.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch (_) {} }
  return null;
}

// ── Garde-fous SQL ───────────────────────────────────────────────────────────
export function validateSql(raw) {
  let sql = String(raw || '').trim().replace(/;+\s*$/, '');
  if (!sql) return { error: 'Requête vide.' };
  if (sql.includes(';')) return { error: 'Une seule requête autorisée.' };
  if (!/^(select|with)\b/i.test(sql)) return { error: 'Seules les requêtes SELECT sont autorisées.' };
  if (FORBIDDEN.test(sql)) return { error: 'Mot-clé interdit dans la requête.' };
  if (/\b(users|audit_log|app_settings|sqlite_master|sqlite_schema)\b/i.test(sql)) return { error: 'Table non autorisée.' };
  // Toute table citée après FROM / JOIN doit être autorisée (les CTE déclarées sont tolérées)
  const ctes = new Set([...sql.matchAll(/(?:with|,)\s*([a-z_][a-z0-9_]*)\s+as\s*\(/gi)].map(m => m[1].toLowerCase()));
  for (const m of sql.matchAll(/\b(?:from|join)\s+([a-z_][a-z0-9_]*)/gi)) {
    const t = m[1].toLowerCase();
    if (!ALLOWED_TABLES.includes(t) && !ctes.has(t)) return { error: `Table non autorisée : ${t}` };
  }
  if (!/\blimit\s+\d+\s*$/i.test(sql)) sql = `SELECT * FROM (${sql}) LIMIT ${MAX_ROWS}`;
  return { sql };
}

// Limite simple : 30 questions / 10 min / utilisateur (préserve le quota gratuit)
const hits = new Map();
function rateLimited(user) {
  const now = Date.now();
  const arr = (hits.get(user) || []).filter(t => now - t < 10 * 60 * 1000);
  arr.push(now);
  hits.set(user, arr);
  return arr.length > 30;
}

const SQL_SYSTEM = `Tu es l'analyste de données de YM-TRANSIT. Tu reçois une question en français ou en anglais.
${SCHEMA}
Règles :
- Réponds UNIQUEMENT en JSON : {"lang":"fr"|"en","sql":"<une requête SQLite SELECT>"} ou, si la question ne nécessite pas de données (salutation, aide), {"lang":"..","sql":null,"answer":"<réponse courte>"}.
- Une seule requête SELECT (WITH autorisé). Jamais de modification.
- Noms de chauffeurs : comparer sans casse et partiellement : LOWER(d.name) LIKE LOWER('%eric%').
- Camions : la question peut citer le code (TR-01) ou l'immatriculation : chercher dans trucks.code OU trucks.license_plate.
- "Combien de voyages / conteneurs / camions" → COUNT ; donner aussi des colonnes utiles (nom, total recette...).
- "Quels camions a conduit X" → DISTINCT truck_id depuis trips de ce chauffeur sur la période.
- Toujours filtrer par date quand la question cite une période ; utiliser les dates exactes ci-dessous.
- Inclure des noms lisibles (JOIN drivers) plutôt que des id.
- Si on demande une liste, ORDER BY pertinent et LIMIT 50.`;

const ANSWER_SYSTEM = `Tu es l'assistant de gestion de flotte de YM-TRANSIT. Tu réponds à la question à partir des RÉSULTATS fournis (issus de la base de données réelle).
- Réponds dans la langue de la question (français ou anglais).
- Commence par la réponse directe (le chiffre, le nom), puis 1 à 3 phrases de détail utiles. Pas de titre.
- Montants : format "1 250 000 FCFA". Dates : format lisible (lundi 20 octobre).
- N'invente RIEN : si les résultats sont vides, dis-le simplement et suggère une reformulation (période, orthographe du nom).
- Ne mentionne pas SQL ni la base de données.`;

// ═══════════════════════════════════════════════════════════════════════════
assistantRouter.get('/status', (req, res) => {
  const key = apiKey();
  res.json({
    configured: !!key,
    model: model(),
    active_model: lastWorkingModel,
    key_hint: key ? `…${key.slice(-4)}` : null,
    can_configure: req.user.role === 'superadmin',
    last_error: req.user.role === 'superadmin' ? lastError : null
  });
});

/** Modèles disponibles pour la clé (liste déroulante des réglages) */
assistantRouter.get('/models', requireRole('superadmin'), async (req, res) => {
  const key = apiKey();
  if (!key) return res.status(412).json({ error: 'Aucune clé enregistrée.' });
  try { res.json({ models: await listModels(key, { fresh: true }), current: model() }); }
  catch (e) { try { finalError(e); } catch (f) { res.status(502).json({ error: f.message, code: f.code }); } }
});

/**
 * Diagnostic pas à pas : clé → accès à Google → modèles → réponse réelle.
 * Chaque étape dit ce qui va et, sinon, quoi faire.
 */
assistantRouter.post('/diagnose', requireRole('superadmin'), async (req, res) => {
  const steps = [];
  const key = apiKey();
  steps.push(key ? { ok: true, label: 'Clé enregistrée', detail: `se termine par …${key.slice(-4)}${/^AIza/.test(key) ? '' : ' (une clé Gemini commence en général par « AIza » : vérifiez le copier-coller)'}` }
                 : { ok: false, label: 'Clé enregistrée', detail: 'Aucune clé. Créez-en une sur aistudio.google.com/apikey et collez-la ci-dessous.' });
  if (!key) return res.json({ ok: false, steps });
  let models = [];
  try {
    models = await listModels(key, { fresh: true });
    steps.push({ ok: true, label: 'Accès à Google et clé acceptée', detail: 'Le serveur joint Google et la clé est valide.' });
    steps.push(models.length ? { ok: true, label: 'Modèles disponibles', detail: `${models.length} modèle(s) : ${models.slice(0, 4).join(', ')}${models.length > 4 ? '…' : ''}` }
                             : { ok: false, label: 'Modèles disponibles', detail: 'Google ne propose aucun modèle de texte pour cette clé. Créez une nouvelle clé.' });
  } catch (e) {
    let f; try { finalError(e); } catch (x) { f = x; }
    steps.push({ ok: false, label: f.code === 'NETWORK' ? 'Accès à Google depuis le serveur' : 'Clé acceptée par Google', detail: f.message });
    return res.json({ ok: false, steps });
  }
  try {
    const text = await gemini('Réponds uniquement par le mot OK.', 'Test de connexion');
    steps.push({ ok: true, label: "Réponse de l'IA", detail: `Modèle utilisé : ${lastWorkingModel} (réponse : « ${text.slice(0, 20)} »)` });
    lastError = null;
    res.json({ ok: true, steps, model: lastWorkingModel });
  } catch (e) {
    steps.push({ ok: false, label: "Réponse de l'IA", detail: e.message });
    res.json({ ok: false, steps });
  }
});

assistantRouter.post('/settings', requireRole('superadmin'), (req, res) => {
  const { api_key, model: m } = req.body || {};
  if (api_key !== undefined) { setSetting('gemini_api_key', String(api_key).replace(/\s+/g, ''), req.user.username); modelCache = { key: null, at: 0, list: [] }; lastWorkingModel = null; }
  if (m !== undefined && String(m).trim()) setSetting('gemini_model', String(m).trim(), req.user.username);
  logAudit({ username: req.user.username, role: req.user.role, action: 'UPDATE', entity: 'settings', detail: 'Réglages assistant IA modifiés', ip: req.ip });
  const key = apiKey();
  res.json({ configured: !!key, model: model(), key_hint: key ? `…${key.slice(-4)}` : null });
});

// Vérifier la clé : petite requête de test, renvoie le modèle qui fonctionne
assistantRouter.post('/test', requireRole('superadmin'), async (req, res) => {
  try {
    const text = await gemini('Réponds uniquement par le mot OK.', 'Test de connexion');
    lastError = null;
    res.json({ ok: true, model: lastWorkingModel || model(), reply: text.slice(0, 40) });
  } catch (err) {
    if (err.code === 'NO_KEY') return res.status(412).json({ ok: false, error: 'Aucune clé enregistrée.' });
    res.status(502).json({ ok: false, error: err.message, code: err.code });
  }
});

assistantRouter.post('/ask', async (req, res) => {
  const question = String(req.body?.question || '').trim().slice(0, 600);
  const history = Array.isArray(req.body?.history) ? req.body.history : [];
  if (!question) return res.status(400).json({ error: 'Posez une question.' });
  if (rateLimited(req.user.username)) return res.status(429).json({ error: 'Trop de questions en peu de temps — patientez quelques minutes.' });

  try {
    const ctx = `${dateContext()} Mise en service du suivi détention = ${getSetting('det_start_date') || '2026-12-01'} (pas de détention comptée avant).`;
    // Étape 1 : question → SQL
    const plan = parseJson(await gemini(`${SQL_SYSTEM}\n${ctx}`, question, { json: true, history }));
    if (!plan) return res.status(502).json({ error: "L'assistant n'a pas compris la question — reformulez." });
    if (!plan.sql) return res.json({ answer: plan.answer || "Je peux répondre aux questions sur les voyages, chauffeurs, camions, dépenses et échanges.", lang: plan.lang || 'fr' });

    // Étape 2 : exécution sécurisée (1 nouvel essai si erreur SQL)
    const ro = await getReadonlyDb();
    let sql = null, rows = null, lastErr = null;
    for (let attempt = 0; attempt < 2 && rows === null; attempt++) {
      const candidate = attempt === 0 ? plan.sql : (parseJson(await gemini(`${SQL_SYSTEM}\n${ctx}`,
        `Question : ${question}\nTa requête précédente a échoué :\n${sql || plan.sql}\nErreur : ${lastErr}\nCorrige-la. Réponds en JSON {"lang":..,"sql":..}.`, { json: true })) || {}).sql;
      const v = validateSql(candidate);
      if (v.error) { lastErr = v.error; sql = candidate; continue; }
      sql = v.sql;
      try { rows = ro.all(sql); } catch (e) { lastErr = e.message; }
    }
    if (rows === null) return res.status(422).json({ error: "Je n'ai pas réussi à trouver ces informations — reformulez la question.", detail: lastErr });

    // Étape 3 : rédaction de la réponse à partir des vrais résultats
    const sample = JSON.stringify(rows.slice(0, 60));
    const answer = await gemini(`${ANSWER_SYSTEM}\n${ctx}`,
      `Question : ${question}\nRésultats (${rows.length} ligne(s)${rows.length > 60 ? ', 60 premières montrées' : ''}) :\n${sample}`);

    logAudit({ username: req.user.username, role: req.user.role, action: 'ASSISTANT', entity: 'assistant', detail: question.slice(0, 200), ip: req.ip });
    res.json({
      answer,
      lang: plan.lang || 'fr',
      sql,
      columns: rows.length ? Object.keys(rows[0]) : [],
      rows: rows.slice(0, 100),
      row_count: rows.length
    });
  } catch (err) {
    if (err.code === 'NO_KEY') return res.status(412).json({ error: "L'assistant n'est pas encore activé : un administrateur doit coller la clé API Gemini (gratuite) dans les réglages.", code: 'NO_KEY' });
    if (['BAD_KEY', 'QUOTA', 'MODEL', 'NETWORK', 'API', 'REGION'].includes(err.code)) {
      const admin = req.user.role === 'superadmin';
      const msg = admin || err.code === 'QUOTA' ? err.message : `${err.message.replace(/\s*\[Google :[^\]]*\]/, '')} Prévenez l'administrateur.`;
      return res.status(502).json({ error: msg, code: err.code });
    }
    console.error('Erreur assistant:', err);
    res.status(500).json({ error: "Erreur de l'assistant." });
  }
});
