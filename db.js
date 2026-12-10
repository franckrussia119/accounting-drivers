/**
 * Module de gestion de la base de données SQLite pour l'application de transport routier.
 * Supporte automatiquement better-sqlite3 ou le moteur natif node:sqlite.
 */
import fs from 'fs';
import path from 'path';

// Résolution du chemin du fichier de base de données
const dbFilePath = process.env.DATABASE_PATH || path.join(process.cwd(), 'data', 'flotte.db');
const dbDir = path.dirname(dbFilePath);

// Création du répertoire de données s'il n'existe pas
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

let rawDb = null;
let engineType = '';

try {
  // Tentative avec better-sqlite3 en premier
  const BetterSqlite = (await import('better-sqlite3')).default;
  rawDb = new BetterSqlite(dbFilePath);
  engineType = 'better-sqlite3';
  console.log(`[Base de données] Connecté via better-sqlite3 : ${dbFilePath}`);
} catch (e) {
  // Fallback transparent vers node:sqlite natif (Node 22+)
  try {
    const { DatabaseSync } = await import('node:sqlite');
    rawDb = new DatabaseSync(dbFilePath);
    engineType = 'node:sqlite';
    console.log(`[Base de données] Connecté via node:sqlite natif : ${dbFilePath}`);
  } catch (err2) {
    console.error('[Base de données] Erreur critique: Impossible d\'initialiser SQLite', err2);
    throw err2;
  }
}

// Wrapper unifié pour garantir la compatibilité des requêtes préparées
export const db = {
  exec(sql) {
    return rawDb.exec(sql);
  },
  prepare(sql) {
    const stmt = rawDb.prepare(sql);
    return {
      all(...params) {
        return stmt.all(...params);
      },
      get(...params) {
        return stmt.get(...params);
      },
      run(...params) {
        const res = stmt.run(...params);
        return {
          changes: res?.changes ?? 0,
          lastInsertRowid: res?.lastInsertRowid !== undefined ? Number(res.lastInsertRowid) : 0
        };
      }
    };
  }
};

/**
 * Migration initiale et création des tables
 */
export function initDatabase() {
  db.exec(`
    PRAGMA foreign_keys = ON;

    -- Table des camions de la flotte (10 camions)
    CREATE TABLE IF NOT EXISTS trucks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,            -- ex: 'TR-01'
      brand_model TEXT NOT NULL,           -- ex: 'Mercedes Actros 1845'
      license_plate TEXT NOT NULL,         -- ex: 'LT-842-AB'
      year INTEGER,
      current_km INTEGER DEFAULT 0,
      status TEXT DEFAULT 'actif',         -- 'actif', 'en_maintenance', 'inactif'
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- Table des chauffeurs
    CREATE TABLE IF NOT EXISTS drivers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      assigned_truck TEXT,                 -- Code camion assigné, ex: 'TR-01'
      is_contractor INTEGER DEFAULT 0,     -- 0 = Salarié, 1 = Sous-traitant
      is_active INTEGER DEFAULT 1,         -- 0 = Inactif, 1 = Actif
      phone TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- Table des voyages / trajets (Trips)
    CREATE TABLE IF NOT EXISTS trips (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      driver_id INTEGER NOT NULL,
      truck_id TEXT NOT NULL,
      trip_date TEXT NOT NULL,             -- YYYY-MM-DD
      route TEXT NOT NULL,                 -- ex: 'Douala - Yaoundé'
      amount_fcfa INTEGER NOT NULL,        -- Montant reçu pour ce voyage en FCFA
      cargo TEXT,                          -- Marchandise transportée (ex: 'Conteneurs 40ft')
      bl_number TEXT,                      -- Numéro de BL / connaissement
      container_number TEXT,               -- Numéro de conteneur
      notes TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(driver_id) REFERENCES drivers(id) ON DELETE CASCADE
    );

    -- Table des dépenses de carburant (Fuel)
    CREATE TABLE IF NOT EXISTS fuel_expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      driver_id INTEGER NOT NULL,
      truck_id TEXT NOT NULL,
      expense_date TEXT NOT NULL,          -- YYYY-MM-DD
      liters REAL NOT NULL,
      amount_fcfa INTEGER NOT NULL,        -- Montant payé en FCFA
      station TEXT NOT NULL,               -- Station service / Lieu
      km_at_fill INTEGER,                  -- Kilométrage lors du plein
      notes TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(driver_id) REFERENCES drivers(id) ON DELETE CASCADE
    );

    -- Table des interventions d'entretien et réparations (Maintenance)
    CREATE TABLE IF NOT EXISTS maintenance_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      truck_id TEXT NOT NULL,
      driver_id INTEGER,                   -- Chauffeur au moment de l'intervention
      record_date TEXT NOT NULL,           -- YYYY-MM-DD
      service_type TEXT NOT NULL,          -- 'vidange', 'pneus', 'freins', 'révision', 'panne', 'moteur', 'électricité', 'autre'
      description TEXT NOT NULL,           -- Ce qui a été réalisé
      amount_fcfa INTEGER NOT NULL,        -- Coût total en FCFA
      garage TEXT NOT NULL,                -- Nom du garage ou prestataire
      km INTEGER,                          -- Kilométrage
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(driver_id) REFERENCES drivers(id) ON DELETE SET NULL
    );

    -- Table des autres dépenses liées à un chauffeur/camion (péage, amende,
    -- assurance, parking, etc.) — tout ce qui n'est ni carburant ni entretien
    CREATE TABLE IF NOT EXISTS other_expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      driver_id INTEGER,
      truck_id TEXT,
      expense_date TEXT NOT NULL,          -- YYYY-MM-DD
      category TEXT NOT NULL,              -- 'péage', 'amende', 'assurance', 'parking', 'autre', ...
      description TEXT NOT NULL,
      amount_fcfa INTEGER NOT NULL,
      notes TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(driver_id) REFERENCES drivers(id) ON DELETE SET NULL
    );
  `);

  // Table des documents administratifs (camions + chauffeurs)
  db.exec(`
    CREATE TABLE IF NOT EXISTS fleet_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type TEXT NOT NULL CHECK(entity_type IN ('truck','driver')),
      entity_id TEXT NOT NULL,
      doc_type TEXT NOT NULL,
      doc_name TEXT NOT NULL,
      file_url TEXT,
      issue_date TEXT,
      expiry_date TEXT,
      notes TEXT,
      created_by TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);

  migrateAddColumnIfMissing('trips', 'bl_number', 'TEXT');
  migrateAddColumnIfMissing('trips', 'container_number', 'TEXT');
  migrateAddColumnIfMissing('trips', 'client_name', 'TEXT');
  migrateAddColumnIfMissing('trips', 'recette', 'INTEGER DEFAULT 0');
  migrateAddColumnIfMissing('trips', 'marge_nette', 'INTEGER DEFAULT 0');
  migrateAddColumnIfMissing('trips', 'dep_carburant', 'INTEGER DEFAULT 0');
  migrateAddColumnIfMissing('trips', 'pesee', 'INTEGER DEFAULT 0');
  migrateAddColumnIfMissing('trips', 'peage', 'INTEGER DEFAULT 0');
  migrateAddColumnIfMissing('trips', 'montant_remis', 'INTEGER DEFAULT 0');
  migrateAddColumnIfMissing('maintenance_records', 'document_url', 'TEXT');
  migrateAddColumnIfMissing('maintenance_records', 'line_items', 'TEXT');
  migrateAddColumnIfMissing('fleet_documents', 'amount_fcfa', 'INTEGER DEFAULT 0');
  migrateAddColumnIfMissing('fleet_documents', 'renewal_cost', 'INTEGER DEFAULT 0');
  migrateAddColumnIfMissing('fleet_documents', 'driver_id', 'INTEGER');

  // ── Tables multi-utilisateurs ──────────────────────────────────────────────
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,          -- mot de passe en clair (pas de bcrypt requis ici)
      role TEXT NOT NULL DEFAULT 'viewer', -- 'superadmin' | 'editor' | 'viewer'
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL,
      role TEXT NOT NULL,
      action TEXT NOT NULL,            -- 'CREATE' | 'UPDATE' | 'DELETE' | 'PDF_EXPORT' | 'LOGIN' | 'LOGOUT'
      entity TEXT,                     -- 'trip' | 'fuel' | 'maintenance' | 'expense' | 'driver' | 'truck' | 'user'
      entity_id TEXT,
      detail TEXT,
      ip TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Table des avances et remboursements chauffeurs
  db.exec(`
    CREATE TABLE IF NOT EXISTS driver_advances (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      driver_id INTEGER NOT NULL,
      advance_date TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('avance','remboursement')),
      amount_fcfa INTEGER NOT NULL,
      motif TEXT NOT NULL,
      notes TEXT,
      created_by TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(driver_id) REFERENCES drivers(id) ON DELETE CASCADE
    );
  `);

  // ── Tables sous-traitants (transporteurs externes) ────────────────────────
  db.exec(`
    CREATE TABLE IF NOT EXISTS subcontractors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,                  -- ex: 'Transport Bello SARL'
      contact TEXT,                        -- Nom du contact principal
      phone TEXT,
      email TEXT,
      notes TEXT,
      is_active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS subcontractor_trips (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      subcontractor_id INTEGER NOT NULL,
      trip_date TEXT NOT NULL,             -- YYYY-MM-DD
      destination TEXT NOT NULL,           -- ex: 'Douala - Yaoundé'
      goods TEXT,                          -- Marchandise
      bl_number TEXT,
      container_number TEXT,
      client_revenue INTEGER NOT NULL DEFAULT 0,    -- Ce que le client paie à YM-TRANSIT
      subcontractor_cost INTEGER NOT NULL DEFAULT 0, -- Ce que YM-TRANSIT paie au sous-traitant
      margin INTEGER GENERATED ALWAYS AS (client_revenue - subcontractor_cost) VIRTUAL,
      notes TEXT,
      created_by TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(subcontractor_id) REFERENCES subcontractors(id) ON DELETE CASCADE
    );
  `);

  // ── v4.31 : Affectations camion ↔ chauffeur (échanges) ────────────────────
  // Le chauffeur HABITUEL reste drivers.assigned_truck. Une ligne ici = un
  // échange temporaire : "du X au Y, le camion C est conduit par le chauffeur D".
  db.exec(`
    CREATE TABLE IF NOT EXISTS truck_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      truck_code TEXT NOT NULL,
      driver_id INTEGER NOT NULL,
      start_date TEXT NOT NULL,            -- YYYY-MM-DD inclus
      end_date TEXT,                       -- YYYY-MM-DD inclus, NULL = en cours
      reason TEXT NOT NULL DEFAULT 'autre',-- maladie | panne | conge | remplacement | autre
      notes TEXT,
      created_by TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(driver_id) REFERENCES drivers(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_assign_truck ON truck_assignments(truck_code, start_date);
    CREATE INDEX IF NOT EXISTS idx_assign_driver ON truck_assignments(driver_id, start_date);

    -- ── v4.31 : Fiches de sortie port (saisies par l'agent au port) ─────────
    CREATE TABLE IF NOT EXISTS port_sheets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sheet_no TEXT UNIQUE NOT NULL,       -- YMT-PORT-20261026-01
      sheet_date TEXT NOT NULL,            -- YYYY-MM-DD
      port TEXT,
      agent_name TEXT,
      agent_phone TEXT,
      status TEXT NOT NULL DEFAULT 'brouillon', -- brouillon | soumis | valide
      notes TEXT,
      created_by TEXT,
      submitted_at TEXT,
      validated_by TEXT,
      validated_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS port_exit_rows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sheet_id INTEGER NOT NULL,
      exit_time TEXT,                      -- HH:MM
      truck_code TEXT,                     -- code ou immatriculation saisie
      is_external INTEGER NOT NULL DEFAULT 0,
      subcontractor_id INTEGER,
      external_company TEXT,
      driver_id INTEGER,
      driver_name TEXT,                    -- texte libre (externe / inconnu)
      usual_driver_name TEXT,              -- chauffeur habituel noté par l'agent
      bl_number TEXT,
      container_number TEXT,
      container_size TEXT,                 -- '20' | '40' | '45'
      client_name TEXT,
      destination TEXT,
      carburant INTEGER DEFAULT 0,
      avance INTEGER DEFAULT 0,
      observations TEXT,
      status TEXT NOT NULL DEFAULT 'en_attente', -- en_attente | importe | rejete
      trip_id INTEGER,
      sub_trip_id INTEGER,
      reject_reason TEXT,
      created_by TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(sheet_id) REFERENCES port_sheets(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_port_rows_sheet ON port_exit_rows(sheet_id);

    -- ── v4.31 : Paramètres applicatifs (clé API Gemini, etc.) ──────────────
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_by TEXT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);

  migrateAddColumnIfMissing('trips', 'usual_driver_id', 'INTEGER');
  migrateAddColumnIfMissing('trips', 'is_exchange', 'INTEGER DEFAULT 0');
  migrateAddColumnIfMissing('trips', 'port_row_id', 'INTEGER');
  migrateAddColumnIfMissing('subcontractor_trips', 'port_row_id', 'INTEGER');
  migrateAddColumnIfMissing('port_exit_rows', 'advance_id', 'INTEGER');
  migrateAddColumnIfMissing('port_exit_rows', 'client_uid', 'TEXT');

  // ── v4.32 : profil utilisateur (repris automatiquement par l'appli agent) ──
  migrateAddColumnIfMissing('users', 'full_name', 'TEXT');
  migrateAddColumnIfMissing('users', 'phone', 'TEXT');
  migrateAddColumnIfMissing('users', 'default_port', 'TEXT');
  migrateAddColumnIfMissing('port_sheets', 'return_reason', 'TEXT');
  // v4.32 : l'agent note les frais de route remis au chauffeur (le carburant est saisi au bureau)
  migrateAddColumnIfMissing('port_exit_rows', 'frais_route', 'INTEGER DEFAULT 0');

  // ── v4.32 : abonnements aux notifications (Web Push) ──
  db.exec(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL,
      role TEXT,
      endpoint TEXT UNIQUE NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      user_agent TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      last_ok_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(username);
  `);
  // ── v4.33 : Suivi conteneurs & détention ──────────────────────────────────
  // Le compteur démarre dès que l'agent enregistre la sortie sur sa fiche
  // (date de sortie = date de la fiche), sans attendre l'import par le bureau.
  db.exec(`
    CREATE TABLE IF NOT EXISTS shipping_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      prefixes TEXT,                         -- préfixes propriétaire ISO (ex: 'MSCU,MEDU') pour la détection auto
      free_days_20 INTEGER,                  -- jours de franchise (NULL = valeur par défaut)
      free_days_40 INTEGER,
      rate_20 INTEGER DEFAULT 0,             -- tarif détention FCFA / jour
      rate_40 INTEGER DEFAULT 0,
      depots TEXT,                           -- dépôts de retour, séparés par des virgules
      is_active INTEGER DEFAULT 1,
      notes TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS containers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      port_row_id INTEGER UNIQUE,            -- ligne de la fiche agent qui a lancé le compteur
      sheet_id INTEGER,
      container_number TEXT NOT NULL,
      container_size TEXT,                   -- '20' | '40' | '45'
      bl_number TEXT,
      shipping_line_id INTEGER,
      client_name TEXT,
      destination TEXT,
      truck_code TEXT,
      is_external INTEGER DEFAULT 0,
      driver_id INTEGER,
      driver_name TEXT,
      trip_id INTEGER,
      exit_date TEXT NOT NULL,               -- jour de sortie du port = jour 1
      exit_time TEXT,
      free_days INTEGER NOT NULL,
      free_days_source TEXT DEFAULT 'defaut',-- ligne | defaut | manuel
      status TEXT NOT NULL DEFAULT 'en_route', -- en_route | chez_client | decharge | vide_retour | restitue | annule
      delivered_at TEXT,
      unloaded_at TEXT,
      empty_at TEXT,
      returned_at TEXT,
      return_depot TEXT,
      eir_number TEXT,
      eir_photo TEXT,
      returned_by TEXT,
      admin_close_reason TEXT,               -- clôture sans EIR (superadmin, anciennes sorties)
      invoice_amount INTEGER,                -- détention réellement facturée par la compagnie
      invoice_ref TEXT,
      invoice_date TEXT,
      responsibility TEXT,                   -- client | chauffeur | societe | compagnie
      recharge_status TEXT,                  -- a_refacturer | refacture | paye
      driver_advance_id INTEGER,             -- retenue au chauffeur (driver_advances)
      notes TEXT,
      created_by TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_ctn_status ON containers(status, exit_date);
    CREATE INDEX IF NOT EXISTS idx_ctn_number ON containers(container_number);

    CREATE TABLE IF NOT EXISTS container_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      container_id INTEGER NOT NULL,
      event TEXT NOT NULL,
      event_date TEXT,
      detail TEXT,
      username TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(container_id) REFERENCES containers(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_ctn_events ON container_events(container_id);

    CREATE TABLE IF NOT EXISTS container_alerts (
      container_id INTEGER NOT NULL,
      kind TEXT NOT NULL,
      day TEXT NOT NULL,
      PRIMARY KEY (container_id, kind, day)
    );
  `);
  migrateAddColumnIfMissing('port_exit_rows', 'shipping_line_id', 'INTEGER');
  // v4.34 : reconnaissance de la compagnie par le début du BL (ex : MEDU… = MSC)
  migrateAddColumnIfMissing('shipping_lines', 'bl_prefixes', 'TEXT');
  seedShippingLines();

  // ── v4.35 : suivi des chauffeurs par lien (aller + retour du vide) ───────────
  db.exec(`
    CREATE TABLE IF NOT EXISTS delivery_zones (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      keywords TEXT,                 -- mots reconnus dans la ville du client / la destination
      unload_hours INTEGER NOT NULL, -- sortie du port → conteneur déchargé chez le client
      return_hours INTEGER NOT NULL, -- déchargé → vide restitué
      sort INTEGER DEFAULT 0,
      is_default INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS container_links (
      token TEXT PRIMARY KEY,
      container_id INTEGER NOT NULL,
      leg TEXT NOT NULL,             -- aller | retour
      driver_id INTEGER,
      driver_name TEXT,
      phone TEXT,
      created_by TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      revoked_at TEXT,
      last_seen_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_links_ctn ON container_links(container_id);
    CREATE TABLE IF NOT EXISTS container_docs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      container_id INTEGER NOT NULL,
      doc_type TEXT NOT NULL,        -- eir_plein | eir_vide | bon_livraison
      file TEXT NOT NULL,
      uploaded_by TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_docs_ctn ON container_docs(container_id);
    CREATE TABLE IF NOT EXISTS followup_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      container_id INTEGER NOT NULL,
      kind TEXT NOT NULL,            -- depart | cp_dechargement | cp_retour | event | retard
      ref TEXT,                      -- clé d'unicité (ex: étape)
      title TEXT,
      detail TEXT,
      driver_msg INTEGER DEFAULT 0,  -- 1 = un message au chauffeur est attendu
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      pushed_at TEXT,
      sent_driver_at TEXT,
      sent_group_at TEXT,
      done_at TEXT,
      done_by TEXT,
      UNIQUE(container_id, kind, ref)
    );
    CREATE INDEX IF NOT EXISTS idx_fu_open ON followup_items(done_at, created_at);
    CREATE TABLE IF NOT EXISTS container_delays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      container_id INTEGER NOT NULL,
      stage TEXT NOT NULL,           -- en_route | dechargement | restitution
      driver_id INTEGER,
      driver_name TEXT,
      due_ts TEXT,
      detected_at TEXT DEFAULT CURRENT_TIMESTAMP,
      done_ts TEXT,
      reason_code TEXT,
      note TEXT,
      recorded_by TEXT,
      recorded_at TEXT,
      UNIQUE(container_id, stage)
    );
  `);
  migrateAddColumnIfMissing('port_exit_rows', 'goods', 'TEXT');
  migrateAddColumnIfMissing('port_exit_rows', 'client_town', 'TEXT');
  for (const [c, t] of [['goods', 'TEXT'], ['client_town', 'TEXT'], ['zone_id', 'INTEGER'], ['followup', 'INTEGER DEFAULT 0'],
    ['exit_ts', 'TEXT'], ['departed_at', 'TEXT'], ['departed_ts', 'TEXT'], ['delivered_ts', 'TEXT'], ['unloaded_ts', 'TEXT'], ['empty_ts', 'TEXT'], ['returned_ts', 'TEXT'],
    ['return_driver_id', 'INTEGER'], ['return_driver_name', 'TEXT'], ['return_truck_code', 'TEXT'], ['return_advance_id', 'INTEGER'], ['return_assigned_at', 'TEXT'],
    ['last_step_ts', 'TEXT'], ['last_step_by', 'TEXT'], ['last_step_prev', 'TEXT'], ['fu_base_ts', 'TEXT']]) migrateAddColumnIfMissing('containers', c, t);
  seedZones();
  if (!getSetting('det_bl_seed')) { // une seule fois : MEDU… = BL MSC
    try { db.prepare(`UPDATE shipping_lines SET bl_prefixes = 'MEDU' WHERE name = 'MSC' AND bl_prefixes IS NULL`).run(); db.prepare(`INSERT OR REPLACE INTO app_settings (key, value, updated_by) VALUES ('det_bl_seed', '1', 'system')`).run(); } catch (_) {}
  }

  // Rétro-remplissage : voyages existants sans chauffeur habituel connu →
  // on prend l'affectation actuelle du camion (meilleure information dispo).
  try {
    db.exec(`
      UPDATE trips
      SET usual_driver_id = (SELECT d.id FROM drivers d WHERE d.assigned_truck = trips.truck_id ORDER BY d.is_active DESC, d.id LIMIT 1)
      WHERE usual_driver_id IS NULL;
      UPDATE trips
      SET is_exchange = CASE WHEN usual_driver_id IS NOT NULL AND usual_driver_id <> driver_id THEN 1 ELSE 0 END
      WHERE is_exchange IS NULL OR is_exchange = 0;
    `);
  } catch (e) {
    console.error('[Base de données] Rétro-remplissage échanges:', e.message);
  }

  // Créer le super admin depuis les variables d'env si la table users est vide
  seedSuperAdmin();
}

/** Lecture / écriture des paramètres applicatifs */
export function getSetting(key, fallback = null) {
  try {
    const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
    return row && row.value !== null && row.value !== '' ? row.value : fallback;
  } catch (e) {
    return fallback;
  }
}

export function setSetting(key, value, username) {
  db.prepare(`
    INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP
  `).run(key, value, username || null);
}

/**
 * Connexion SQLite en LECTURE SEULE — utilisée par l'assistant IA.
 * Même si une requête générée était malveillante, le moteur refuse toute écriture.
 */
let _roDb = null;
export async function getReadonlyDb() {
  if (_roDb) return _roDb;
  try {
    const BetterSqlite = (await import('better-sqlite3')).default;
    const conn = new BetterSqlite(dbFilePath, { readonly: true, fileMustExist: true });
    _roDb = {
      all(sql) {
        const stmt = conn.prepare(sql);
        if (!stmt.reader) throw new Error('Seules les requêtes de lecture sont autorisées.');
        return stmt.all();
      }
    };
  } catch (e) {
    const { DatabaseSync } = await import('node:sqlite');
    const conn = new DatabaseSync(dbFilePath, { readOnly: true });
    _roDb = { all(sql) { return conn.prepare(sql).all(); } };
  }
  return _roDb;
}

/**
 * Insère le Super Admin au premier démarrage si aucun utilisateur n'existe.
 */
function seedSuperAdmin() {
  const count = db.prepare('SELECT COUNT(*) as c FROM users').get();
  if (count.c === 0) {
    const username = process.env.AUTH_USERNAME || 'admin';
    const password = process.env.AUTH_PASSWORD || 'changeme123';
    db.prepare(`INSERT INTO users (username, password, role, created_by) VALUES (?, ?, 'superadmin', 'system')`).run(username, password);
    console.log(`[Base de données] Super Admin créé : "${username}"`);
  }
}

/**
 * v4.33 — Compagnies maritimes de départ. Franchise et tarifs laissés vides :
 * le bureau les renseigne (Paramètres détention). Les préfixes servent à
 * reconnaître la compagnie à partir du numéro de conteneur.
 */
function seedShippingLines() {
  const c = db.prepare('SELECT COUNT(*) AS c FROM shipping_lines').get().c;
  if (c > 0) return;
  const lines = [
    ['MSC', 'MSCU,MEDU'],
    ['Maersk', 'MAEU,MRKU,MSKU,MRSU,PONU'],
    ['CMA CGM', 'CMAU,CGMU,ECMU,APHU'],
    ['Hapag-Lloyd', 'HLXU,HLBU'],
    ['ONE', 'ONEU'],
    ['COSCO', 'CSNU,CBHU,CCLU'],
    ['Grimaldi', ''],
    ['Autre compagnie', '']
  ];
  const st = db.prepare('INSERT INTO shipping_lines (name, prefixes) VALUES (?, ?)');
  for (const [n, p] of lines) st.run(n, p || null);
}

/**
 * v4.35 — Zones de livraison et délais par défaut (heures).
 * unload = sortie du port → déchargé chez le client ; ret = déchargé → vide restitué.
 * Délais pour un camion porte-conteneur (route, contrôles, attente client), modifiables.
 */
function seedZones() {
  if (db.prepare('SELECT COUNT(*) AS c FROM delivery_zones').get().c) return;
  const z = [
    ['Douala (ville)', 'douala,akwa,bonaberi,bonabéri,bassa,ndokoti,km5,km 5,mboppi,ndogsimbi,logbaba,japoma,yassa,bonamoussadi,makepe,deido,bepanda,ndogpassi,bonapriso,koumassi,magzi,bwang,pk,village,nyalla,boko,kotto,cite des palmiers,ndogbong', 8, 12],
    ['Littoral proche (Tiko, Limbé, Buéa, Mbanga)', 'tiko,limbe,limbé,buea,buéa,mutengene,idenau,mbanga,souza,dibombari,penja,njombe', 12, 15],
    ['Edéa', 'edea,edéa,dizangue,dizangué,pouma,sakbayeme', 12, 15],
    ['Nkongsamba / Loum / Melong', 'nkongsamba,loum,melong,manjo,kekem', 16, 18],
    ['Kribi', 'kribi,lolabe,lolabé,grand batanga,bipindi', 18, 20],
    ['Yaoundé et environs', 'yaounde,yaoundé,mbalmayo,obala,soa,nkolbisson,mfou,nsimalen,olembe', 20, 20],
    ['Ouest (Bafoussam, Dschang…)', 'bafoussam,dschang,bafang,mbouda,foumban,bangangte,bangangté,baham,bandjoun', 24, 24],
    ['Nord-Ouest / Sud-Ouest loin (Bamenda, Kumba…)', 'bamenda,kumbo,kumba,mamfe,wum,ndop', 30, 30],
    ['Sud / Est (Ebolowa, Bertoua…)', 'ebolowa,sangmelima,sangmélima,bertoua,abong-mbang,batouri,ambam', 30, 30],
    ['Grand Nord et corridors (Ngaoundéré, Garoua, Tchad, RCA)', 'ngaoundere,ngaoundéré,garoua,maroua,kousseri,ndjamena,n\'djamena,tchad,bangui,centrafrique,rca', 96, 96],
    ['Autre destination', '', 15, 18, 1]
  ];
  const st = db.prepare('INSERT INTO delivery_zones (name, keywords, unload_hours, return_hours, sort, is_default) VALUES (?, ?, ?, ?, ?, ?)');
  z.forEach((r, i) => st.run(r[0], r[1], r[2], r[3], i, r[4] || 0));
}

/**
 * Ajoute une colonne à une table existante si elle n'existe pas déjà —
 * nécessaire car CREATE TABLE IF NOT EXISTS n'ajoute pas de nouvelles
 * colonnes à une table deja presente sur une base de donnees existante
 * (deploiements anterieurs a l'ajout du champ).
 */
function migrateAddColumnIfMissing(table, column, type) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  const exists = columns.some((c) => c.name === column);
  if (!exists) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    console.log(`[Base de données] Migration: colonne "${column}" ajoutée à "${table}".`);
  }
}
