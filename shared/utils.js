// Formatting, dates and DOM helpers.

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let seq = 0;
export const uid = (p = 'id') => `${p}_${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
export const sum = (arr, f = (x) => x) => arr.reduce((s, x) => s + f(x), 0);

let currency = 'MAD';
export const setCurrency = (c) => { currency = c || 'MAD'; };
export const getCurrency = () => currency;

const nf2 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf0 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
const nfp = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1, minimumFractionDigits: 1 });

/** Plain number "12 345,67" (narrow no-break spaces normalised). */
export const num = (n, dec = 2) => (dec === 0 ? nf0 : nf2).format(n || 0).replace(/ /g, ' ');

/** Money as HTML, wrapped so privacy mode can blur it. */
export function money(n, { dec = 2, sign = false, cur = true, cls = '' } = {}) {
  const v = n || 0;
  const s = sign && v > 0 ? '+' : v < 0 ? '−' : '';
  return `<span class="money ${cls}">${s}${num(Math.abs(v), dec)}${cur ? `<span class="cur"> ${esc(currency)}</span>` : ''}</span>`;
}

/** Money as plain text (for charts, tooltips, CSV). */
export const moneyText = (n, dec = 2) => `${(n || 0) < 0 ? '−' : ''}${num(Math.abs(n || 0), dec)} ${currency}`;

export const pct = (n, sign = true) => `${sign && n > 0 ? '+' : n < 0 ? '−' : ''}${nfp.format(Math.abs(n || 0))} %`;

export const compact = (n) => {
  const a = Math.abs(n);
  if (a >= 1e6) return `${nfp.format(n / 1e6)}M`;
  if (a >= 1e3) return `${nfp.format(n / 1e3)}k`;
  return nf0.format(n);
};

// ---------- dates (ISO strings "YYYY-MM-DD", local time) ----------
const pad = (n) => String(n).padStart(2, '0');
export const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d || 1); };
export const today = () => iso(new Date());
export const monthKey = (s) => s.slice(0, 7);
export const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
export const addMonths = (s, n) => { const d = parse(s); const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + n); d.setDate(Math.min(day, daysInMonth(iso(d)))); return iso(d); };
export const daysInMonth = (s) => { const d = parse(s); return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); };
export const startOfMonth = (s) => `${s.slice(0, 7)}-01`;
export const endOfMonth = (s) => `${s.slice(0, 7)}-${pad(daysInMonth(s))}`;
export const startOfYear = (s) => `${s.slice(0, 4)}-01-01`;
export const startOfWeek = (s) => { const d = parse(s); const wd = (d.getDay() + 6) % 7; d.setDate(d.getDate() - wd); return iso(d); };
export const diffDays = (a, b) => Math.round((parse(b) - parse(a)) / 86400000);

export const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
export const MONTHS_SHORT = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
export const DAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
export const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export const fmtDate = (s, { year = true } = {}) => {
  if (!s) return '—';
  const d = parse(s);
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}${year ? ' ' + d.getFullYear() : ''}`;
};
export const fmtDateLong = (s) => { const d = parse(s); return `${cap(DAYS[d.getDay()])} ${d.getDate()} ${MONTHS[d.getMonth()]}`; };
export const fmtMonth = (key, short = false) => { const [y, m] = key.split('-').map(Number); return `${cap((short ? MONTHS_SHORT : MONTHS)[m - 1])}${short ? '' : ' ' + y}`; };
export const fmtMonthShortYear = (key) => { const [y, m] = key.split('-').map(Number); return `${cap(MONTHS_SHORT[m - 1])} ${String(y).slice(2)}`; };

export function monthRange(fromKey, toKey) {
  const out = [];
  let k = fromKey;
  while (k <= toKey) { out.push(k); k = addMonths(`${k}-01`, 1).slice(0, 7); }
  return out;
}

// ---------- DOM ----------
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function on(root, event, selector, handler) {
  root.addEventListener(event, (e) => {
    const el = e.target.closest(selector);
    if (el && root.contains(el)) handler(e, el);
  });
}

export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

export const greeting = () => { const h = new Date().getHours(); return h < 5 ? 'Bonne nuit' : h < 18 ? 'Bonjour' : 'Bonsoir'; };

/** Normalised merchant / label used to group similar descriptions. */
export const merchantKey = (desc) =>
  String(desc || '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\(.*?\)/g, '')
    .replace(/\d+([.,]\d+)?/g, '')
    .replace(/[^a-z\s&'-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export const csvCell = (v) => {
  const s = String(v ?? '');
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
