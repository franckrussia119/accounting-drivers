/* ═══════════════════════════════════════════════════════════════════════
   YM-TRANSIT v4.33 — Détention conteneurs (bureau)
   Le compteur de chaque conteneur démarre quand l'agent au port enregistre
   la sortie sur sa fiche. Ici le bureau suit les délais, enregistre les
   restitutions (EIR), les factures de détention, la refacturation client
   et les retenues chauffeur, et règle les franchises par compagnie.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = n => Math.round(Number(n) || 0).toLocaleString('fr-FR');
  const money = n => `${num(n)} FCFA`;
  const digits = v => parseInt(String(v ?? '').replace(/[^\d]/g, ''), 10) || 0;
  const toast = (m, t) => (typeof showToast === 'function' ? showToast(m, t) : alert(m));
  const ST = () => (typeof state !== 'undefined' ? state : {});
  const role = () => ST().userRole || 'viewer';
  const canWrite = () => ['superadmin', 'editor'].includes(role());
  const isSuper = () => role() === 'superadmin';
  const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const dFr = iso => { if (!iso) return '—'; const [y, m, d] = String(iso).slice(0, 10).split('-'); return `${d}/${m}/${y}`; };
  const dShort = iso => iso ? new Date(String(iso).slice(0, 10) + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) : '—';
  const plural = (n, w) => `${n} ${w}${Math.abs(n) > 1 ? 's' : ''}`;

  const RESP = { client: 'Client', chauffeur: 'Chauffeur', societe: 'YM-TRANSIT', compagnie: 'Compagnie maritime (erreur)' };
  const RECH = { a_refacturer: 'À refacturer', refacture: 'Refacturé', paye: 'Payé par le client' };
  const STEP = { en_livraison: 'En route pour livraison', chez_client: 'Chez le client', decharge: 'Déchargé', vide_retour: 'Vide en retour' };
  const DOCL = { eir_plein: 'EIR plein (sortie)', eir_vide: 'EIR vide (retour)', bon_livraison: 'Bon de livraison' };
  const STAGEL = { en_route: 'Départ vers le client', dechargement: 'Livraison et déchargement', restitution: 'Restitution du vide' };
  const REASONL = { client_pas_pret: 'Client pas prêt', attente_dechargement: 'Attente du déchargement', panne: 'Panne', route: 'Route / embouteillages', attente_depot: 'Attente au dépôt', documents: 'Documents', carburant_frais: 'Carburant / frais', chauffeur: 'Chauffeur', bureau: 'Bureau', autre: 'Autre' };

  async function api(method, url, body) {
    const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || `Erreur ${r.status}`), { status: r.status });
    return j;
  }
  function modal(title, bodyHtml, footHtml, wide = false) {
    const m = document.createElement('div');
    m.className = 'v4-modal';
    m.innerHTML = `<div class="box${wide ? ' det-wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="hd"><h3>${esc(title)}</h3><button class="btn-icon" data-x aria-label="Fermer">&times;</button></div>
      <div class="bd">${bodyHtml}</div>${footHtml ? `<div class="ft">${footHtml}</div>` : ''}</div>`;
    const close = () => { m.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    m.addEventListener('click', e => { if (e.target === m || e.target.closest('[data-x]')) close(); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(m);
    m.close = close;
    return m;
  }

  // ── Libellés du compteur
  function countLabel(c) {
    return {
      ok: `J-${c.days_left}`, bientot: `J-${c.days_left}`, aujourdhui: 'Dernier jour',
      depasse: `+${plural(c.detention_days, 'jour')}`, rendu_ok: 'Rendu à temps', rendu_retard: `Rendu +${c.detention_days} j`, annule: 'Annulé'
    }[c.level] || '—';
  }
  function bigLabel(c) {
    return {
      ok: [c.days_left, `${c.days_left > 1 ? 'JOURS' : 'JOUR'} DE FRANCHISE`],
      bientot: [c.days_left, `${c.days_left > 1 ? 'JOURS' : 'JOUR'} RESTANT${c.days_left > 1 ? 'S' : ''}`],
      aujourdhui: ['J-0', 'RENDRE AUJOURD\'HUI'],
      depasse: ['+' + c.detention_days, 'JOURS DE DÉTENTION'],
      rendu_ok: ['__check__', 'RENDU À TEMPS'],
      rendu_retard: ['+' + c.detention_days, 'RENDU EN RETARD'],
      annule: ['—', 'SORTIE ANNULÉE']
    }[c.level] || ['?', ''];
  }

  // ═════════════════════════════════════════════════════════════════════
  // Badge du menu
  // ═════════════════════════════════════════════════════════════════════
  async function refreshBadge() {
    try {
      const s = await api('GET', '/api/containers/summary');
      const b = $('sidebar-det-badge');
      if (!b) return s;
      const red = s.overdue + s.today;
      b.textContent = red || s.soon;
      b.style.display = red || s.soon ? '' : 'none';
      b.style.background = red ? '' : 'var(--warning, #f59e0b)';
      b.title = `${s.overdue} en détention, ${s.today} à rendre aujourd'hui, ${s.soon} bientôt`;
      return s;
    } catch (_) { return null; }
  }

  // ═════════════════════════════════════════════════════════════════════
  // Vue principale
  // ═════════════════════════════════════════════════════════════════════
  const D = { sel: new Set(), tab: 'suivi', scope: 'urgent', level: null, q: '', line: '', client: '', rows: [], sum: null, meta: null, from: null, to: null };

  async function loadDetention() {
    const root = $('view-detention');
    if (!root) return;
    D.sel.clear();
    if (!D.meta) { try { D.meta = await api('GET', '/api/containers/meta'); } catch (_) { D.meta = { lines: [] }; } }
    root.innerHTML = `<div class="v4-head"><div><h2>Détention conteneurs</h2>
        <p>Le compteur démarre dès que l'agent au port enregistre la sortie. Le vide doit revenir au dépôt avant la fin de la franchise, avec l'EIR comme preuve.</p></div>
        <div class="v4-actions">
          <div class="v4-seg" id="det-tabs"><button data-t="suivi">Suivi</button><button data-t="rapport">Rapport</button></div>
          ${canWrite() ? '<a class="btn btn-secondary btn-sm" href="/suivi" target="_blank" rel="noopener" title="Appli du superadmin : liens chauffeurs, rapports WhatsApp, retards" style="display:inline-flex;align-items:center;gap:.45rem"><img src="/icons/suivi-32.png" alt="" width="18" height="18" style="border-radius:4px">Appli Suivi</a><button class="btn btn-secondary btn-sm" id="det-settings">Compagnies et franchises</button>' : ''}
        </div></div>
      <div class="data-card" id="det-body"></div>`;
    root.querySelectorAll('#det-tabs button').forEach(b => {
      b.classList.toggle('on', b.dataset.t === D.tab);
      b.onclick = () => { D.tab = b.dataset.t; root.querySelectorAll('#det-tabs button').forEach(x => x.classList.toggle('on', x === b)); renderTab(); };
    });
    if ($('det-settings')) $('det-settings').onclick = settingsModal;
    renderTab();
  }
  function renderTab() { return D.tab === 'rapport' ? renderReport() : renderSuivi(); }

  async function renderSuivi() {
    const body = $('det-body');
    body.innerHTML = `<div class="det-kpis" id="det-kpis"></div><div id="det-notes"></div>
      <div class="v4-toolbar">
        <div class="v4-seg" id="det-scope">
          <button data-s="urgent">Urgents</button><button data-s="open">Dehors</button><button data-s="returned">Rendus</button><button data-s="cancelled">Annulés</button><button data-s="all">Tous</button>
        </div>
        <input class="form-control" id="det-q" placeholder="Conteneur, BL, client, camion, EIR…" style="max-width:300px" value="${esc(D.q)}">
        <select class="form-control" id="det-line" style="max-width:180px"><option value="">Toutes compagnies</option>${(D.meta.lines || []).map(l => `<option value="${l.id}" ${String(D.line) === String(l.id) ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select>
        <button class="btn btn-secondary btn-sm" id="det-xls" style="margin-left:auto">Excel</button>
      </div>
      <div class="det-scroll" id="det-list"><div class="v4-empty">Chargement…</div></div>`;
    body.querySelectorAll('#det-scope button').forEach(b => {
      b.classList.toggle('on', b.dataset.s === D.scope);
      b.onclick = () => { D.scope = b.dataset.s; D.level = null; body.querySelectorAll('#det-scope button').forEach(x => x.classList.toggle('on', x === b)); fetchList(); };
    });
    let t;
    $('det-q').oninput = e => { clearTimeout(t); t = setTimeout(() => { D.q = e.target.value; fetchList(); }, 250); };
    $('det-line').onchange = e => { D.line = e.target.value; fetchList(); };
    $('det-xls').onclick = exportList;
    fetchSummary();
    fetchList();
  }

  async function fetchSummary() {
    const s = await refreshBadge();
    if (!s || !$('det-kpis')) return;
    D.sum = s;
    const rate = s.month_returned ? Math.round((s.month_on_time / s.month_returned) * 100) : null;
    const k = (lv, cls, val, lbl, sub) => `<button data-lv="${lv}" class="${cls} ${D.level === lv ? 'on' : ''}"><b>${val}</b><span>${lbl}</span>${sub ? `<small>${sub}</small>` : ''}</button>`;
    $('det-kpis').innerHTML =
      k('depasse', 'r', s.overdue, 'en détention', s.overdue ? (s.overdue_cost ? '≈ ' + money(s.overdue_cost) : plural(s.overdue_days, 'jour')) : 'aucun retard') +
      k('aujourdhui', 'r', s.today, 'à rendre aujourd\'hui', 'dernier jour gratuit') +
      k('bientot', 'a', s.soon, `à rendre sous ${s.settings.alert_days} j`, 'organiser le retour') +
      k('open', '', s.open, 'conteneurs dehors', `${s.ok} dans les temps`) +
      k('returned', 'g', s.month_returned, 'rendus ce mois', rate !== null ? `${rate} % à temps` : '—') +
      k('recharge', '', money(s.to_recharge.s).replace(' FCFA', ''), 'FCFA à refacturer', plural(s.to_recharge.c, 'conteneur'));
    $('det-kpis').querySelectorAll('button').forEach(b => b.onclick = () => {
      const lv = b.dataset.lv;
      if (lv === 'open') { D.scope = 'open'; D.level = null; }
      else if (lv === 'returned') { D.scope = 'returned'; D.level = null; }
      else if (lv === 'recharge') { D.scope = 'all'; D.level = D.level === 'recharge' ? null : 'recharge'; }
      else { D.scope = 'open'; D.level = D.level === lv ? null : lv; }
      document.querySelectorAll('#det-scope button').forEach(x => x.classList.toggle('on', x.dataset.s === D.scope));
      fetchSummary(); fetchList();
    });
    const notes = [];
    if (s.legacy) notes.push(`<div class="det-note" style="background:var(--bg-subtle);color:var(--text-main);border-color:var(--border-color)"><span><b>${plural(s.legacy, 'conteneur')} sorti${s.legacy > 1 ? 's' : ''} avant la mise en service du suivi (${dFr(s.settings.start_date)})</b> : leur détention n'est comptée qu'à partir de cette date. Ceux qui sont déjà rendus : sélectionnez-les, puis « Marquer comme rendus ».</span>${canWrite() ? '<button class="btn btn-secondary btn-sm" data-legacy>Sélectionner ces conteneurs</button>' : ''}</div>`);
    if (s.settings.default_free_days < 3) notes.push(`<div class="det-note"><span><b>Franchise par défaut très courte (${s.settings.default_free_days} j)</b> : elle s'applique à tous les conteneurs sans compagnie reconnue, ce qui les met vite en rouge. Vérifiez-la.</span>${canWrite() ? '<button class="btn btn-secondary btn-sm" data-set>Vérifier</button>' : ''}</div>`);
    if (s.missing_rates) notes.push(`<div class="det-note"><span><b>Tarif de détention manquant</b> pour ${plural(s.missing_rates, 'compagnie')} qui ${s.missing_rates > 1 ? 'ont' : 'a'} des conteneurs dehors : le coût estimé reste à 0.</span>${canWrite() ? '<button class="btn btn-secondary btn-sm" data-set>Renseigner</button>' : ''}</div>`);
    if (s.no_line) notes.push(`<div class="det-note"><span><b>${plural(s.no_line, 'conteneur')} sans compagnie maritime</b> : la franchise par défaut (${s.settings.default_free_days} j) s'applique. Ouvrez-les pour préciser la compagnie.</span></div>`);
    $('det-notes').innerHTML = notes.join('');
    $('det-notes').querySelectorAll('[data-set]').forEach(b => b.onclick = settingsModal);
    $('det-notes').querySelectorAll('[data-legacy]').forEach(b => b.onclick = async () => {
      D.scope = 'open'; D.level = 'legacy'; D.sel.clear();
      document.querySelectorAll('#det-scope button').forEach(x => x.classList.toggle('on', x.dataset.s === 'open'));
      await fetchList();
      D.rows.forEach(r => D.sel.add(r.id));
      paintSel();
    });
  }

  // ── Sélection et actions groupées (v4.34)
  function paintSel() {
    const list = $('det-list'); if (!list) return;
    list.querySelectorAll('input[data-sel]').forEach(cb => { cb.checked = D.sel.has(+cb.dataset.sel); cb.closest('tr').classList.toggle('det-picked', cb.checked); });
    const all = list.querySelector('#det-all');
    if (all) { const n = D.rows.filter(r => D.sel.has(r.id)).length; all.checked = n > 0 && n === D.rows.length; all.indeterminate = n > 0 && n < D.rows.length; }
    let bar = $('det-bulk');
    if (!D.sel.size) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = document.createElement('div'); bar.id = 'det-bulk'; bar.className = 'det-bulk';
      bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'Actions sur la sélection');
      ($('view-detention') || document.body).appendChild(bar);
    }
    bar.innerHTML = `<b>${plural(D.sel.size, 'conteneur')} sélectionné${D.sel.size > 1 ? 's' : ''}</b>
      <button class="btn btn-primary btn-sm" data-b="close">Marquer comme rendus…</button>
      <button class="btn btn-secondary btn-sm" data-b="line">Compagnie…</button>
      <button class="btn btn-secondary btn-sm" data-b="days">Franchise…</button>
      <button class="btn-icon" data-b="clear" aria-label="Annuler la sélection">&times;</button>`;
    bar.querySelector('[data-b="clear"]').onclick = () => { D.sel.clear(); paintSel(); };
    bar.querySelector('[data-b="close"]').onclick = bulkClose;
    bar.querySelector('[data-b="line"]').onclick = bulkLine;
    bar.querySelector('[data-b="days"]').onclick = bulkDays;
  }
  async function bulkPost(url, body, m) {
    try {
      const r = await api('POST', url, { ...body, ids: [...D.sel] });
      m.close();
      const sk = r.skipped || [];
      toast(`${plural(r.done, 'conteneur')} mis à jour${sk.length ? ` · ${sk.length} ignoré${sk.length > 1 ? 's' : ''} (${[...new Set(sk.map(x => x.reason))].join(', ')})` : ''}`, sk.length && !r.done ? 'danger' : 'success');
      D.sel.clear(); if (D.level === 'legacy') D.level = null; paintSel(); fetchSummary(); fetchList();
    } catch (e) { toast(e.message, 'danger'); }
  }
  function bulkClose() {
    const s = (D.sum && D.sum.settings) || {};
    const sel = D.rows.filter(r => D.sel.has(r.id));
    const legacy = sel.filter(r => r.exit_date < (s.start_date || '')).length;
    const m = modal(`Marquer ${plural(D.sel.size, 'conteneur')} comme rendus`, `
      <div class="det-form" style="grid-template-columns:1fr">
        <label class="chk"><input type="radio" name="bc-mode" value="avant_service" ${legacy ? 'checked' : 'disabled'}> Rendus avant la mise en service (${dFr(s.start_date)}), date exacte inconnue : aucune détention comptée</label>
        <label class="chk"><input type="radio" name="bc-mode" value="date" ${legacy ? '' : 'checked'}> Rendus à une date précise</label>
        <div id="bc-date-box" style="${legacy ? 'display:none' : ''}"><label for="bc-date">Date de retour</label><input class="form-control" type="date" id="bc-date" max="${todayISO()}" value="${todayISO()}"></div>
        <div><label for="bc-reason">Motif (obligatoire)</label><input class="form-control" id="bc-reason" value="${legacy ? 'Rendus avant la mise en service du suivi détention' : ''}"></div>
        <div><label for="bc-eir">N° EIR (facultatif)</label><input class="form-control" id="bc-eir"></div>
        <p style="font-size:.8rem;color:var(--text-muted);margin:0">Rattrapage sans photo d'EIR : chaque conteneur garde la trace de cette clôture (qui, quand, motif). Pour les nouveaux retours, utilisez la restitution avec la photo de l'EIR.</p>
      </div>`, '<button class="btn btn-secondary" data-x>Annuler</button><button class="btn btn-primary" data-ok>Marquer comme rendus</button>');
    m.querySelectorAll('[name="bc-mode"]').forEach(r => r.onchange = () => { m.querySelector('#bc-date-box').style.display = m.querySelector('[name="bc-mode"]:checked').value === 'date' ? '' : 'none'; });
    m.querySelector('[data-ok]').onclick = () => bulkPost('/api/containers/bulk/close', {
      mode: m.querySelector('[name="bc-mode"]:checked').value, return_date: m.querySelector('#bc-date').value,
      reason: m.querySelector('#bc-reason').value.trim(), eir_number: m.querySelector('#bc-eir').value.trim() || undefined
    }, m);
  }
  function bulkLine() {
    const lines = (D.meta && D.meta.lines || []).filter(l => l.is_active);
    const m = modal(`Compagnie pour ${plural(D.sel.size, 'conteneur')}`, `<label for="bl-line" style="font-size:.8rem;color:var(--text-muted)">Compagnie maritime</label>
      <select class="form-control" id="bl-line">${lines.map(l => `<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select>
      <p style="font-size:.8rem;color:var(--text-muted);margin:.6rem 0 0">La franchise de la compagnie s'applique, sauf aux conteneurs à franchise négociée.</p>`,
      '<button class="btn btn-secondary" data-x>Annuler</button><button class="btn btn-primary" data-ok>Appliquer</button>');
    m.querySelector('[data-ok]').onclick = () => bulkPost('/api/containers/bulk/line', { shipping_line_id: m.querySelector('#bl-line').value }, m);
  }
  function bulkDays() {
    const m = modal(`Franchise pour ${plural(D.sel.size, 'conteneur')}`, `<div class="det-form" style="grid-template-columns:1fr">
      <div><label for="bd-days">Jours de franchise (le jour de sortie compte comme jour 1)</label><input class="form-control" type="number" min="1" max="120" id="bd-days"></div>
      <div><label for="bd-reason">Motif (accord client, BL négocié…)</label><input class="form-control" id="bd-reason"></div></div>`,
      '<button class="btn btn-secondary" data-x>Annuler</button><button class="btn btn-primary" data-ok>Appliquer</button>');
    m.querySelector('[data-ok]').onclick = () => bulkPost('/api/containers/bulk/free-days', { free_days: m.querySelector('#bd-days').value, reason: m.querySelector('#bd-reason').value.trim() }, m);
  }

  async function fetchList() {
    const list = $('det-list');
    if (!list) return;
    try {
      const qs = new URLSearchParams({ scope: D.scope === 'urgent' ? 'urgent' : D.scope });
      if (D.q.trim()) qs.set('q', D.q.trim());
      if (D.line) qs.set('line', D.line);
      let rows = await api('GET', '/api/containers?' + qs);
      if (D.level === 'recharge') rows = rows.filter(r => r.recharge_status === 'a_refacturer');
      else if (D.level === 'legacy') rows = rows.filter(r => r.counted_from);
      else if (D.level) rows = rows.filter(r => r.level === D.level);
      D.rows = rows;
      if (!rows.length) {
        list.innerHTML = `<div class="v4-empty"><b>${D.scope === 'urgent' ? 'Rien d\'urgent' : 'Aucun conteneur'}</b>${D.scope === 'urgent' ? 'Tous les conteneurs dehors sont dans leur franchise.' : 'Changez le filtre ou la recherche.'}</div>`;
        return;
      }
      list.innerHTML = `<table class="det-table"><thead><tr>
          ${canWrite() ? '<th style="width:2rem"><input type="checkbox" id="det-all" aria-label="Tout sélectionner"></th>' : ''}<th>Compteur</th><th>Conteneur</th><th>Client</th><th>Camion · chauffeur</th><th>Sortie</th><th>Limite</th><th>Étape</th><th class="n">Détention</th>
        </tr></thead><tbody>${rows.map(c => `<tr data-id="${c.id}">
          ${canWrite() ? `<td class="det-cb"><input type="checkbox" data-sel="${c.id}" aria-label="Sélectionner ${esc(c.container_number)}"></td>` : ''}
          <td><span class="det-count ${c.level}">${esc(countLabel(c))}</span></td>
          <td><span class="mono">${esc(c.container_number)}</span>${c.container_size ? `<span class="det-tag">${esc(c.container_size)}'</span>` : ''}<span class="sub">${esc(c.line_name || 'Compagnie ?')}${c.bl_number ? ' · BL ' + esc(c.bl_number) : ''}</span></td>
          <td>${esc(c.client_name || '—')}<span class="sub">${esc(c.destination || '')}</span></td>
          <td>${esc(c.truck_code || '—')}${c.is_external ? '<span class="det-tag">externe</span>' : ''}<span class="sub">${esc(c.driver_name || '')}</span></td>
          <td>${esc(dFr(c.exit_date))}<span class="sub">${esc(c.exit_time || '')}${c.sheet_no ? ' · ' + esc(c.agent_name || '') : ''}</span></td>
          <td>${esc(dFr(c.deadline))}<span class="sub">${c.free_days} j${c.free_days_source === 'manuel' ? ' (négocié)' : c.free_days_source === 'defaut' ? ' (défaut)' : ''}${c.counted_from ? ` · compté depuis le ${esc(dShort(c.counted_from))}` : ''}</span></td>
          <td>${esc(c.status_label)}${c.status === 'restitue' ? `<span class="sub">${esc(dFr(c.returned_at))}${c.eir_number ? ' · EIR ' + esc(c.eir_number) : ''}${c.admin_close_reason ? ' · sans photo' : ''}</span>` : ''}</td>
          <td class="n">${c.invoice_amount ? `${num(c.invoice_amount)}<span class="sub">facturé${c.recharge_status ? ' · ' + esc(RECH[c.recharge_status]) : ''}</span>` : c.detention_days ? `${c.est_cost ? '≈ ' + num(c.est_cost) : '—'}<span class="sub">${plural(c.detention_days, 'jour')}</span>` : '<span class="sub">—</span>'}</td>
        </tr>`).join('')}</tbody></table>`;
      list.querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = e => { if (e.target.closest('.det-cb')) return; openContainer(+tr.dataset.id); });
      list.querySelectorAll('input[data-sel]').forEach(cb => cb.onchange = () => { const id = +cb.dataset.sel; cb.checked ? D.sel.add(id) : D.sel.delete(id); paintSel(); });
      list.querySelectorAll('.det-cb').forEach(td => td.onclick = e => { if (e.target.tagName !== 'INPUT') { const cb = td.querySelector('input'); cb.checked = !cb.checked; cb.onchange(); } });
      const all = list.querySelector('#det-all');
      if (all) all.onchange = () => { D.rows.forEach(r => all.checked ? D.sel.add(r.id) : D.sel.delete(r.id)); paintSel(); };
      // la sélection ne garde que les conteneurs visibles
      [...D.sel].forEach(id => { if (!rows.some(r => r.id === id)) D.sel.delete(id); });
      paintSel();
    } catch (e) {
      list.innerHTML = `<div class="v4-empty"><b>Erreur</b>${esc(e.message)}</div>`;
    }
  }

  function exportList() {
    if (!window.XLSX) return toast('Export Excel indisponible', 'danger');
    const rows = D.rows.map(c => ({
      'Conteneur': c.container_number, 'Taille': c.container_size, 'Compagnie': c.line_name, 'BL': c.bl_number, 'Client': c.client_name,
      'Camion': c.truck_code, 'Chauffeur': c.driver_name, 'Sortie port': c.exit_date, 'Franchise (j)': c.free_days, 'Dernier jour gratuit': c.deadline,
      'Étape': c.status_label, 'Restitué le': c.returned_at, 'EIR': c.eir_number, 'Dépôt': c.return_depot,
      'Jours de détention': c.detention_days, 'Coût estimé (FCFA)': c.est_cost, 'Facturé (FCFA)': c.invoice_amount,
      'Responsable': RESP[c.responsibility] || '', 'Refacturation': RECH[c.recharge_status] || ''
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Détention');
    XLSX.writeFile(wb, `detention_${todayISO()}.xlsx`);
  }

  // ═════════════════════════════════════════════════════════════════════
  // Fiche d'un conteneur
  // ═════════════════════════════════════════════════════════════════════
  async function openContainer(id) {
    let c;
    try { c = await api('GET', `/api/containers/${id}`); } catch (e) { return toast(e.message, 'danger'); }
    const m = modal(`Conteneur ${c.container_number}`, '<div id="det-detail"></div>', null, true);
    const paint = () => {
      const [bigN, bigL] = bigLabel(c);
      const open = !['restitue', 'annule'].includes(c.status);
      const stepRow = (k, col) => `<li class="${c[col] ? 'done' : ''}">${STEP[k]}${c[col] ? `<span class="d">${esc(dFr(c[col]))}</span>` : ''}${open && !c[col] && canWrite() ? `<button class="btn btn-secondary btn-sm" data-step="${k}">Noter</button>` : ''}</li>`;
      const lines = (D.meta && D.meta.lines) || [];
      m.querySelector('#det-detail').innerHTML = `
        <div class="det-hero">
          <div class="det-big ${c.level}"><b>${bigN === '__check__' ? '<svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-label="Rendu"><polyline points="20 6 9 17 4 12"/></svg>' : esc(bigN)}</b><span>${esc(bigL)}</span></div>
          <div><h4>${esc(c.container_number)}${c.container_size ? ` <span class="det-tag">${esc(c.container_size)}'</span>` : ''}${c.line_name ? `<span class="det-tag">${esc(c.line_name)}</span>` : ''}</h4>
            <p>${esc(c.client_name || 'Client ?')}${c.destination ? ' → ' + esc(c.destination) : ''} · ${esc([c.truck_code, c.driver_name].filter(Boolean).join(' · ') || '—')}</p>
            <p>${c.status === 'restitue' ? `Rendu le <b>${esc(dFr(c.returned_at))}</b>${c.detention_days ? `, <b>${plural(c.detention_days, 'jour')} après la franchise</b>${c.est_cost ? ' (≈ ' + money(c.est_cost) + ')' : ''}` : ', dans la franchise'}.`
              : c.status === 'annule' ? 'La sortie a été rejetée par le bureau : pas de suivi.'
              : `Franchise de <b>${c.free_days} j</b> depuis le ${esc(dFr(c.exit_date))} : dernier jour gratuit le <b>${esc(dFr(c.deadline))}</b>.${c.counted_from ? ` Sorti avant la mise en service du suivi : détention comptée depuis le <b>${esc(dFr(c.counted_from))}</b>.` : ''}${c.detention_days ? ` Déjà <b>${plural(c.detention_days, 'jour')}</b> de détention${c.est_cost ? ' ≈ ' + money(c.est_cost) : ''}.` : ''}`}</p></div>
        </div>
        <div class="det-grid"><div>
          <div class="det-sec"><h5>Parcours</h5><ul class="det-steps">
            <li class="done">Sorti du port<span class="d">${esc(dFr(c.exit_date))}${c.exit_time ? ' ' + esc(c.exit_time) : ''}</span></li>
            ${stepRow('en_livraison', 'departed_at')}${stepRow('chez_client', 'delivered_at')}${stepRow('decharge', 'unloaded_at')}${stepRow('vide_retour', 'empty_at')}
            <li class="${c.returned_at ? 'done' : ''}">Vide restitué${c.returned_at ? `<span class="d">${esc(dFr(c.returned_at))}${c.eir_number ? ' · EIR ' + esc(c.eir_number) : ''}</span>` : ''}</li>
          </ul>
          ${c.eir_photo ? `<a class="det-eir" href="${esc(c.eir_photo)}" target="_blank" rel="noopener">${/\.pdf$/i.test(c.eir_photo) ? '<div class="v4-empty" style="padding:1rem">Voir l\'EIR (PDF)</div>' : `<img src="${esc(c.eir_photo)}" alt="Photo de l'EIR ${esc(c.eir_number || '')}">`}</a>` : ''}
          ${c.admin_close_reason ? `<p style="font-size:.8rem;color:var(--text-muted);margin:.6rem 0 0">Clôture sans photo EIR : ${esc(c.admin_close_reason)}</p>` : ''}
          </div>
          ${open && canWrite() ? `<div class="det-sec"><h5>Restitution du vide (EIR obligatoire)</h5>
            <div class="det-form">
              <div><label for="dr-eir">N° EIR</label><input class="form-control" id="dr-eir"></div>
              <div><label for="dr-date">Date de retour</label><input class="form-control" type="date" id="dr-date" value="${todayISO()}" min="${esc(c.exit_date)}" max="${todayISO()}"></div>
              <div class="full"><label for="dr-depot">Dépôt</label><input class="form-control" id="dr-depot"></div>
              <div class="full"><label for="dr-file">Photo ou PDF de l'EIR</label><input class="form-control" type="file" id="dr-file" accept="image/*,application/pdf"></div>
              <div class="full" style="display:flex;gap:.5rem;flex-wrap:wrap"><button class="btn btn-primary btn-sm" id="dr-save">Enregistrer la restitution</button>
              ${isSuper() ? '<button class="btn btn-secondary btn-sm" id="dr-admin">Clôture sans photo…</button>' : ''}</div>
            </div></div>` : ''}
          ${c.status === 'restitue' && isSuper() ? '<button class="btn btn-secondary btn-sm" id="dr-undo" style="margin-bottom:1rem">Annuler la restitution</button>' : ''}
          ${open && canWrite() && !c.followup ? '<button class="btn btn-secondary btn-sm" id="dr-follow" style="margin-bottom:1rem">Suivre dans l\'appli Suivi (lien chauffeur)</button>' : ''}
          ${c.docs && Object.keys(c.docs).length ? `<div class="det-sec"><h5>Documents du chauffeur</h5><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:.5rem">${Object.keys(DOCL).map(k => c.docs[k] ? `<a href="${esc(c.docs[k])}" target="_blank" rel="noopener" style="display:block;border:1px solid var(--border-color);border-radius:8px;overflow:hidden;text-decoration:none;color:var(--text-main);font-size:.72rem;text-align:center">${/\.pdf$/i.test(c.docs[k]) ? '<div style="padding:1.2rem 0">PDF</div>' : `<img src="${esc(c.docs[k])}" alt="${DOCL[k]}" style="width:100%;height:90px;object-fit:cover;display:block">`}<div style="padding:.25rem">${DOCL[k]}</div></a>` : `<div style="border:1px dashed var(--border-color);border-radius:8px;font-size:.72rem;color:var(--text-muted);display:grid;place-items:center;min-height:110px;text-align:center;padding:.3rem">${DOCL[k]}<br>manquant</div>`).join('')}</div></div>` : ''}
          ${c.delays && c.delays.length ? `<div class="det-sec"><h5>Retards du chauffeur</h5><ul class="det-events">${c.delays.map(x => `<li><b>${esc(STAGEL[x.stage] || x.stage)}</b> · ${esc(x.driver_name || '')}<small>${x.reason_code ? 'Motif : ' + esc(REASONL[x.reason_code] || x.reason_code) + (x.note ? ' — ' + esc(x.note) : '') : 'Motif à saisir dans l\'appli Suivi'}</small></li>`).join('')}</ul></div>` : ''}
          <div class="det-sec"><h5>Historique</h5><ul class="det-events">${(c.events || []).map(e => `<li>${esc(e.detail || e.event)}<small>${esc(dFr(e.event_date))}${e.username ? ' · ' + esc(e.username) : ''}</small></li>`).join('') || '<li>—</li>'}</ul></div>
        </div><div>
          <div class="det-sec"><h5>Informations</h5><dl class="det-dl">
            <dt>Fiche port</dt><dd>${esc(c.sheet_no || '—')}${c.agent_name ? ' · ' + esc(c.agent_name) : ''}</dd>
            <dt>BL</dt><dd>${esc(c.bl_number || '—')}</dd>
            <dt>Marchandise</dt><dd>${esc(c.goods || '—')}</dd>
            <dt>Ville du client</dt><dd>${esc(c.client_town || '—')}</dd>
            ${c.return_driver_name ? `<dt>Retour du vide</dt><dd>${esc(c.return_driver_name)}</dd>` : ''}
            <dt>Voyage</dt><dd>${c.trip ? `#${c.trip.id} · ${esc(dFr(c.trip.trip_date))} · ${esc(c.trip.route || '')}` : 'pas encore importé'}</dd>
            <dt>Tarif détention</dt><dd>${c.rate ? money(c.rate) + ' / jour' : 'non renseigné'}</dd>
          </dl></div>
          ${canWrite() && c.status !== 'annule' ? `<div class="det-sec"><h5>Franchise</h5>
            <div class="det-form">
              <div><label for="df-line">Compagnie maritime</label><select class="form-control" id="df-line"><option value="">Non précisée</option>${lines.map(l => `<option value="${l.id}" ${c.shipping_line_id === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div>
              <div><label for="df-days">Jours de franchise</label><input class="form-control" id="df-days" type="number" min="1" max="120" value="${c.free_days}"></div>
              <div class="full"><label for="df-reason">Motif si la franchise change (accord client, BL négocié…)</label><input class="form-control" id="df-reason"></div>
              <div class="full"><button class="btn btn-secondary btn-sm" id="df-save">Mettre à jour</button>${c.free_days_source === 'manuel' ? ' <button class="btn btn-secondary btn-sm" id="df-reset">Revenir à la franchise de la compagnie</button>' : ''}</div>
            </div></div>
          <div class="det-sec"><h5>Facture de détention et responsabilité</h5>
            <div class="det-form">
              <div><label for="di-amount">Montant facturé (FCFA)</label><input class="form-control num" id="di-amount" inputmode="numeric" value="${c.invoice_amount ? num(c.invoice_amount) : ''}" placeholder="${c.est_cost ? 'Estimé : ' + num(c.est_cost) : ''}"></div>
              <div><label for="di-ref">N° facture</label><input class="form-control" id="di-ref" value="${esc(c.invoice_ref || '')}"></div>
              <div><label for="di-date">Date facture</label><input class="form-control" type="date" id="di-date" value="${esc(c.invoice_date || '')}"></div>
              <div><label for="di-resp">Responsable du retard</label><select class="form-control" id="di-resp"><option value="">—</option>${Object.entries(RESP).map(([k, v]) => `<option value="${k}" ${c.responsibility === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
              <div class="full" id="di-client" style="${c.responsibility === 'client' ? '' : 'display:none'}"><label for="di-rech">Refacturation au client</label><select class="form-control" id="di-rech">${Object.entries(RECH).map(([k, v]) => `<option value="${k}" ${c.recharge_status === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
              <div class="full" id="di-driver" style="${c.responsibility === 'chauffeur' ? '' : 'display:none'}">
                ${c.driver_id ? `<label class="chk"><input type="checkbox" id="di-deduct" ${c.driver_advance_id ? 'checked' : ''}> Retenir sur le compte de ${esc(c.driver_name || 'chauffeur')}${c.driver_advance ? ` (déjà retenu : ${money(c.driver_advance.amount_fcfa)})` : ''}</label>
                <input class="form-control num" id="di-deduct-amt" inputmode="numeric" placeholder="Montant de la retenue (par défaut : la facture)" style="margin-top:.4rem" ${c.driver_advance_id ? 'disabled' : ''}>` : '<span style="font-size:.82rem;color:var(--text-muted)">Transporteur externe : pas de retenue chauffeur possible.</span>'}
              </div>
              <div class="full"><button class="btn btn-primary btn-sm" id="di-save">Enregistrer</button></div>
            </div></div>
          <div class="det-sec"><h5>Notes</h5><textarea class="form-control" id="dn-notes" rows="2">${esc(c.notes || '')}</textarea><button class="btn btn-secondary btn-sm" id="dn-save" style="margin-top:.5rem">Enregistrer la note</button></div>` : ''}
        </div></div>`;
      wire();
    };
    const reload = async fresh => { c = fresh || await api('GET', `/api/containers/${id}`); paint(); fetchSummary(); fetchList(); };
    const g = s => m.querySelector(s);
    const wire = () => {
      m.querySelectorAll('[data-step]').forEach(b => b.onclick = async () => {
        const k = b.dataset.step;
        const dm = modal(STEP[k], `<label for="st-d" style="font-size:.8rem;color:var(--text-muted)">Date</label><input class="form-control" type="date" id="st-d" value="${todayISO()}" min="${esc(c.exit_date)}" max="${todayISO()}">`,
          '<button class="btn btn-secondary" data-x>Annuler</button><button class="btn btn-primary" data-ok>Enregistrer</button>');
        dm.querySelector('[data-ok]').onclick = async () => {
          try { const fresh = await api('POST', `/api/containers/${id}/step`, { step: k, date: dm.querySelector('#st-d').value }); dm.close(); await reload(fresh); toast('Étape enregistrée', 'success'); } catch (e) { toast(e.message, 'danger'); }
        };
      });
      if (g('#dr-save')) g('#dr-save').onclick = async () => {
        const f = g('#dr-file').files[0];
        if (!f) return toast('Joignez la photo ou le PDF de l\'EIR.', 'danger');
        const fd = new FormData();
        fd.append('eir', f); fd.append('eir_number', g('#dr-eir').value.trim()); fd.append('depot', g('#dr-depot').value.trim()); fd.append('return_date', g('#dr-date').value);
        const btn = g('#dr-save'); btn.disabled = true;
        try {
          const r = await fetch(`/api/containers/${id}/return`, { method: 'POST', body: fd });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(j.error || 'Erreur');
          await reload(j); toast(j.detention_days ? `Restitué avec ${plural(j.detention_days, 'jour')} de retard` : 'Restitué dans la franchise', 'success');
        } catch (e) { toast(e.message, 'danger'); btn.disabled = false; }
      };
      if (g('#dr-admin')) g('#dr-admin').onclick = async () => {
        const reason = prompt('Clôture sans photo EIR (ex : rendu avant la v4.33, EIR papier au classeur). Motif :');
        if (!reason) return;
        try { await reload(await api('POST', `/api/containers/${id}/admin-close`, { reason, return_date: g('#dr-date').value, eir_number: g('#dr-eir').value.trim() || undefined })); toast('Conteneur clôturé', 'success'); } catch (e) { toast(e.message, 'danger'); }
      };
      if (g('#dr-follow')) g('#dr-follow').onclick = async () => {
        try { await api('POST', `/api/followup/containers/${id}/follow`); toast('Ajouté au suivi : envoyez le lien depuis l\'appli Suivi', 'success'); await reload(); } catch (e) { toast(e.message, 'danger'); }
      };
      if (g('#dr-undo')) g('#dr-undo').onclick = async () => {
        if (!confirm('Annuler la restitution ? Le compteur reprend.')) return;
        try { await reload(await api('POST', `/api/containers/${id}/undo-return`)); } catch (e) { toast(e.message, 'danger'); }
      };
      if (g('#df-save')) g('#df-save').onclick = async () => {
        const days = parseInt(g('#df-days').value, 10);
        const body = { shipping_line_id: g('#df-line').value || null };
        if (days && days !== c.free_days) { body.free_days = days; body.free_days_reason = g('#df-reason').value.trim(); }
        try { await reload(await api('PUT', `/api/containers/${id}`, body)); toast('Franchise mise à jour', 'success'); } catch (e) { toast(e.message, 'danger'); }
      };
      if (g('#df-reset')) g('#df-reset').onclick = async () => {
        try { await reload(await api('PUT', `/api/containers/${id}`, { free_days: '' })); } catch (e) { toast(e.message, 'danger'); }
      };
      if (g('#di-resp')) g('#di-resp').onchange = e => { g('#di-client').style.display = e.target.value === 'client' ? '' : 'none'; g('#di-driver').style.display = e.target.value === 'chauffeur' ? '' : 'none'; };
      if (g('#di-amount')) g('#di-amount').oninput = e => { const n = digits(e.target.value); e.target.value = n ? num(n) : ''; };
      if (g('#di-save')) g('#di-save').onclick = async () => {
        const resp = g('#di-resp').value || null;
        const body = {
          invoice_amount: g('#di-amount').value ? digits(g('#di-amount').value) : null,
          invoice_ref: g('#di-ref').value.trim(), invoice_date: g('#di-date').value || null,
          responsibility: resp, recharge_status: resp === 'client' ? g('#di-rech').value : null
        };
        if (g('#di-deduct')) {
          body.deduct_driver = resp === 'chauffeur' && g('#di-deduct').checked;
          if (g('#di-deduct-amt').value) body.deduct_amount = digits(g('#di-deduct-amt').value);
        }
        try { await reload(await api('PUT', `/api/containers/${id}/invoice`, body)); toast('Facture enregistrée', 'success'); } catch (e) { toast(e.message, 'danger'); }
      };
      if (g('#dn-save')) g('#dn-save').onclick = async () => {
        try { await reload(await api('PUT', `/api/containers/${id}`, { notes: g('#dn-notes').value })); toast('Note enregistrée', 'success'); } catch (e) { toast(e.message, 'danger'); }
      };
    };
    paint();
  }

  // ═════════════════════════════════════════════════════════════════════
  // Rapport
  // ═════════════════════════════════════════════════════════════════════
  async function renderReport() {
    const body = $('det-body');
    const y = todayISO().slice(0, 4);
    D.from = D.from || `${y}-01-01`; D.to = D.to || todayISO();
    body.innerHTML = `<div class="v4-toolbar">
        <label style="font-size:.8rem;color:var(--text-muted)">Sorties du</label><input class="form-control" type="date" id="dr-from" value="${D.from}" style="max-width:160px">
        <label style="font-size:.8rem;color:var(--text-muted)">au</label><input class="form-control" type="date" id="dr-to" value="${D.to}" style="max-width:160px">
        <button class="btn btn-secondary btn-sm" id="dr-xls" style="margin-left:auto">Excel</button>
      </div><div id="det-rep"><div class="v4-empty">Chargement…</div></div>`;
    $('dr-from').onchange = e => { D.from = e.target.value; renderReport(); };
    $('dr-to').onchange = e => { D.to = e.target.value; renderReport(); };
    let r;
    try { r = await api('GET', `/api/containers/report?from=${D.from}&to=${D.to}`); } catch (e) { $('det-rep').innerHTML = `<div class="v4-empty"><b>Erreur</b>${esc(e.message)}</div>`; return; }
    const t = r.totals || {};
    const cost = g => (g.invoiced || 0) + (g.invoiced ? 0 : g.est_cost || 0);
    const maxCost = arr => Math.max(1, ...arr.map(cost));
    const table = (title, arr, keyLabel) => {
      const mx = maxCost(arr);
      return `<div><h4>${title}</h4><div class="det-scroll" style="max-height:none"><table class="det-table"><thead><tr><th>${keyLabel}</th><th class="n">Conteneurs</th><th class="n">Rendus à temps</th><th class="n">En retard</th><th class="n">Dehors</th><th class="n">Jours de détention</th><th class="n">Coût (FCFA)</th><th style="width:16%"></th></tr></thead><tbody>
        ${arr.map(g => `<tr><td>${esc(g.key)}</td><td class="n">${g.containers}</td><td class="n">${g.on_time}${g.on_time_rate !== null ? ` <span class="sub" style="display:inline">(${g.on_time_rate} %)</span>` : ''}</td><td class="n">${g.late}</td><td class="n">${g.open}${g.overdue_open ? ` <span class="det-tag red">${g.overdue_open} en retard</span>` : ''}</td><td class="n">${g.detention_days}</td><td class="n">${num(cost(g))}${g.invoiced ? '' : g.est_cost ? ' <span class="sub" style="display:inline">est.</span>' : ''}</td><td>${cost(g) ? `<div class="det-bar" style="width:${Math.round(cost(g) / mx * 100)}%"></div>` : ''}</td></tr>`).join('') || '<tr><td colspan="8">—</td></tr>'}
      </tbody></table></div></div>`;
    };
    const respTotal = Object.values(r.responsibility).reduce((a, b) => a + b, 0);
    $('det-rep').innerHTML = `
      <div class="det-kpis" style="pointer-events:none">
        <button><b>${t.containers || 0}</b><span>conteneurs sortis</span></button>
        <button class="g"><b>${t.on_time_rate ?? '—'}${t.on_time_rate !== null && t.on_time_rate !== undefined ? ' %' : ''}</b><span>rendus à temps</span><small>${t.on_time || 0} sur ${t.returned || 0}</small></button>
        <button class="r"><b>${t.detention_days || 0}</b><span>jours de détention</span></button>
        <button class="r"><b>${num(t.invoiced || 0)}</b><span>FCFA facturés</span><small>${t.est_cost ? 'estimé : ' + num(t.est_cost) : ''}</small></button>
        <button class="a"><b>${num(t.to_recharge || 0)}</b><span>FCFA à refacturer</span></button>
        <button><b>${t.avg_days_out ?? '—'}</b><span>jours dehors en moyenne</span></button>
      </div>
      <div class="det-report">
        ${table('Par client', r.by_client, 'Client')}
        ${table('Par chauffeur', r.by_driver, 'Chauffeur')}
        ${table('Par compagnie maritime', r.by_line, 'Compagnie')}
        ${table('Par mois de sortie', r.by_month.map(g => ({ ...g, key: new Date(g.key + '-15').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }) })), 'Mois')}
        <div class="two">
          <div>
            <h4>Qui paie la détention facturée</h4>
            <table class="det-table"><thead><tr><th>Responsable</th><th class="n">Montant</th><th class="n">Part</th></tr></thead><tbody>${Object.entries(r.responsibility).map(([k, v]) => `<tr><td>${esc(RESP[k] || 'Non affecté')}</td><td class="n">${num(v)} FCFA</td><td class="n">${respTotal ? Math.round(v / respTotal * 100) : 0} %</td></tr>`).join('') || '<tr><td>Aucune facture enregistrée</td></tr>'}</tbody></table>
          </div><div>
            <h4>Temps de déchargement chez le client</h4>
            <table class="det-table"><thead><tr><th>Client</th><th class="n">Conteneurs</th><th class="n">Jours en moyenne</th></tr></thead><tbody>${r.client_time.map(g => `<tr><td>${esc(g.key)}</td><td class="n">${g.n}</td><td class="n">${g.avg_unload_days}</td></tr>`).join('') || '<tr><td colspan="3" style="color:var(--text-muted)">Notez « Chez le client » et « Déchargé » pour mesurer le temps passé chez chaque client.</td></tr>'}</tbody></table>
          </div>
        </div>
      </div>`;
    $('dr-xls').onclick = () => {
      if (!window.XLSX) return toast('Export Excel indisponible', 'danger');
      const wb = XLSX.utils.book_new();
      const sheet = (arr, name) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(arr.map(g => ({ [name]: g.key, 'Conteneurs': g.containers, 'Rendus à temps': g.on_time, 'En retard': g.late, 'Dehors': g.open, 'Jours de détention': g.detention_days, 'Coût estimé': g.est_cost, 'Facturé': g.invoiced, 'À refacturer': g.to_recharge }))), name);
      sheet(r.by_client, 'Client'); sheet(r.by_line, 'Compagnie'); sheet(r.by_driver, 'Chauffeur'); sheet(r.by_month, 'Mois');
      XLSX.writeFile(wb, `rapport_detention_${D.from}_${D.to}.xlsx`);
    };
  }

  // ═════════════════════════════════════════════════════════════════════
  // Paramètres : compagnies, franchises, tarifs
  // ═════════════════════════════════════════════════════════════════════
  async function settingsModal() {
    let meta;
    try { meta = await api('GET', '/api/containers/meta'); } catch (e) { return toast(e.message, 'danger'); }
    const s = meta.settings;
    const row = l => `<tr data-id="${l ? l.id : ''}">
      <td><input class="form-control" data-k="name" value="${esc(l ? l.name : '')}" placeholder="Nom"></td>
      <td><input class="form-control" data-k="prefixes" value="${esc(l ? l.prefixes || '' : '')}" placeholder="${l ? '' : 'ABCU'}"></td>
      <td><input class="form-control" data-k="bl_prefixes" value="${esc(l ? l.bl_prefixes || '' : '')}" placeholder="${l ? '' : 'MEDU'}"></td>
      <td><input class="form-control num" data-k="free_days_20" value="${l && l.free_days_20 ? l.free_days_20 : ''}" placeholder="${s.default_free_days}"></td>
      <td><input class="form-control num" data-k="free_days_40" value="${l && l.free_days_40 ? l.free_days_40 : ''}" placeholder="${s.default_free_days}"></td>
      <td><input class="form-control num" data-k="rate_20" value="${l && l.rate_20 ? num(l.rate_20) : ''}" placeholder="0"></td>
      <td><input class="form-control num" data-k="rate_40" value="${l && l.rate_40 ? num(l.rate_40) : ''}" placeholder="0"></td>
      <td><input class="form-control" data-k="depots" value="${esc(l ? l.depots || '' : '')}" placeholder="Dépôt A, Dépôt B"></td>
      <td style="text-align:center"><input type="checkbox" data-k="is_active" ${!l || l.is_active ? 'checked' : ''} aria-label="Active"></td></tr>`;
    const m = modal('Compagnies maritimes et franchises', `<style>.det-lines input[data-k="name"]{min-width:8.5rem}.det-lines input[data-k="prefixes"]{min-width:9rem}.det-lines input[data-k="bl_prefixes"]{min-width:8rem}.det-lines input[data-k="depots"]{min-width:11rem}.det-lines input.num{min-width:5.2rem}</style>
      <div class="det-form" style="grid-template-columns:repeat(3,minmax(0,210px));margin-bottom:1rem">
        <div><label for="ds-def">Franchise par défaut (jours)</label><input class="form-control" id="ds-def" type="number" min="1" max="60" value="${s.default_free_days}"></div>
        <div><label for="ds-alert">Alerter combien de jours avant</label><input class="form-control" id="ds-alert" type="number" min="1" max="10" value="${s.alert_days}"></div>
        <div><label for="ds-start">Détention comptée à partir du</label><input class="form-control" id="ds-start" type="date" max="${todayISO()}" value="${esc(s.start_date || '')}"></div>
      </div>
      <p style="font-size:.82rem;color:var(--text-muted);margin:0 0 .6rem">Le jour de sortie du port compte comme jour 1. Laissez la franchise vide pour appliquer la valeur par défaut. Les préfixes du conteneur (4 lettres) et le début du BL (ex : MEDU pour MSC) servent à reconnaître la compagnie automatiquement, y compris pour les conteneurs de sociétés de location (TIIU, TCNU, UETU…).</p>
      <div class="det-scroll" style="max-height:52vh"><table class="det-table det-lines"><thead><tr><th>Compagnie</th><th>Préfixes conteneur</th><th>Début du BL</th><th>Franchise 20'</th><th>Franchise 40'</th><th>FCFA / jour 20'</th><th>FCFA / jour 40'</th><th>Dépôts de retour</th><th>Active</th></tr></thead>
      <tbody id="ds-rows">${meta.lines.map(row).join('')}</tbody></table></div>
      <button class="btn btn-secondary btn-sm" id="ds-add" style="margin-top:.6rem">Ajouter une compagnie</button>`,
      '<button class="btn btn-secondary" data-x>Fermer</button><button class="btn btn-primary" id="ds-save">Enregistrer</button>', true);
    m.querySelector('#ds-add').onclick = () => m.querySelector('#ds-rows').insertAdjacentHTML('beforeend', row(null));
    m.addEventListener('input', e => { if (e.target.matches('[data-k^="rate_"]')) { const n = digits(e.target.value); e.target.value = n ? num(n) : ''; } });
    m.querySelector('#ds-save').onclick = async () => {
      const btn = m.querySelector('#ds-save'); btn.disabled = true;
      try {
        await api('PUT', '/api/containers/settings', { default_free_days: m.querySelector('#ds-def').value, alert_days: m.querySelector('#ds-alert').value, start_date: m.querySelector('#ds-start').value || undefined });
        for (const tr of m.querySelectorAll('#ds-rows tr')) {
          const v = k => tr.querySelector(`[data-k="${k}"]`);
          const body = {
            name: v('name').value.trim(), prefixes: v('prefixes').value, bl_prefixes: v('bl_prefixes').value,
            free_days_20: v('free_days_20').value, free_days_40: v('free_days_40').value,
            rate_20: digits(v('rate_20').value), rate_40: digits(v('rate_40').value),
            depots: v('depots').value, is_active: v('is_active').checked
          };
          if (!body.name) continue;
          if (tr.dataset.id) await api('PUT', `/api/containers/lines/${tr.dataset.id}`, body);
          else await api('POST', '/api/containers/lines', body);
        }
        D.meta = await api('GET', '/api/containers/meta');
        toast('Paramètres enregistrés : les conteneurs en cours sont recalculés', 'success');
        m.close();
        if (ST().currentTab === 'detention') loadDetention();
      } catch (e) { toast(e.message, 'danger'); btn.disabled = false; }
    };
  }

  // ═════════════════════════════════════════════════════════════════════
  // Démarrage
  // ═════════════════════════════════════════════════════════════════════
  function goTo(ctnId) {
    (window.switchTab || switchTab)('detention');
    if (ctnId) setTimeout(() => openContainer(ctnId), 500);
  }
  function init() {
    const tryStart = async () => {
      try {
        const me = await fetch('/api/auth/me').then(r => r.ok ? r.json() : null);
        if (!me || !me.authenticated || me.user.role === 'agent_port') return setTimeout(tryStart, 4000);
        refreshBadge();
        setInterval(refreshBadge, 5 * 60 * 1000);
        const qp = new URLSearchParams(location.search);
        if (qp.get('tab') === 'detention') setTimeout(() => { goTo(+qp.get('ctn') || null); history.replaceState(null, '', '/'); }, 1200);
        if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', ev => {
          const d = ev.data || {};
          if (d.type === 'push') { refreshBadge(); if (ST().currentTab === 'detention' && D.tab === 'suivi') { fetchSummary(); fetchList(); } }
          if (d.type === 'open' && d.url) { const u = new URL(d.url); if (u.searchParams.get('tab') === 'detention') goTo(+u.searchParams.get('ctn') || null); }
        });
      } catch (_) { setTimeout(tryStart, 5000); }
    };
    tryStart();
  }

  window.V433 = { loadDetention, openContainer, refreshBadge, settingsModal };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
