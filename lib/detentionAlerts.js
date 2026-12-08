/**
 * v4.33 — Alertes détention (notifications push)
 *
 *  • J-N (N = « alerte X jours avant », 2 par défaut) : bureau + agent qui a saisi la sortie
 *  • Dernier jour gratuit : « à restituer aujourd'hui » (urgent)
 *  • Dépassé : un rappel par jour, avec le nombre de jours et le coût estimé
 *  • Chaque matin (7 h Douala) : résumé au bureau
 *
 * Chaque alerte n'est envoyée qu'une fois (table container_alerts).
 * Pas d'envoi la nuit : entre 7 h et 20 h seulement.
 */
import { db } from '../db.js';
import { notifyRoles, notifyUser } from './push.js';
import { BASE_SELECT, enrich, settings, today } from './containers.js';

const STAFF = ['superadmin', 'editor'];
const money = n => `${Math.round(n || 0).toLocaleString('fr-FR')} FCFA`;
const dFr = iso => iso ? iso.split('-').reverse().join('/') : '—';

function hourDouala() {
  const h = new Intl.DateTimeFormat('fr-FR', { timeZone: process.env.APP_TZ || 'Africa/Douala', hour: '2-digit', hour12: false }).format(new Date());
  return Number(h);
}

/** Marque l'alerte ; renvoie false si elle a déjà été envoyée */
function once(containerId, kind, day) {
  try {
    db.prepare('INSERT INTO container_alerts (container_id, kind, day) VALUES (?, ?, ?)').run(containerId, kind, day);
    return true;
  } catch (_) { return false; }
}

const who = c => [c.client_name, [c.truck_code, c.driver_name].filter(Boolean).join(' · ')].filter(Boolean).join(' — ');

export function runDetentionAlerts({ force = false } = {}) {
  const sent = [];
  try {
    const h = hourDouala();
    if (!force && (h < 7 || h >= 20)) return sent;
    const t = today();
    const s = settings();
    const open = enrich(db.prepare(`${BASE_SELECT} WHERE c.status NOT IN ('restitue','annule')`).all());

    for (const c of open) {
      let kind = null, day = t, payload = null;
      if (c.level === 'bientot' && c.days_left <= s.alert_days) {
        kind = `j${c.days_left}`; day = c.deadline; // une seule fois par palier
        payload = {
          title: `Plus que ${c.days_left} jour${c.days_left > 1 ? 's' : ''} : ${c.container_number}`,
          body: `${who(c)}. Franchise jusqu'au ${dFr(c.deadline)}. Organisez le retour du vide.`,
          urgency: 'normal'
        };
      } else if (c.level === 'aujourdhui') {
        kind = 'j0'; day = c.deadline;
        payload = {
          title: `À restituer AUJOURD'HUI : ${c.container_number}`,
          body: `${who(c)}. Dernier jour gratuit. Demain la détention commence${c.rate ? ' (' + money(c.rate) + '/jour)' : ''}.`,
          urgency: 'high'
        };
      } else if (c.level === 'depasse') {
        kind = 'over';
        payload = {
          title: `En détention depuis ${c.detention_days} j : ${c.container_number}`,
          body: `${who(c)}.${c.est_cost ? ' Coût estimé : ' + money(c.est_cost) + '.' : ' Tarif de la compagnie non renseigné.'} Restituez au plus vite avec l'EIR.`,
          urgency: 'high'
        };
      }
      if (!kind || !once(c.id, kind, day)) continue;
      const msg = { ...payload, url: `/?tab=detention&ctn=${c.id}`, tag: `ctn-${c.id}` };
      notifyRoles(STAFF, msg);
      if (c.agent_username) notifyUser(c.agent_username, { ...msg, url: `/port?ctn=${c.id}` });
      sent.push({ id: c.id, kind });
    }

    // Résumé du matin au bureau
    if ((force || h >= s.digest_hour) && once(0, 'digest', t)) {
      const soon = open.filter(c => c.level === 'bientot' || c.level === 'aujourdhui');
      const over = open.filter(c => c.level === 'depasse');
      if (soon.length || over.length) {
        const cost = over.reduce((a, c) => a + c.est_cost, 0);
        notifyRoles(STAFF, {
          title: `Détention : ${over.length} en retard, ${soon.length} à rendre sous ${s.alert_days} j`,
          body: [over.length ? `${over.length} conteneur(s) en détention${cost ? ' ≈ ' + money(cost) : ''}` : null,
                 soon.length ? `À rendre : ${soon.slice(0, 4).map(c => c.container_number).join(', ')}${soon.length > 4 ? '…' : ''}` : null].filter(Boolean).join(' · '),
          url: '/?tab=detention', tag: 'det-digest'
        });
        sent.push({ id: 0, kind: 'digest' });
      }
    }
  } catch (e) {
    console.error('[Détention] Alertes:', e.message);
  }
  return sent;
}

export function startDetentionAlerts() {
  setInterval(() => runDetentionAlerts(), 10 * 60 * 1000);
  setTimeout(() => runDetentionAlerts(), 20000);
}
