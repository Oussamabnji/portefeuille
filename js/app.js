// Portefeuille — iPhone app (installed from Safari on the home screen, works offline).
// It exchanges with the PC through Google Drive: the PC publishes the data there, the iPhone
// deposits its changes there; no need to be on the same Wi-Fi, nor for the PC to be on.
// Balances, positions, budgets and debts are computed with the PC's own finance.js.
import * as S from '../shared/state.js';
import * as F from '../shared/finance.js';
import { esc, num, money, moneyText, pct, today, addDays, fmtDate, fmtDateLong, fmtMonth, monthKey, startOfMonth, endOfMonth, addMonths, round2 } from '../shared/utils.js';
import { NeedLogin, redirectUri } from './drive.js';

const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view');
const sheet = $('#sheet');
let tab = localStorage.getItem('pf-tab') || 'home';
let search = '';
let period = 'month';
let shown = 80;
let syncing = false;
let setupError = '';
const SIDE = { buy: 'Achat', sell: 'Vente', dividend: 'Dividende' };
const ICONS = {
  home: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  ops: '<path d="M4 6h16M4 12h16M4 18h10"/>',
  bourse: '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
  dettes: '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M7 15h4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  sync: '<path d="M21 12a9 9 0 0 1-15.5 6.2M3 12A9 9 0 0 1 18.5 5.8"/><path d="M18 2v4h-4M6 22v-4h4"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  drive: '<path d="M8 3h8l6 10-4 7H6l-4-7z"/><path d="M8 3l6 10h8M2 13h12l-6 7"/>',
  check: '<path d="m5 12 5 5L20 7"/>'
};
const svg = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[k]}</svg>`;

const parseAmount = (s) => { const t = String(s ?? '').replace(/[\s  ]/g, '').replace(',', '.'); return t === '' ? NaN : Number(t); };
const amountStr = (n) => (n === null || n === undefined || n === '' || !Number.isFinite(Number(n)) ? '' : String(n).replace('.', ','));
const opts = (items, sel) => items.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(sel ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('');
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function ago(iso) {
  if (!iso) return 'jamais';
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return 'à l’instant';
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
  return new Date(iso).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
/** Changes still on the iPhone (pending) or on Drive waiting for the PC (sent). */
function localState() {
  const m = new Map();
  for (const b of S.waiting()) for (const o of b.ops) if (o.item?.id) m.set(`${o.coll}:${o.item.id}`, 'sent');
  for (const o of S.pending()) if (o.item?.id) m.set(`${o.coll}:${o.item.id}`, 'pending');
  return m;
}
const chip = (st) => (st === 'pending' ? '<span class="chip local">à envoyer</span>' : st === 'sent' ? '<span class="chip sent">envoyé</span>' : '');

// ------------------------------------------------------------------ toast
let toastTimer;
function toast(msg, kind = 'ok', ms = 3200) {
  const host = $('#toast');
  host.innerHTML = `<p class="${kind === 'error' ? 'error' : ''}">${esc(msg)}</p>`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { host.innerHTML = ''; }, kind === 'error' ? Math.max(ms, 6000) : ms);
}

// ------------------------------------------------------------------ bottom sheet (native <dialog>)
/**
 * Opens a form in the bottom sheet. onSubmit(values, form) returns an error message (sheet stays
 * open) or nothing (sheet closes). extra = { label, danger, onClick } for a secondary action.
 */
function openSheet({ title, body, submitLabel = 'Enregistrer', onSubmit, onMount, extra = null, tall = false }) {
  sheet.classList.toggle('tall', tall);
  sheet.innerHTML = `
    <form class="sheet-form" novalidate>
      <div class="sheet-head">
        <h2 id="sheetTitle">${esc(title)}</h2>
        <button type="submit" class="icon-btn" formmethod="dialog" formnovalidate value="cancel" aria-label="Fermer">${svg('close')}</button>
      </div>
      <div class="sheet-body">${body}</div>
      <p class="sheet-error" role="alert" hidden></p>
      ${extra || onSubmit ? `<div class="sheet-foot">
        ${extra ? `<button type="button" class="btn ${extra.danger ? 'danger' : ''}" data-extra>${esc(extra.label)}</button>` : ''}
        ${onSubmit ? `<button type="submit" class="btn primary" value="ok" data-submit>${esc(submitLabel)}</button>` : ''}
      </div>` : ''}
    </form>`;
  const form = $('form', sheet);
  const err = $('.sheet-error', sheet);
  form.addEventListener('submit', async (e) => {
    if (e.submitter?.value === 'cancel') return; // method="dialog": closes
    e.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    const r = onSubmit ? await onSubmit(values, form) : null;
    if (typeof r === 'string') { err.textContent = r; err.hidden = false; return; }
    sheet.close();
  });
  if (extra) $('[data-extra]', sheet).addEventListener('click', async () => { if ((await extra.onClick()) !== false) sheet.close(); });
  onMount?.(form);
  sheet.showModal();
  return form;
}
sheet.addEventListener('close', () => { sheet.returnValue = ''; });
const closeThen = (fn) => { sheet.close(); setTimeout(fn, 60); };

// ------------------------------------------------------------------ synchronisation
async function doSync({ quiet = false } = {}) {
  if (syncing) return;
  if (!S.tokenValid()) {
    if (quiet) { if (!S.hasData()) setupError = 'Connexion Google expirée : appuie sur « Réessayer ».'; render(); return; }
    await S.login({ thenSync: true }); // leaves the app; comes back and syncs
    return;
  }
  syncing = true;
  render();
  try {
    const r = await S.sync();
    const applied = r.confirmed.reduce((s, x) => s + (x.applied || 0), 0);
    const rejected = r.confirmed.flatMap((x) => (x.rejected || []).map((y) => y.error));
    const conflicts = r.confirmed.reduce((s, x) => s + (x.conflicts || 0), 0);
    if (rejected.length) toast(`Le PC a refusé ${rejected.length} modification(s) : ${rejected.join(', ')}`, 'error');
    else if (!quiet || r.uploaded || applied) {
      const parts = [];
      if (r.uploaded) parts.push(`${r.uploaded} modification(s) déposée(s) sur Drive`);
      if (applied) parts.push(`${applied} prise(s) en compte par le PC`);
      if (conflicts) parts.push(`${conflicts} conflit(s) : ta version gardée`);
      if (r.waiting && !r.uploaded) parts.push('en attente du PC');
      toast(parts.length ? parts.join(' · ') : 'À jour');
    }
  } catch (e) {
    if (e instanceof NeedLogin) { if (!quiet) await S.login({ thenSync: true }); }
    else if (e.name === 'KeyChanged') { setupError = e.message; }
    else if (!S.hasData()) setupError = e.message; // first synchronisation: shown on the set-up screen
    else if (!quiet) toast(e.message, 'error');
  } finally {
    syncing = false;
    render();
  }
}

function syncLabel() {
  const n = S.pending().length;
  if (syncing) return ['busy', 'Synchronisation…'];
  if (n) return ['todo', `${n} à envoyer`];
  if (!S.tokenValid() && S.getMeta().lastSync && Date.now() - Date.parse(S.getMeta().lastSync) > 3600e3) return ['', `Données ${ago(S.getMeta().lastSync)}`];
  if (S.waiting().length) return ['wait', 'Envoyé · attente du PC'];
  return ['ok', `À jour · ${ago(S.getMeta().lastSync)}`];
}

// ------------------------------------------------------------------ set-up screens
function setupFrame(inner) {
  document.body.classList.add('setup');
  view.innerHTML = `<section class="setup-card">
    <img class="logo" src="icons/icon-180.png" alt="" width="76" height="76" />
    ${inner}
    ${setupError ? `<p class="sheet-error" role="alert">${esc(setupError)}</p>` : ''}
  </section>`;
}

function clientScreen() {
  setupFrame(`
    <h1>Portefeuille sur iPhone</h1>
    <p>Ouvre cette app avec le <strong>lien ou le QR code</strong> affiché sur le PC : Paramètres › iPhone et Google Drive › « Installer sur l’iPhone ».</p>
    <details class="card"><summary>Saisir l’identifiant à la main</summary>
      <form id="cidForm" novalidate>
        <div class="field"><label for="cid">ID client Web (Google Cloud)</label><input id="cid" name="cid" type="text" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="….apps.googleusercontent.com" /></div>
        <button type="submit" class="btn primary block">Continuer</button>
      </form>
    </details>`);
  $('#cidForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = e.target.cid.value.trim();
    if (!/\.apps\.googleusercontent\.com$/.test(v)) { setupError = 'L’identifiant se termine par .apps.googleusercontent.com.'; render(); return; }
    setupError = '';
    S.setClientId(v);
  });
}

function loginScreen() {
  setupFrame(`
    <h1>Connecte ton Google Drive</h1>
    <p>Tes données passent par ton Google Drive, <strong>chiffrées</strong> par ton mot de passe de synchronisation : l’iPhone et le PC n’ont plus besoin d’être sur le même Wi-Fi.</p>
    ${isStandalone() ? '' : '<div class="card note"><strong>Installe d’abord l’app</strong><p class="sm">Bouton Partager de Safari → « Sur l’écran d’accueil », puis ouvre Portefeuille depuis son icône. Safari et l’icône gardent des données séparées.</p></div>'}
    <button type="button" class="btn primary block big-btn" data-setup="login">${svg('drive')}Se connecter avec Google</button>
    <p class="muted sm">Utilise le même compte Google que sur le PC${S.getMeta().email ? ` (${esc(S.getMeta().email)})` : ''}. Adresse de retour à déclarer dans Google Cloud : <code>${esc(redirectUri())}</code></p>`);
}

async function folderScreen() {
  setupFrame('<h1>Recherche de tes données…</h1><p class="muted">Dossier Portefeuille sur Google Drive</p>');
  let list;
  try { list = await S.listFolders(); } catch (e) {
    if (e instanceof NeedLogin) { await S.login(); return; }
    setupError = e.message; setupFrame('<h1>Google Drive injoignable</h1><button type="button" class="btn primary block" data-setup="retry">Réessayer</button>'); return;
  }
  if (list.length === 1) { await S.chooseFolder(list[0]); return; }
  if (!list.length) {
    setupFrame(`<h1>Aucun dossier Portefeuille</h1>
      <p>Sur le PC : Paramètres › iPhone et Google Drive, termine les étapes 2 et 3 (connexion et mot de passe), puis « Synchroniser maintenant ».</p>
      <p class="muted sm">Compte Google utilisé ici : ${esc(S.getMeta().email || '—')}. Ce doit être le même que sur le PC.</p>
      <button type="button" class="btn primary block" data-setup="retry">Réessayer</button>
      <button type="button" class="btn block" data-setup="relogin">Changer de compte Google</button>`);
    return;
  }
  setupFrame(`<h1>Quelle session ?</h1><p>Plusieurs sessions Portefeuille partagent ce Google Drive.</p>
    <ul class="list card">${list.map((f) => `<li><button type="button" class="row" data-folder="${esc(f.id)}" data-name="${esc(f.name)}"><span class="main"><span class="title">${esc(f.name.replace(/^Portefeuille - /, ''))}</span><span class="sub">${esc(f.name)}</span></span></button></li>`).join('')}</ul>`);
}

function passwordScreen() {
  setupFrame(`
    <h1>Mot de passe de synchronisation</h1>
    <p>Celui choisi sur le PC (Paramètres › iPhone et Google Drive, étape 3). Il n’est demandé qu’une fois sur cet iPhone.</p>
    <form id="pwForm" class="card" novalidate>
      <input type="text" name="username" autocomplete="username" value="${esc(S.getMeta().email)}" hidden />
      <div class="field"><label for="pw">Mot de passe</label><input id="pw" name="password" type="password" autocomplete="current-password" required enterkeyhint="go" /></div>
      <button type="submit" class="btn primary block">Déverrouiller mes données</button>
    </form>
    <p class="muted sm">Dossier : ${esc(S.getMeta().folderName)} · <button type="button" class="link" data-setup="folder">changer</button></p>`);
  $('#pwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('button[type=submit]', e.target);
    btn.disabled = true;
    btn.textContent = 'Vérification…';
    try {
      await S.unlock(e.target.password.value);
      setupError = '';
      await doSync({ quiet: true });
    } catch (ex) {
      if (ex instanceof NeedLogin) { await S.login(); return; }
      setupError = ex.message;
      render();
    }
  });
}

// ------------------------------------------------------------------ helpers on data
const activeAccounts = () => S.get().accounts.filter((a) => !a.archived);
function categoryOptions(selected) {
  const groups = new Map();
  for (const c of [...S.get().categories].sort((a, b) => a.name.localeCompare(b.name, 'fr') || a.sub.localeCompare(b.sub, 'fr'))) {
    if (c.type === 'transfer') continue;
    if (!groups.has(c.name)) groups.set(c.name, []);
    groups.get(c.name).push(c);
  }
  return `<option value="">— Sans catégorie —</option>${[...groups].map(([name, list]) => `<optgroup label="${esc(name)}">${list.map((c) => `<option value="${c.id}" data-type="${c.type}" ${c.id === selected ? 'selected' : ''}>${esc(c.sub)}</option>`).join('')}</optgroup>`).join('')}`;
}
/** The category of internal transfers (key 'transfer' on the PC). */
const transferCategory = () => S.get().categories.find((c) => c.key === 'transfer') || S.get().categories.find((c) => c.type === 'transfer' && /virement/i.test(c.sub)) || S.get().categories.find((c) => c.type === 'transfer') || null;
const isTransfer = (t) => !!t && (!!t.transferId || S.category(t.categoryId)?.type === 'transfer');
const transferPeer = (t) => (t?.transferId ? S.get().transactions.find((x) => x.transferId === t.transferId && x.id !== t.id) || null : null);
const findCategory = (name, sub) => S.get().categories.find((c) => c.name.toLowerCase() === name.toLowerCase() && c.sub.toLowerCase() === sub.toLowerCase());
/** Most used categories / accounts of the last operations, for one-tap choices. */
function favourites(dir) {
  const recent = [...S.get().transactions].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 400);
  const cats = new Map();
  const accs = new Map();
  for (const t of recent) {
    const type = S.category(t.categoryId)?.type;
    if (dir === 'out' ? type === 'expense' : type === 'income') cats.set(t.categoryId, (cats.get(t.categoryId) || 0) + 1);
    if ((dir === 'out') === (t.amount < 0)) accs.set(t.accountId, (accs.get(t.accountId) || 0) + 1);
  }
  const top = (m) => [...m].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  return {
    cats: top(cats).map((id) => S.category(id)).filter(Boolean).slice(0, 8),
    accs: [...top(accs).map((id) => S.account(id)).filter((a) => a && !a.archived), ...activeAccounts()].filter((a, i, l) => l.indexOf(a) === i)
  };
}

// ------------------------------------------------------------------ Accueil
function homeView() {
  const t0 = today();
  const bal = F.balances();
  const accs = activeAccounts();
  const total = round2(accs.reduce((s, a) => s + (bal.get(a.id) || 0), 0));
  const nw = F.netWorth();
  const m0 = startOfMonth(t0);
  const spent = F.spending(m0, t0);
  const earned = F.income(m0, t0);
  const cats = F.spendingByCategory(m0, t0).slice(0, 5);
  const maxCat = Math.max(1, ...cats.map((c) => c.total));
  const budgets = F.budgetStatus(monthKey(t0));
  const budgetTotal = budgets.reduce((s, b) => s + b.available, 0);
  const local = localState();
  const recent = [...S.get().transactions].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).slice(0, 6);
  return `
    <section class="hero">
      <span class="label">Sur tes comptes</span>
      <div class="big">${money(total)}</div>
      <span class="sub">Patrimoine net ${money(nw.net, { dec: 0 })} · bourse ${money(nw.portfolio, { dec: 0 })} · dettes ${money(nw.debts, { dec: 0 })}</span>
    </section>
    <section class="card month">
      <header><h2>${esc(fmtMonth(monthKey(t0)))}</h2><span class="muted sm">au ${esc(fmtDate(t0, { year: false }))}</span></header>
      <div class="month-grid">
        <div><span>Dépensé</span><strong>${money(spent, { dec: 0 })}</strong></div>
        <div><span>Revenus</span><strong class="pos">${money(earned, { dec: 0 })}</strong></div>
        <div><span>Reste</span><strong class="${earned - spent >= 0 ? 'pos' : 'neg'}">${money(earned - spent, { dec: 0, sign: true })}</strong></div>
      </div>
      ${budgetTotal > 0 ? `<div class="budget-line"><meter min="0" max="${Math.round(budgetTotal)}" value="${Math.round(Math.min(spent, budgetTotal))}" high="${Math.round(budgetTotal * 0.85)}" optimum="0">${Math.round((spent / budgetTotal) * 100)} %</meter><span class="sm muted">${money(spent, { dec: 0 })} sur ${money(budgetTotal, { dec: 0 })} de budgets</span></div>` : ''}
      ${cats.length ? `<ul class="bars">${cats.map((c) => `<li><span class="b-name">${esc(c.name)}</span><span class="b-track"><i style="width:${(c.total / maxCat) * 100}%"></i></span><span class="b-val">${money(c.total, { dec: 0, cur: false })}</span></li>`).join('')}</ul>` : '<p class="muted sm">Aucune dépense ce mois-ci.</p>'}
    </section>
    <section class="card" aria-labelledby="accTitle">
      <h2 id="accTitle">Comptes</h2>
      <ul class="list">${accs.map((a) => `<li><button type="button" class="row" data-acc="${a.id}"><span class="dot" style="--c:${esc(a.color || '#7ee8a2')}"></span><span class="main"><span class="title">${esc(a.name)}</span><span class="sub">${esc(F.ACCOUNT_TYPES[a.type] || a.type || '')}</span></span><span class="end">${money(bal.get(a.id) || 0)}</span></button></li>`).join('') || '<li class="empty">Aucun compte</li>'}</ul>
    </section>
    <section class="card" aria-labelledby="recTitle">
      <header class="card-h"><h2 id="recTitle">Dernières opérations</h2><button type="button" class="link" data-go="ops">Tout voir</button></header>
      <ul class="list">${recent.map((t) => txRow(t, local)).join('') || '<li class="empty">Aucune opération.</li>'}</ul>
    </section>`;
}

function txRow(t, local) {
  const c = S.category(t.categoryId);
  const type = c?.type || (t.amount < 0 ? 'expense' : 'income');
  return `<li><button type="button" class="row" data-tx="${t.id}">
    <span class="main"><span class="title">${esc(t.description)}${chip(local.get(`transactions:${t.id}`))}</span><span class="sub">${isTransfer(t) ? `Virement · ${esc(S.account(t.accountId)?.name || '—')} ${t.amount < 0 ? '→' : '←'} ${esc(S.account(transferPeer(t)?.accountId || t.peerAccountId)?.name || '?')}` : `${esc(c ? c.sub : 'Sans catégorie')} · ${esc(S.account(t.accountId)?.name || '—')}`}</span></span>
    <span class="end ${t.amount > 0 && type === 'income' ? 'pos' : ''} ${F.MOVE_TYPES.includes(type) ? 'muted' : ''}">${money(t.amount, { sign: true })}</span>
  </button></li>`;
}

// ------------------------------------------------------------------ Opérations
function opsView() {
  const q = search.trim().toLowerCase();
  const local = localState();
  const t0 = today();
  const range = period === 'month' ? [startOfMonth(t0), endOfMonth(t0)] : period === 'last' ? [startOfMonth(addMonths(t0, -1)), endOfMonth(addMonths(t0, -1))] : period === '3m' ? [startOfMonth(addMonths(t0, -2)), endOfMonth(t0)] : [null, null];
  const accName = (id) => S.account(id)?.name || '—';
  const all = [...S.get().transactions]
    .filter((t) => (!range[0] || t.date >= range[0]) && (!range[1] || t.date <= range[1]))
    .filter((t) => !q || `${t.description} ${t.note || ''} ${S.category(t.categoryId)?.name || ''} ${S.category(t.categoryId)?.sub || ''} ${accName(t.accountId)} ${num(Math.abs(t.amount))}`.toLowerCase().includes(q))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const out = all.filter((t) => S.category(t.categoryId)?.type === 'expense').reduce((s, t) => s - t.amount, 0);
  const inn = all.filter((t) => S.category(t.categoryId)?.type === 'income').reduce((s, t) => s + t.amount, 0);
  const list = all.slice(0, shown);
  let html = '';
  let day = '';
  for (const t of list) {
    if (t.date !== day) {
      if (day) html += '</ul>';
      day = t.date;
      const dayTotal = round2(all.filter((x) => x.date === day).reduce((s, x) => s + x.amount, 0));
      html += `<h3 class="day"><span>${esc(fmtDateLong(t.date))}${t.date.slice(0, 4) !== t0.slice(0, 4) ? ` ${t.date.slice(0, 4)}` : ''}</span>${money(dayTotal, { sign: true, dec: 0 })}</h3><ul class="list card">`;
    }
    html += txRow(t, local);
  }
  if (day) html += '</ul>';
  return `
    <search class="search"><input id="q" type="search" aria-label="Rechercher une opération" placeholder="Libellé, catégorie, montant…" value="${esc(search)}" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="search" /></search>
    <div class="pills" role="group" aria-label="Période">${[['month', 'Ce mois'], ['last', 'Mois dernier'], ['3m', '3 mois'], ['all', 'Tout']].map(([k, l]) => `<button type="button" class="pill" data-period="${k}" aria-pressed="${k === period}">${l}</button>`).join('')}</div>
    <p class="totals"><span>${all.length} opération${all.length > 1 ? 's' : ''}</span><span>Dépenses ${money(out, { dec: 0 })}</span><span>Revenus ${money(inn, { dec: 0, cls: 'pos' })}</span></p>
    ${html || '<p class="empty">Aucune opération.</p>'}
    ${all.length > shown ? `<button type="button" class="btn block" data-act="more">Afficher plus (${all.length - shown})</button>` : ''}`;
}

// ------------------------------------------------------------------ quick entry
/** The « + » sheet: an expense or an income in a few taps; other entries are linked below. */
function quickAdd(preset = {}) {
  const tx = preset.tx || null;
  if (isTransfer(tx)) { transferForm(tx); return; }
  const isNew = !tx;
  let dir = preset.dir || (tx ? (tx.amount > 0 ? 'in' : 'out') : 'out');
  const t = tx || { date: today(), accountId: preset.accountId || '', amount: '', description: '', categoryId: '', note: '' };
  if (!activeAccounts().length) { toast('Aucun compte : crée d’abord un compte sur le PC.', 'error'); return; }
  const chips = (fav) => `
    <div class="field"><span class="label">Catégorie</span>
      <div class="chips" data-chips="cat">${fav.cats.map((c) => `<button type="button" class="chip-btn" data-cat="${c.id}" aria-pressed="false">${esc(c.sub)}</button>`).join('')}<button type="button" class="chip-btn ghost" data-cat="__other" aria-pressed="false">Autre…</button></div>
      <select name="categoryId" aria-label="Catégorie" hidden>${categoryOptions(t.categoryId)}</select>
    </div>
    <div class="field"><span class="label">Compte</span>
      <div class="chips" data-chips="acc">${fav.accs.map((a) => `<button type="button" class="chip-btn" data-accid="${a.id}" aria-pressed="false">${esc(a.name)}</button>`).join('')}</div>
      <input type="hidden" name="accountId" value="${esc(t.accountId)}" />
    </div>`;
  openSheet({
    title: isNew ? 'Nouvelle opération' : 'Modifier l’opération',
    tall: true,
    submitLabel: isNew ? 'Ajouter' : 'Enregistrer',
    body: `
      <div class="seg" role="radiogroup" aria-label="Sens">
        <label><input type="radio" name="dir" value="out" ${dir === 'out' ? 'checked' : ''}/>Dépense</label>
        <label><input type="radio" name="dir" value="in" ${dir === 'in' ? 'checked' : ''}/>Revenu</label>
        ${isNew ? '<label><input type="radio" name="dir" value="transfer"/>Virement</label>' : ''}
      </div>
      <label class="amount-field"><span class="sr">Montant</span><input name="amount" type="text" inputmode="decimal" placeholder="0,00" value="${esc(amountStr(t.amount === '' ? '' : Math.abs(t.amount)))}" autocomplete="off" required ${isNew ? 'autofocus' : ''} /><span class="cur">${esc(S.get().currency || 'MAD')}</span></label>
      <div class="field"><label for="f-desc">Libellé</label><input id="f-desc" name="description" type="text" value="${esc(t.description)}" list="descs" maxlength="200" autocomplete="off" enterkeyhint="done" placeholder="ex. Courses Marjane" /></div>
      <datalist id="descs">${[...new Set(S.get().transactions.slice(-400).map((x) => x.description))].slice(0, 250).map((d) => `<option value="${esc(d)}">`).join('')}</datalist>
      <div data-fav>${chips(favourites(dir))}</div>
      <div class="field"><span class="label">Date</span>
        <div class="chips"><button type="button" class="chip-btn" data-day="${today()}">Aujourd’hui</button><button type="button" class="chip-btn" data-day="${addDays(today(), -1)}">Hier</button><input name="date" type="date" value="${esc(t.date)}" aria-label="Date" required /></div>
      </div>
      <details ${t.note ? 'open' : ''}><summary>Note</summary><textarea name="note" maxlength="500" aria-label="Note">${esc(t.note || '')}</textarea></details>
      ${isNew ? `<div class="more-entries"><span class="muted sm">Autre saisie :</span><button type="button" class="link" data-other="transfer">Virement</button><button type="button" class="link" data-other="trade">Ordre de bourse</button><button type="button" class="link" data-other="repay">Remboursement</button><button type="button" class="link" data-other="loan">Prêt reçu</button></div>` : ''}`,
    extra: isNew ? null : { label: 'Supprimer', danger: true, onClick: () => { if (!confirm('Supprimer cette opération ?')) return false; S.remove('transactions', t.id); toast('Opération supprimée (à envoyer)'); } },
    onMount(form) {
      const submit = $('[data-submit]', sheet);
      const refresh = () => {
        const a = parseAmount(form.amount.value);
        submit.textContent = `${isNew ? 'Ajouter' : 'Enregistrer'}${Number.isFinite(a) && a ? ` ${dir === 'out' ? '−' : '+'}${moneyText(Math.abs(a))}` : ''}`;
        form.querySelectorAll('[data-cat]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.cat === form.categoryId.value || (b.dataset.cat === '__other' && !form.categoryId.hidden))));
        form.querySelectorAll('[data-accid]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.accid === form.accountId.value)));
        form.querySelectorAll('[data-day]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.day === form.date.value)));
      };
      const bindFav = () => {
        if (!form.accountId.value) form.accountId.value = form.querySelector('[data-accid]')?.dataset.accid || '';
        const sel = form.categoryId;
        const inChips = [...form.querySelectorAll('[data-cat]')].some((b) => b.dataset.cat === sel.value);
        sel.hidden = !sel.value || inChips;
        sel.addEventListener('change', refresh);
      };
      bindFav();
      form.addEventListener('click', (e) => {
        const c = e.target.closest('[data-cat]');
        if (c) {
          if (c.dataset.cat === '__other') { form.categoryId.hidden = false; form.categoryId.focus(); } else { form.categoryId.value = c.dataset.cat; form.categoryId.hidden = true; }
          refresh();
        }
        const a = e.target.closest('[data-accid]');
        if (a) { form.accountId.value = a.dataset.accid; refresh(); }
        const d = e.target.closest('[data-day]');
        if (d) { form.date.value = d.dataset.day; refresh(); }
        const o = e.target.closest('[data-other]');
        if (o) closeThen(() => (o.dataset.other === 'transfer' ? transferForm() : o.dataset.other === 'trade' ? tradeForm() : o.dataset.other === 'repay' ? repayForm() : loanForm()));
      });
      form.addEventListener('change', (e) => {
        if (e.target.name === 'dir' && e.target.value === 'transfer') {
          const a = parseAmount(form.amount.value);
          closeThen(() => transferForm(null, { amount: Number.isFinite(a) ? Math.abs(a) : '', date: form.date.value, from: form.accountId.value }));
          return;
        }
        if (e.target.name === 'dir') {
          dir = e.target.value;
          const keep = form.accountId.value;
          $('[data-fav]', form).innerHTML = chips(favourites(dir));
          form.accountId.value = keep;
          form.categoryId.value = '';
          bindFav();
        }
        if (e.target.name === 'description' && isNew) {
          const prev = [...S.get().transactions].reverse().find((x) => x.description.toLowerCase() === form.description.value.trim().toLowerCase());
          if (prev) {
            const pd = prev.amount > 0 ? 'in' : 'out';
            if (pd !== dir) { form.querySelector(`input[name=dir][value=${pd}]`).checked = true; dir = pd; $('[data-fav]', form).innerHTML = chips(favourites(dir)); bindFav(); }
            form.categoryId.value = prev.categoryId || '';
            form.accountId.value = prev.accountId;
            form.categoryId.hidden = [...form.querySelectorAll('[data-cat]')].some((b) => b.dataset.cat === prev.categoryId) || !prev.categoryId;
            if (!form.amount.value && prev.amount) form.amount.value = amountStr(Math.abs(prev.amount));
          }
        }
        refresh();
      });
      form.amount.addEventListener('input', refresh);
      refresh();
    },
    onSubmit(v) {
      const a = parseAmount(v.amount);
      if (!Number.isFinite(a) || a === 0) return 'Indique un montant.';
      if (!v.date) return 'Indique une date.';
      if (!v.accountId) return 'Choisis un compte.';
      S.upsert('transactions', { id: t.id || S.newId('transactions'), accountId: v.accountId, date: v.date, description: v.description.trim() || '(sans libellé)', amount: round2(Math.abs(a) * (v.dir === 'in' ? 1 : -1)), categoryId: v.categoryId || null, note: (v.note || '').trim() });
      toast(isNew ? 'Ajoutée · envoyée à la prochaine synchro' : 'Modifiée · envoyée à la prochaine synchro');
      if (S.tokenValid()) setTimeout(() => doSync({ quiet: true }), 400);
    }
  });
}

// ------------------------------------------------------------------ internal transfer
/**
 * Transfer between two of your accounts: an outflow and the matching inflow, linked by a shared
 * transferId and filed under « Virement interne » — neither revenue nor spending (same as the PC).
 * `leg` edits an existing transfer (both sides); a side without its pair is completed here.
 */
function transferForm(leg = null, preset = {}) {
  const accs = activeAccounts();
  if (accs.length < 2) { toast('Il faut au moins deux comptes pour faire un virement.', 'error'); return; }
  const peer = transferPeer(leg);
  const outLeg = leg ? (leg.amount < 0 ? leg : peer) : null;
  const inLeg = leg ? (leg.amount < 0 ? peer : leg) : null;
  const from = outLeg?.accountId || (leg && leg.amount > 0 ? leg.peerAccountId : null) || preset.from || favourites('out').accs[0]?.id || accs[0].id;
  const to = inLeg?.accountId || (leg && leg.amount < 0 ? leg.peerAccountId : null) || accs.find((a) => a.id !== from)?.id;
  const bal = F.balances();
  const accOpts = (sel) => opts(accs.map((a) => [a.id, `${a.name} · ${moneyText(bal.get(a.id) || 0)}`]), sel);
  const amount0 = leg ? Math.abs(leg.amount) : preset.amount ?? '';
  openSheet({
    title: leg ? 'Modifier le virement' : 'Virement entre comptes',
    tall: true,
    submitLabel: leg ? 'Enregistrer' : 'Virer',
    body: `
      <p class="muted sm">Une sortie et une entrée liées : ni revenu, ni dépense. Les soldes des deux comptes bougent du même montant.</p>
      <label class="amount-field"><span class="sr">Montant</span><input name="amount" type="text" inputmode="decimal" placeholder="0,00" value="${esc(amountStr(amount0))}" autocomplete="off" required ${leg ? '' : 'autofocus'} /><span class="cur">${esc(S.get().currency || 'MAD')}</span></label>
      <div class="field"><label for="tf-from">Depuis</label><select id="tf-from" name="from">${accOpts(from)}</select></div>
      <div class="tf-swap"><button type="button" class="chip-btn" data-swap aria-label="Inverser les deux comptes">⇅ Inverser</button></div>
      <div class="field"><label for="tf-to">Vers</label><select id="tf-to" name="to">${accOpts(to)}</select></div>
      ${leg && !peer ? `<p class="muted sm">L’autre côté de ce virement n’est pas relié${leg.peerAccountId ? ` (${esc(S.account(leg.peerAccountId)?.name || 'autre compte')} est seulement noté)` : ''}. Seule cette opération est modifiée ; pour la relier, passe par le PC.</p>` : ''}
      <div class="field"><label for="tf-desc">Libellé</label><input id="tf-desc" name="description" type="text" value="${esc((outLeg || inLeg)?.description || 'Virement')}" maxlength="200" autocomplete="off" enterkeyhint="done" /></div>
      <div class="field"><span class="label">Date</span>
        <div class="chips"><button type="button" class="chip-btn" data-day="${today()}">Aujourd’hui</button><button type="button" class="chip-btn" data-day="${addDays(today(), -1)}">Hier</button><input name="date" type="date" value="${esc(outLeg?.date || inLeg?.date || preset.date || today())}" aria-label="Date" required /></div>
      </div>
      <details ${(outLeg || inLeg)?.note ? 'open' : ''}><summary>Note</summary><textarea name="note" maxlength="500" aria-label="Note">${esc((outLeg || inLeg)?.note || '')}</textarea></details>`,
    extra: leg ? { label: 'Supprimer', danger: true, onClick: () => {
      if (!confirm(peer ? 'Supprimer ce virement ? Ses deux opérations seront supprimées.' : 'Supprimer cette opération ?')) return false;
      for (const x of [leg, peer].filter(Boolean)) S.remove('transactions', x.id);
      toast('Virement supprimé (à envoyer)');
      if (S.tokenValid()) setTimeout(() => doSync({ quiet: true }), 400);
    } } : null,
    onMount(form) {
      const submit = $('[data-submit]', sheet);
      const refresh = () => {
        const a = parseAmount(form.amount.value);
        const f = S.account(form.from.value), t = S.account(form.to.value);
        submit.textContent = `${leg ? 'Enregistrer' : 'Virer'}${Number.isFinite(a) && a ? ` ${moneyText(Math.abs(a))}` : ''}${f && t && f !== t ? ` · ${f.name} → ${t.name}` : ''}`;
        form.querySelectorAll('[data-day]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.day === form.date.value)));
      };
      form.addEventListener('click', (e) => {
        if (e.target.closest('[data-swap]')) { const f = form.from.value; form.from.value = form.to.value; form.to.value = f; refresh(); }
        const d = e.target.closest('[data-day]');
        if (d) { form.date.value = d.dataset.day; refresh(); }
      });
      form.addEventListener('change', refresh);
      form.amount.addEventListener('input', refresh);
      refresh();
    },
    onSubmit(v) {
      const a = round2(Math.abs(parseAmount(v.amount)));
      if (!Number.isFinite(a) || a === 0) return 'Indique un montant.';
      if (!v.from || !v.to) return 'Choisis les deux comptes.';
      if (v.from === v.to) return 'Choisis deux comptes différents.';
      if (!v.date) return 'Indique une date.';
      if (leg && !peer) { // a lone side: never creates the other one (it may already be on that account)
        S.upsert('transactions', { id: leg.id, accountId: leg.amount < 0 ? v.from : v.to, amount: leg.amount < 0 ? -a : a, date: v.date, description: v.description.trim() || 'Virement', note: (v.note || '').trim() });
        toast('Opération modifiée · envoyée à la prochaine synchro');
        if (S.tokenValid()) setTimeout(() => doSync({ quiet: true }), 400);
        return;
      }
      const cat = transferCategory();
      const link = leg?.transferId || S.newId('transfers');
      const common = { date: v.date, description: v.description.trim() || 'Virement', categoryId: cat?.id || null, note: (v.note || '').trim(), transferId: link };
      // Without the category on this phone, the PC files both sides under « Virement interne ».
      if (!cat) common.categoryRef = { name: 'Virements', sub: 'Virement interne', type: 'transfer' };
      S.upsert('transactions', { id: outLeg?.id || S.newId('transactions'), accountId: v.from, amount: -a, ...common });
      S.upsert('transactions', { id: inLeg?.id || S.newId('transactions'), accountId: v.to, amount: a, ...common });
      toast(leg ? 'Virement modifié · envoyé à la prochaine synchro' : 'Virement ajouté · envoyé à la prochaine synchro');
      if (S.tokenValid()) setTimeout(() => doSync({ quiet: true }), 400);
    }
  });
}

// ------------------------------------------------------------------ Bourse
function bourseView() {
  const pos = F.positions({ member: S.SELF_ID });
  const tot = F.portfolioTotals(pos);
  const open = pos.filter((p) => p.open).sort((a, b) => b.value - a.value);
  const local = localState();
  const trades = [...S.get().trades].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 25);
  return `
    <section class="hero">
      <span class="label">Ta part du portefeuille</span>
      <div class="big">${money(tot.value)}</div>
      <span class="sub ${tot.unrealized >= 0 ? 'pos' : 'neg'}">${money(tot.unrealized, { sign: true })} latent (${pct(tot.unrealizedPct)})</span>
    </section>
    <section class="kpis">
      <div class="kpi"><span>Capital engagé</span><strong>${money(tot.cost, { dec: 0 })}</strong></div>
      <div class="kpi"><span>Résultat réalisé</span><strong class="${tot.realized >= 0 ? 'pos' : 'neg'}">${money(tot.realized, { sign: true, dec: 0 })}</strong></div>
    </section>
    <section class="card" aria-labelledby="posTitle">
      <h2 id="posTitle">Positions</h2>
      <ul class="list">${open.map((p) => {
        const price = p.fund ? `VL ${num(p.fund.nav)} · ${fmtDate(p.fund.navDate, { year: false })}` : p.asset.price ? `${num(p.asset.price)}${p.asset.priceDate ? ` · ${fmtDate(p.asset.priceDate, { year: false })}` : ''}` : '—';
        const qty = p.units ?? p.qty;
        return `<li><button type="button" class="row" data-pos="${p.asset.id}"><span class="main"><span class="title">${esc(p.asset.name)}</span><span class="sub">${num(qty, qty % 1 ? 3 : 0)} × ${esc(price)} · PRU ${num(p.avg)}</span></span><span class="end">${money(p.value, { dec: 0 })}<span class="sub ${p.unrealized >= 0 ? 'pos' : 'neg'}">${pct(p.unrealizedPct)}</span></span></button></li>`;
      }).join('') || '<li class="empty">Aucune position ouverte.</li>'}</ul>
    </section>
    <section class="card" aria-labelledby="ordTitle">
      <header class="card-h"><h2 id="ordTitle">Derniers ordres</h2><button type="button" class="link" data-act="trade">Nouvel ordre</button></header>
      <ul class="list">${trades.map((t) => `<li><button type="button" class="row" data-trade="${t.id}"><span class="main"><span class="title">${esc(S.asset(t.assetId)?.name || '—')}${chip(local.get(`trades:${t.id}`))}</span><span class="sub">${SIDE[t.side]} · ${esc(fmtDate(t.date))} · ${num(t.qty, t.qty % 1 ? 3 : 0)} × ${num(t.price)}</span></span><span class="end">${money(t.side === 'buy' ? -(t.qty * t.price + (t.fees || 0)) : t.qty * t.price - (t.fees || 0), { sign: true, dec: 0 })}</span></button></li>`).join('') || '<li class="empty">Aucun ordre.</li>'}</ul>
    </section>`;
}

function positionSheet(assetId) {
  const a = S.asset(assetId);
  const f = a?.fundId ? S.fund(a.fundId) : null;
  openSheet({
    title: a.name,
    body: `<div class="actions-list">
      <button type="button" class="btn block primary" data-a="buy">Acheter</button>
      <button type="button" class="btn block" data-a="sell">Vendre</button>
      <button type="button" class="btn block" data-a="dividend">Dividende reçu</button>
      ${f ? `<button type="button" class="btn block" data-a="nav">Saisir la VL de ${esc(f.name)}</button>` : ''}
    </div>`,
    onMount(form) {
      form.addEventListener('click', (e) => {
        const b = e.target.closest('[data-a]');
        if (b) closeThen(() => (b.dataset.a === 'nav' ? navForm(f) : tradeForm(null, { assetId, side: b.dataset.a })));
      });
    }
  });
}

function tradeForm(trade = null, preset = {}) {
  const isNew = !trade;
  const t = trade || { date: today(), side: preset.side || 'buy', qty: '', price: '', fees: '', assetId: preset.assetId || S.get().assets[0]?.id || '__new', note: '' };
  const assets = [...S.get().assets].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  openSheet({
    title: isNew ? 'Nouvel ordre' : 'Modifier l’ordre',
    tall: true,
    submitLabel: isNew ? 'Ajouter' : 'Enregistrer',
    body: `
      <div class="seg" role="radiogroup" aria-label="Type d’ordre">
        ${['buy', 'sell', 'dividend'].map((s) => `<label><input type="radio" name="side" value="${s}" ${t.side === s ? 'checked' : ''}/>${SIDE[s]}</label>`).join('')}
      </div>
      <div class="field"><label for="f-asset">Actif</label><select id="f-asset" name="assetId">${opts([...assets.map((a) => [a.id, `${a.name} · ${F.ASSET_KINDS[a.kind] || a.kind}`]), ['__new', '＋ Nouvel actif…']], t.assetId)}</select></div>
      <div class="grid2" data-new>
        <div class="field"><label for="f-newname">Nom du nouvel actif</label><input id="f-newname" name="newName" type="text" maxlength="80" /></div>
        <div class="field"><label for="f-newkind">Type</label><select id="f-newkind" name="newKind">${opts(Object.entries(F.ASSET_KINDS), 'action')}</select></div>
      </div>
      <div class="grid2">
        <div class="field"><label for="f-qty">Quantité</label><input id="f-qty" name="qty" type="text" inputmode="decimal" value="${esc(amountStr(t.qty))}" required enterkeyhint="next" /></div>
        <div class="field"><label for="f-price">Prix unitaire</label><input id="f-price" name="price" type="text" inputmode="decimal" value="${esc(amountStr(t.price))}" required enterkeyhint="next" /></div>
      </div>
      <div class="grid2">
        <div class="field"><label for="f-fees">Frais</label><input id="f-fees" name="fees" type="text" inputmode="decimal" value="${esc(amountStr(t.fees))}" enterkeyhint="next" /></div>
        <div class="field"><label for="f-date2">Date</label><input id="f-date2" name="date" type="date" value="${esc(t.date)}" required /></div>
      </div>
      <div class="field"><span class="label">Montant total</span><output name="total" class="money">—</output></div>
      ${isNew ? `<div class="field"><label for="f-acc2">Compte bancaire débité / crédité</label><select id="f-acc2" name="accountId">${opts([['', 'Ne pas créer d’opération bancaire'], ...activeAccounts().map((a) => [a.id, a.name])], '')}</select><span class="hint">Crée aussi l’opération sur le compte, comme sur le PC.</span></div>` : ''}
      <div class="field"><label for="f-note2">Note</label><input id="f-note2" name="note" type="text" value="${esc(t.note || '')}" maxlength="300" /></div>`,
    extra: isNew ? null : { label: 'Supprimer', danger: true, onClick: () => { if (!confirm('Supprimer cet ordre ?')) return false; S.remove('trades', t.id); toast('Ordre supprimé (à envoyer)'); } },
    onMount(form) {
      const upd = () => {
        $('[data-new]', form).hidden = form.assetId.value !== '__new';
        const q = parseAmount(form.qty.value) || 0, p = parseAmount(form.price.value) || 0, f = parseAmount(form.fees.value) || 0;
        const side = form.querySelector('input[name=side]:checked').value;
        form.total.value = q ? moneyText(side === 'buy' ? q * p + f : q * p - f) : '—';
      };
      form.addEventListener('input', upd);
      form.addEventListener('change', upd);
      upd();
    },
    onSubmit(v) {
      const qty = parseAmount(v.qty), price = parseAmount(v.price), fees = parseAmount(v.fees) || 0;
      if (!(qty > 0)) return 'Quantité invalide.';
      if (!(price >= 0)) return 'Prix invalide.';
      if (!(fees >= 0)) return 'Frais invalides.';
      if (!v.date) return 'Indique une date.';
      if (v.assetId === '__new' && !v.newName.trim()) return 'Donne un nom au nouvel actif.';
      if (v.side === 'sell') {
        const p = F.positions().find((x) => x.asset.id === v.assetId);
        const held = (p?.qty || 0) + (trade && trade.side === 'sell' && trade.assetId === v.assetId ? trade.qty : 0);
        if (qty > held + 1e-9) return `Tu ne détiens que ${num(held, 3)} unités de cet actif.`;
      }
      let assetId = v.assetId;
      let name = S.asset(assetId)?.name;
      if (assetId === '__new') {
        const kind = v.newKind;
        const a = S.upsert('assets', { id: S.newId('assets'), name: v.newName.trim(), kind, symbol: '', valuation: ['action', 'etf', 'crypto'].includes(kind) || (kind === 'opcvm' && price !== 1) ? 'unit' : 'total', price, priceDate: v.date });
        assetId = a.id;
        name = a.name;
      }
      S.upsert('trades', { id: t.id || S.newId('trades'), assetId, date: v.date, side: v.side, qty, price, fees, note: v.note.trim() });
      if (isNew && v.accountId) {
        const ref = v.side === 'buy' ? ['Investissements', 'Achat de titres', 'invest'] : v.side === 'sell' ? ['Investissements', 'Vente de titres', 'invest'] : ['Revenus du capital', 'Dividendes', 'income'];
        const amount = v.side === 'buy' ? -(qty * price + fees) : qty * price - fees;
        const label = v.side === 'buy' ? `Investissement - ${name} (${num(price)} * ${num(qty, qty % 1 ? 3 : 0)})` : v.side === 'sell' ? `Cashout - ${name} (${num(price)} * ${num(qty, qty % 1 ? 3 : 0)})` : `Dividende - ${name}`;
        const cat = findCategory(ref[0], ref[1]);
        S.upsert('transactions', { id: S.newId('transactions'), accountId: v.accountId, date: v.date, description: label, amount: round2(amount), categoryId: cat?.id || null, categoryRef: cat ? undefined : { name: ref[0], sub: ref[1], type: ref[2] }, note: fees ? `Frais inclus : ${num(fees)}` : '' });
      }
      toast(isNew ? 'Ordre ajouté (à envoyer)' : 'Ordre modifié (à envoyer)');
    }
  });
}

function navForm(f) {
  openSheet({
    title: `VL · ${f.name}`,
    submitLabel: 'Enregistrer la VL',
    body: `
      <p class="muted sm">VL actuelle : ${f.nav ? `${num(f.nav)} au ${esc(fmtDate(f.navDate))}` : '—'}. Une VL saisie ici est prioritaire sur celle du site.</p>
      <div class="grid2">
        <div class="field"><label for="f-nav">Valeur liquidative</label><input id="f-nav" name="nav" type="text" inputmode="decimal" required autofocus /></div>
        <div class="field"><label for="f-navdate">Date de la VL</label><input id="f-navdate" name="date" type="date" value="${esc(today())}" required /></div>
      </div>
      <div class="field"><label for="f-navnote">Note</label><input id="f-navnote" name="note" type="text" value="d’après l’application mobile" maxlength="200" /></div>`,
    onSubmit(v) {
      const nav = parseAmount(v.nav);
      if (!(nav > 0)) return 'Valeur liquidative invalide.';
      if (!v.date || v.date > today()) return 'Date invalide.';
      S.setNav(f.id, v.date, nav, v.note.trim());
      toast('VL enregistrée (à envoyer)');
    }
  });
}

// ------------------------------------------------------------------ Dettes
function dettesView() {
  const ds = F.debtStatus();
  const local = localState();
  const rows = [...ds.rows].sort((a, b) => b.remaining - a.remaining);
  const journal = F.debtJournal().slice(0, 30);
  return `
    <section class="hero">
      <span class="label">Reste à rembourser</span>
      <div class="big">${money(ds.remaining)}</div>
      <meter min="0" max="100" value="${Math.round(ds.pct)}" aria-label="Part remboursée">${Math.round(ds.pct)} %</meter>
      <span class="sub">${money(ds.repaid, { dec: 0 })} remboursés sur ${money(ds.borrowed, { dec: 0 })} (${pct(ds.pct, false)})</span>
    </section>
    <div class="btn-row">
      <button type="button" class="btn primary" data-act="repay">Remboursement</button>
      <button type="button" class="btn" data-act="loan">Prêt reçu</button>
    </div>
    <section class="card" aria-labelledby="lendTitle">
      <h2 id="lendTitle">Par personne</h2>
      <ul class="list">${rows.map((r) => `<li><button type="button" class="row" data-lender="${r.lender.id}"><span class="main"><span class="title">${esc(r.lender.name)}</span><span class="sub">${money(r.repaid, { dec: 0 })} / ${money(r.borrowed, { dec: 0 })} remboursés</span></span><span class="end ${r.remaining > 0 ? '' : 'pos'}">${r.remaining > 0 ? money(r.remaining, { dec: 0 }) : 'Soldé'}</span></button></li>`).join('') || '<li class="empty">Aucune dette.</li>'}</ul>
    </section>
    <section class="card" aria-labelledby="jTitle">
      <h2 id="jTitle">Mouvements</h2>
      <ul class="list">${journal.map((e) => `<li><button type="button" class="row" data-${e.kind}="${e.item.id}"><span class="main"><span class="title">${e.kind === 'loan' ? 'Prêt reçu' : 'Remboursement'} · ${esc(S.lender(e.lenderId)?.name || '—')}${chip(local.get(`${e.kind === 'loan' ? 'loans' : 'repayments'}:${e.item.id}`))}</span><span class="sub">${e.date ? esc(fmtDate(e.date)) : 'sans date'}${(e.kind === 'loan' ? e.item.note : e.item.ref) ? ` · ${esc(e.kind === 'loan' ? e.item.note : e.item.ref)}` : ''}</span></span><span class="end ${e.amount < 0 ? 'pos' : ''}">${money(e.amount, { sign: true, dec: 0 })}</span></button></li>`).join('') || '<li class="empty">Aucun mouvement.</li>'}</ul>
    </section>`;
}

function lenderOptions(selected, allowNew = false) {
  const ls = [...S.get().lenders].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  return opts([...ls.map((l) => [l.id, l.name]), ...(allowNew ? [['__new', '＋ Nouvelle personne…']] : [])], selected);
}

function repayForm(rep = null, preset = {}) {
  const isNew = !rep;
  const r = rep || { lenderId: preset.lenderId || S.get().lenders[0]?.id || '', loanId: null, amount: '', date: today(), ref: '' };
  if (!S.get().lenders.length) { toast('Aucune personne : enregistre d’abord un prêt reçu.', 'error'); return; }
  const loanOpts = (lenderId, sel) => opts([['', '— Sans prêt précis —'], ...S.get().loans.filter((l) => l.lenderId === lenderId).map((l) => [l.id, `${num(l.amount, 0)}${l.date ? ` · ${fmtDate(l.date)}` : ''}${l.note ? ` · ${l.note}` : ''}`])], sel);
  openSheet({
    title: isNew ? 'Remboursement' : 'Modifier le remboursement',
    submitLabel: isNew ? 'Ajouter' : 'Enregistrer',
    body: `
      <div class="field"><label for="f-lender">Personne remboursée</label><select id="f-lender" name="lenderId">${lenderOptions(r.lenderId)}</select></div>
      <div class="field"><label for="f-loan">Prêt concerné</label><select id="f-loan" name="loanId">${loanOpts(r.lenderId, r.loanId)}</select></div>
      <div class="grid2">
        <div class="field"><label for="f-ramount">Montant</label><input id="f-ramount" name="amount" type="text" inputmode="decimal" value="${esc(amountStr(r.amount))}" required autofocus /></div>
        <div class="field"><label for="f-rdate">Date</label><input id="f-rdate" name="date" type="date" value="${esc(r.date || today())}" required /></div>
      </div>
      <div class="field"><label for="f-ref">Référence</label><input id="f-ref" name="ref" type="text" value="${esc(r.ref || '')}" maxlength="200" placeholder="ex. virement de novembre" /></div>`,
    extra: isNew ? null : { label: 'Supprimer', danger: true, onClick: () => { if (!confirm('Supprimer ce remboursement ?')) return false; S.remove('repayments', r.id); toast('Remboursement supprimé (à envoyer)'); } },
    onMount(form) { form.lenderId.addEventListener('change', () => { form.loanId.innerHTML = loanOpts(form.lenderId.value, ''); }); },
    onSubmit(v) {
      const amount = parseAmount(v.amount);
      if (!(amount > 0)) return 'Montant invalide.';
      if (!v.date) return 'Indique une date.';
      S.upsert('repayments', { id: r.id || S.newId('repayments'), lenderId: v.lenderId, loanId: v.loanId || null, amount: round2(amount), date: v.date, ref: v.ref.trim() });
      toast(isNew ? 'Remboursement ajouté (à envoyer)' : 'Remboursement modifié (à envoyer)');
    }
  });
}

function loanForm(loan = null, preset = {}) {
  const isNew = !loan;
  const l = loan || { lenderId: preset.lenderId || S.get().lenders[0]?.id || '__new', amount: '', date: today(), note: '' };
  openSheet({
    title: isNew ? 'Prêt reçu' : 'Modifier le prêt',
    submitLabel: isNew ? 'Ajouter' : 'Enregistrer',
    body: `
      <div class="field"><label for="f-llender">Qui t’a prêté</label><select id="f-llender" name="lenderId">${lenderOptions(l.lenderId, true)}</select></div>
      <div class="field" data-newlender><label for="f-lname">Nom de la personne</label><input id="f-lname" name="lenderName" type="text" maxlength="60" /></div>
      <div class="grid2">
        <div class="field"><label for="f-lamount">Montant</label><input id="f-lamount" name="amount" type="text" inputmode="decimal" value="${esc(amountStr(l.amount))}" required /></div>
        <div class="field"><label for="f-ldate">Date</label><input id="f-ldate" name="date" type="date" value="${esc(l.date || '')}" /></div>
      </div>
      <div class="field"><label for="f-lnote">Note</label><input id="f-lnote" name="note" type="text" value="${esc(l.note || '')}" maxlength="200" placeholder="ex. complément voiture" /></div>`,
    extra: isNew ? null : { label: 'Supprimer', danger: true, onClick: () => { if (!confirm('Supprimer ce prêt ? Ses remboursements resteront, sans prêt précis.')) return false; S.remove('loans', l.id); toast('Prêt supprimé (à envoyer)'); } },
    onMount(form) {
      const upd = () => { $('[data-newlender]', form).hidden = form.lenderId.value !== '__new'; };
      form.lenderId.addEventListener('change', upd);
      upd();
    },
    onSubmit(v) {
      const amount = parseAmount(v.amount);
      if (!(amount > 0)) return 'Montant invalide.';
      let lenderId = v.lenderId;
      if (lenderId === '__new') {
        const name = v.lenderName.trim();
        if (!name) return 'Donne le nom de la personne.';
        const existing = S.get().lenders.find((x) => x.name.toLowerCase() === name.toLowerCase());
        lenderId = existing ? existing.id : S.upsert('lenders', { id: S.newId('lenders'), name, note: '' }).id;
      }
      S.upsert('loans', { id: l.id || S.newId('loans'), lenderId, amount: round2(amount), date: v.date || null, note: v.note.trim() });
      toast(isNew ? 'Prêt ajouté (à envoyer)' : 'Prêt modifié (à envoyer)');
    }
  });
}

function lenderSheet(id) {
  const r = F.debtStatus().rows.find((x) => x.lender.id === id);
  openSheet({
    title: r.lender.name,
    body: `<p class="muted">${money(r.repaid)} remboursés sur ${money(r.borrowed)} · reste <strong>${money(r.remaining)}</strong></p>
      <div class="actions-list">
        <button type="button" class="btn block primary" data-a="repay">Ajouter un remboursement</button>
        <button type="button" class="btn block" data-a="loan">Ajouter un prêt reçu</button>
      </div>`,
    onMount(form) {
      form.addEventListener('click', (e) => {
        const b = e.target.closest('[data-a]');
        if (b) closeThen(() => (b.dataset.a === 'repay' ? repayForm(null, { lenderId: id }) : loanForm(null, { lenderId: id })));
      });
    }
  });
}

// ------------------------------------------------------------------ réglages
function settingsSheet() {
  const m = S.getMeta();
  const p = S.pending();
  const w = S.waiting();
  openSheet({
    title: 'Réglages',
    body: `
      <dl class="kv">
        <div><dt>Compte Google</dt><dd>${esc(m.email || '—')}</dd></div>
        <div><dt>Dossier Drive</dt><dd>${esc(m.folderName || '—')}</dd></div>
        <div><dt>Données du PC</dt><dd>${esc(S.get().at ? new Date(S.get().at).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—')}</dd></div>
        <div><dt>Dernière synchro</dt><dd>${esc(ago(m.lastSync))}</dd></div>
        <div><dt>À envoyer</dt><dd>${p.length} modification(s)</dd></div>
        <div><dt>En attente du PC</dt><dd>${w.reduce((s, b) => s + b.ops.length, 0)} modification(s)</dd></div>
      </dl>
      <div class="field"><label for="f-dev">Nom de cet iPhone (visible dans le journal du PC)</label><input id="f-dev" name="device" type="text" value="${esc(m.device || 'iPhone')}" maxlength="40" /></div>
      <div class="actions-list">
        <button type="button" class="btn block primary" data-a="sync">Synchroniser maintenant</button>
        <button type="button" class="btn block" data-a="relogin">Reconnecter Google</button>
        <button type="button" class="btn block" data-a="password">Saisir à nouveau le mot de passe</button>
        <button type="button" class="btn block danger" data-a="forget">Déconnecter et effacer cet iPhone</button>
      </div>
      <p class="muted sm">L’iPhone dépose tes saisies sur Google Drive, chiffrées ; le PC les applique dès qu’il est ouvert (toutes les 3 minutes). La connexion Google dure environ une heure : au-delà, « Synchroniser » repasse par Google en un instant.</p>`,
    onMount(form) {
      form.device.addEventListener('change', () => S.setDevice(form.device.value));
      form.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-a]');
        if (!b) return;
        const a = b.dataset.a;
        if (a === 'sync') closeThen(() => doSync());
        if (a === 'relogin') { sheet.close(); await S.login({ thenSync: true, consent: true }); }
        if (a === 'password') { sheet.close(); await S.forgetKey(); }
        if (a === 'forget') {
          const n = S.pending().length + S.waiting().length;
          const warn = n ? `\n\nAttention : ${S.pending().length} modification(s) pas encore envoyée(s) seront perdues.` : '';
          if (!confirm(`Déconnecter cet iPhone ? Ses données locales seront effacées ; celles du PC et de Google Drive restent.${warn}`)) return;
          sheet.close();
          await S.forget();
        }
      });
    }
  });
}

// ------------------------------------------------------------------ rendering
let busySetup = false;
function render() {
  const m = S.getMeta();
  const ready = m.clientId && m.email && m.folderId && S.hasKey() && S.hasData();
  $('#top').hidden = !ready;
  $('#tabs').hidden = !ready;
  if (!ready) {
    if (!m.clientId) return clientScreen();
    if (!m.email || (!m.folderId && !S.tokenValid()) || (!S.hasKey() && !S.tokenValid())) return loginScreen();
    if (!m.folderId) { if (!busySetup) { busySetup = true; folderScreen().finally(() => { busySetup = false; }); } return; }
    if (!S.hasKey()) return passwordScreen();
    setupFrame('<h1>Première synchronisation…</h1><p class="muted">Téléchargement de tes données depuis Google Drive</p><button type="button" class="btn primary block" data-setup="first">Réessayer</button>');
    if (!syncing && !setupError) doSync({ quiet: true });
    return;
  }
  document.body.classList.remove('setup');
  const [cls, label] = syncLabel();
  const sb = $('#syncBtn');
  sb.className = `sync-pill ${cls}`;
  $('#syncText').textContent = label;
  sb.setAttribute('aria-label', `Synchroniser — ${label}`);
  $('#title').textContent = { home: S.get().profile ? `Bonjour ${S.get().profile}` : 'Portefeuille', ops: 'Opérations', bourse: 'Bourse', dettes: 'Dettes' }[tab];
  for (const b of document.querySelectorAll('#tabs [data-tab]')) {
    if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  const focused = document.activeElement?.id === 'q';
  view.innerHTML = (tab === 'ops' ? opsView() : tab === 'bourse' ? bourseView() : tab === 'dettes' ? dettesView() : homeView())
    + (setupError ? `<p class="sheet-error" role="alert">${esc(setupError)}</p>` : '');
  if (focused) { const q = $('#q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
}

document.addEventListener('click', async (e) => {
  const tabBtn = e.target.closest('#tabs [data-tab]');
  if (tabBtn) { tab = tabBtn.dataset.tab; localStorage.setItem('pf-tab', tab); shown = 80; render(); window.scrollTo(0, 0); return; }
  if (e.target.closest('#addBtn')) return tab === 'bourse' ? tradeForm() : tab === 'dettes' ? repayForm() : quickAdd();
  if (e.target.closest('#syncBtn')) return doSync();
  if (e.target.closest('#menuBtn')) return settingsSheet();
  const st = e.target.closest('[data-setup], [data-folder]');
  if (st) {
    setupError = '';
    if (st.dataset.folder) { await S.chooseFolder({ id: st.dataset.folder, name: st.dataset.name }); return; }
    const a = st.dataset.setup;
    if (a === 'login' || a === 'relogin') await S.login({ consent: a === 'relogin' });
    if (a === 'retry') render();
    if (a === 'folder') { await S.forgetKey(); await S.chooseFolder({ id: null, name: '' }); }
    if (a === 'first') doSync();
    return;
  }
  const el = e.target.closest('[data-act], [data-go], [data-period], [data-tx], [data-acc], [data-pos], [data-trade], [data-lender], [data-loan], [data-repayment]');
  if (!el || !view.contains(el)) return;
  const d = el.dataset;
  if (d.go) { tab = d.go; localStorage.setItem('pf-tab', tab); render(); window.scrollTo(0, 0); }
  if (d.period) { period = d.period; shown = 80; render(); }
  if (d.act === 'more') { shown += 150; render(); }
  if (d.act === 'repay') repayForm();
  if (d.act === 'loan') loanForm();
  if (d.act === 'trade') tradeForm();
  if (d.acc) quickAdd({ accountId: d.acc });
  if (d.tx) quickAdd({ tx: S.get().transactions.find((t) => t.id === d.tx) });
  if (d.pos) positionSheet(d.pos);
  if (d.trade) tradeForm(S.get().trades.find((t) => t.id === d.trade));
  if (d.lender) lenderSheet(d.lender);
  if (d.loan) loanForm(S.get().loans.find((x) => x.id === d.loan));
  if (d.repayment) repayForm(S.get().repayments.find((x) => x.id === d.repayment));
});
view.addEventListener('input', (e) => { if (e.target.id === 'q') { search = e.target.value; shown = 80; render(); } });

// ------------------------------------------------------------------ start
// The PC's link carries the Google client ID: …/#cid=<id>.
const cid = new URLSearchParams(location.hash.slice(1)).get('cid');
await S.load();
if (cid) { S.setClientId(cid); history.replaceState(null, '', `${location.pathname}${location.search}`); }
const back = await S.takeLogin();
if (back && back !== 'ok') setupError = back;
S.subscribe(render);
render();
const auto = () => {
  const m = S.getMeta();
  if (document.visibilityState !== 'visible' || !S.hasKey() || !m.folderId || !S.tokenValid()) { render(); return; }
  if (!m.lastSync || Date.now() - Date.parse(m.lastSync) > 60 * 1000 || S.pending().length) doSync({ quiet: true });
};
if (back === 'ok' && S.getMeta().syncAfterLogin && S.hasKey()) doSync();
else auto();
document.addEventListener('visibilitychange', auto);
// The PC's link opened while the app is already on screen.
window.addEventListener('hashchange', () => {
  const id = new URLSearchParams(location.hash.slice(1)).get('cid');
  if (!id) return;
  history.replaceState(null, '', `${location.pathname}${location.search}`);
  setupError = '';
  S.setClientId(id);
});
setInterval(() => { if (!syncing) render(); }, 60 * 1000);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
