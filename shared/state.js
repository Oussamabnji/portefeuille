// iPhone app data. Published as shared/state.js so that the PC's finance.js (which imports
// './state.js') computes balances, positions, budgets and debts on this very data.
//
// - snap:  the data published by the PC on Google Drive at the last synchronisation
// - ops:   changes made on the iPhone and not sent yet
// - sent:  changes already put on Drive (iphone-<batchId>.pf2) and not yet confirmed by the PC;
//          the PC confirms a batch by listing it in snap.receipts once it has applied it
// - data = snap + sent + ops, so every screen shows the changes right away, offline included.
// Everything is kept in IndexedDB; the encryption key too, as a non-extractable CryptoKey.
import { uid, setCurrency } from './utils.js';
import * as G from '../js/drive.js';
import * as C from '../js/crypt.js';

export const SELF_ID = 'me';
const COLLS = ['accounts', 'categories', 'transactions', 'assets', 'trades', 'members', 'lenders', 'loans', 'repayments', 'purchases', 'funds', 'budgets', 'goals'];
const empty = () => Object.fromEntries([['profile', ''], ['currency', 'MAD'], ['at', null], ['receipts', {}], ...COLLS.map((k) => [k, []])]);
const clone = (x) => (typeof structuredClone === 'function' ? structuredClone(x) : JSON.parse(JSON.stringify(x)));

let snap = empty();
let data = empty();
let ops = [];
let sent = [];
let key = null;
let meta = { clientId: '', email: '', token: null, tokenExp: 0, folderId: null, folderName: '', keySalt: null, device: 'iPhone', lastSync: null, syncAfterLogin: false };
const listeners = new Set();

export const get = () => data;
export const getMeta = () => meta;
export const pending = () => ops;
export const waiting = () => sent;
export const hasKey = () => !!key;
export const hasData = () => !!snap.at;
export const category = (id) => data.categories.find((c) => c.id === id);
export const account = (id) => data.accounts.find((a) => a.id === id);
export const asset = (id) => data.assets.find((a) => a.id === id);
export const lender = (id) => data.lenders.find((l) => l.id === id);
export const fund = (id) => data.funds.find((f) => f.id === id);
export const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = () => listeners.forEach((fn) => fn());

/** Same hash as the PC (src/renderer/js/sync.js): FNV-1a over the JSON text. */
export function itemHash(x) {
  const s = JSON.stringify(x);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16);
}

// ------------------------------------------------------------------ IndexedDB
let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const r = indexedDB.open('portefeuille-drive', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbp;
}
async function put(k, value) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction('kv', 'readwrite');
    if (value === undefined) tx.objectStore('kv').delete(k); else tx.objectStore('kv').put(value, k);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}
async function read(k) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const r = d.transaction('kv').objectStore('kv').get(k);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
const save = () => Promise.all([put('snap', snap), put('ops', ops), put('sent', sent), put('meta', meta), put('key', key || undefined)]).catch((e) => console.error(e));

export async function load() {
  try {
    const [s, o, st, m, k] = await Promise.all([read('snap'), read('ops'), read('sent'), read('meta'), read('key')]);
    if (s) snap = { ...empty(), ...s };
    if (Array.isArray(o)) ops = o;
    if (Array.isArray(st)) sent = st;
    if (m) meta = { ...meta, ...m };
    if (k) key = k;
  } catch (e) { console.error(e); }
  rebuild();
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
}

// ------------------------------------------------------------------ local copy = snap + sent + ops
function applyLocal(d, op) {
  const it = op.item || {};
  if (op.coll === 'navs') {
    const f = d.funds.find((x) => x.id === it.fundId);
    if (!f) return;
    f.history = (f.history || []).filter((h) => h.date !== it.date);
    f.history.push({ date: it.date, nav: it.nav, source: 'manuel', note: it.note || '' });
    f.history.sort((a, b) => (a.date < b.date ? -1 : 1));
    const last = f.history[f.history.length - 1];
    Object.assign(f, { nav: last.nav, navDate: last.date, navSource: last.source });
    return;
  }
  const list = d[op.coll];
  if (!list) return;
  const i = list.findIndex((x) => x.id === it.id);
  if (op.kind === 'remove') {
    if (i >= 0) list.splice(i, 1);
    if (op.coll === 'loans') for (const r of d.repayments) if (r.loanId === it.id) r.loanId = null;
    return;
  }
  if (i >= 0) list[i] = { ...list[i], ...it }; else list.push({ ...it });
}

function rebuild() {
  data = clone(snap);
  for (const b of sent) for (const op of b.ops) applyLocal(data, op);
  for (const op of ops) applyLocal(data, op);
  setCurrency(data.currency);
}

// ------------------------------------------------------------------ changes made on the iPhone
/**
 * Creates or updates an item. The first change of an item known by the PC records `base` (hash of
 * the PC's version) and `orig` (that version): the PC applies only the fields changed here.
 */
export function upsert(coll, item) {
  const prev = data[coll].find((x) => x.id === item.id) || null;
  const merged = { ...(prev || { source: 'mobile' }), ...item };
  const op = ops.find((o) => o.coll === coll && o.kind === 'upsert' && o.item?.id === item.id);
  if (op) op.item = merged;
  else ops.push({ opId: uid('op'), coll, kind: 'upsert', item: merged, base: prev ? itemHash(prev) : null, orig: prev ? clone(prev) : null, at: new Date().toISOString() });
  rebuild();
  save();
  emit();
  return merged;
}

export function remove(coll, id) {
  const prev = data[coll].find((x) => x.id === id);
  if (!prev) return;
  const up = ops.find((o) => o.coll === coll && o.item?.id === id && o.kind === 'upsert');
  const knownElsewhere = snap[coll].some((x) => x.id === id) || sent.some((b) => b.ops.some((o) => o.coll === coll && o.item?.id === id));
  ops = ops.filter((o) => o !== up);
  if (knownElsewhere) ops.push({ opId: uid('op'), coll, kind: 'remove', item: { id }, base: up?.base || itemHash(prev), at: new Date().toISOString() });
  if (coll === 'loans') for (const r of data.repayments.filter((x) => x.loanId === id)) upsert('repayments', { ...r, loanId: null });
  rebuild();
  save();
  emit();
}

/** VL entered on the iPhone for a followed OPCVM (a hand correction on the PC). */
export function setNav(fundId, date, nav, note = '') {
  ops = ops.filter((o) => !(o.coll === 'navs' && o.item.fundId === fundId && o.item.date === date));
  ops.push({ opId: uid('op'), coll: 'navs', kind: 'upsert', item: { fundId, date, nav, note }, at: new Date().toISOString() });
  rebuild();
  save();
  emit();
}

export const newId = (coll) => uid({ transactions: 'tx', trades: 'tr', assets: 'as', lenders: 'ln', loans: 'lo', repayments: 'rp', transfers: 'tf' }[coll] || 'id');

// ------------------------------------------------------------------ Google account and Drive folder
export function setClientId(id) { meta.clientId = String(id || '').trim(); save(); emit(); }
export function setDevice(name) { meta.device = String(name || '').trim().slice(0, 40) || 'iPhone'; save(); emit(); }
export const tokenValid = () => !!meta.token && meta.tokenExp > Date.now();

/** Goes to Google's sign-in page (the app reloads when Google sends the user back). */
export async function login({ thenSync = false, consent = false } = {}) {
  meta.syncAfterLogin = thenSync;
  await save();
  G.login({ clientId: meta.clientId, hint: meta.email, consent });
}

/** After the redirect: keeps the token and the account. Returns null, 'ok' or an error message. */
export async function takeLogin() {
  const r = G.takeRedirect();
  if (!r) return null;
  if (r.error) { meta.syncAfterLogin = false; await save(); return r.error; }
  meta.token = r.token;
  meta.tokenExp = r.exp;
  try {
    const a = await G.drive(meta.token).about();
    const email = a?.user?.emailAddress || '';
    if (meta.email && email && email !== meta.email && (ops.length || sent.length)) {
      meta.token = null;
      await save();
      return `Ce compte (${email}) n’est pas celui utilisé jusqu’ici (${meta.email}). Reconnecte-toi avec ${meta.email}.`;
    }
    if (email !== meta.email) { meta.folderId = null; meta.folderName = ''; }
    meta.email = email;
  } catch { /* the e-mail is only for display */ }
  await save();
  emit();
  return 'ok';
}

const dc = () => {
  if (!tokenValid()) throw new G.NeedLogin();
  return G.drive(meta.token);
};

/** Portefeuille folders created by the PC in this Google Drive. */
export const listFolders = () => dc().folders();

export async function chooseFolder(f) {
  meta.folderId = f.id;
  meta.folderName = f.name;
  await save();
  emit();
}

/** Checks the synchronisation password against cle.json and keeps the derived key. */
export async function unlock(password) {
  const d = dc();
  const kfFile = await d.find(meta.folderId, 'cle.json');
  if (!kfFile) throw new Error('Ce dossier n’a pas encore de mot de passe : termine la configuration sur le PC.');
  const kf = JSON.parse(await d.download(kfFile.id));
  const k = await C.deriveKey(password, kf.salt, kf.iter);
  if (!(await C.checkKey(k, kf))) throw new Error('Mot de passe incorrect.');
  key = k;
  meta.keySalt = kf.salt;
  await save();
  emit();
}

export class KeyChanged extends Error {
  constructor() { super('Le mot de passe de synchronisation a été changé sur le PC : saisis le nouveau.'); this.name = 'KeyChanged'; }
}

// ------------------------------------------------------------------ synchronisation
/**
 * 1. downloads the data published by the PC (with its receipts);
 * 2. forgets the sendings the PC has applied;
 * 3. puts the pending changes on Drive as one encrypted file.
 * Returns { confirmed: [receipt], uploaded, waiting, pcAt }.
 */
export async function sync() {
  const d = dc();
  if (!meta.folderId) throw new Error('Choisis d’abord le dossier Portefeuille.');
  const kfFile = await d.find(meta.folderId, 'cle.json');
  if (!kfFile) throw new Error('Le dossier Portefeuille a été supprimé ou vidé sur Google Drive.');
  const kf = JSON.parse(await d.download(kfFile.id));
  if (kf.salt !== meta.keySalt || !key) { key = null; await save(); emit(); throw new KeyChanged(); }
  const dataFile = await d.find(meta.folderId, 'donnees.pf2');
  if (!dataFile) throw new Error('Le PC n’a encore rien publié : ouvre Portefeuille sur le PC et clique sur « Synchroniser maintenant ».');
  const fresh = { ...empty(), ...(await C.open(key, await d.download(dataFile.id))) };
  const confirmed = [];
  sent = sent.filter((b) => {
    const r = fresh.receipts?.[b.batchId];
    if (r) confirmed.push(r);
    return !r;
  });
  let uploaded = 0;
  const sending = ops.slice();
  if (sending.length) {
    const batch = { batchId: uid('bt'), device: meta.device, at: new Date().toISOString(), ops: sending.map(({ opId, coll, kind, item, base, orig }) => ({ opId, coll, kind, item, base, orig })) };
    const f = await d.create(meta.folderId, `iphone-${batch.batchId}.pf2`, await C.seal(key, batch));
    sent.push({ batchId: batch.batchId, fileId: f.id, at: batch.at, ops: sending });
    ops = ops.filter((o) => !sending.includes(o)); // changes made meanwhile stay queued
    uploaded = sending.length;
  }
  snap = fresh;
  meta.lastSync = new Date().toISOString();
  rebuild();
  await save();
  emit();
  return { confirmed, uploaded, waiting: sent.length, pcAt: snap.at };
}

/** Disconnects this iPhone: local data, key and Google account are forgotten. */
export async function forget() {
  snap = empty();
  ops = [];
  sent = [];
  key = null;
  meta = { ...meta, email: '', token: null, tokenExp: 0, folderId: null, folderName: '', keySalt: null, lastSync: null, syncAfterLogin: false };
  rebuild();
  await save();
  emit();
}

/** Forgets the key only (to type the password again). */
export async function forgetKey() { key = null; meta.keySalt = null; await save(); emit(); }
