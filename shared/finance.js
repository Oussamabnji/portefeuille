// Pure computations on top of the data store.
import { get, category, SELF_ID } from './state.js';
import { round2, sum, monthKey, today, addMonths, addDays, startOfMonth, endOfMonth, daysInMonth, merchantKey, diffDays } from './utils.js';

export const TYPE_LABELS = {
  income: 'Revenu',
  expense: 'Dépense',
  savings: 'Épargne',
  transfer: 'Virement interne',
  invest: 'Investissement',
  debt: 'Dette / prêt',
  adjust: 'Ajustement'
};

/** Only these two types are revenue and spending; the others move or correct money you own. */
export const FLOW_TYPES = ['income', 'expense'];
export const MOVE_TYPES = ['transfer', 'savings', 'invest', 'debt', 'adjust'];
export const MOVE_LABELS = { transfer: 'Virements internes', savings: 'Épargne', invest: 'Investissements', debt: 'Dettes & prêts', adjust: 'Ajustements' };

export const ACCOUNT_TYPES = {
  courant: 'Compte courant',
  carte: 'Carte / compte',
  epargne: 'Épargne',
  especes: 'Espèces',
  enveloppe: 'Enveloppe',
  autre: 'Autre'
};

export const ASSET_KINDS = { action: 'Action', opcvm: 'OPCVM', forex: 'Forex / CFD', crypto: 'Crypto', etf: 'ETF', obligation: 'Obligation', autre: 'Autre' };

export const txType = (tx) => category(tx.categoryId)?.type || (tx.amount < 0 ? 'expense' : 'income');
export const txCat = (tx) => category(tx.categoryId);

const inRange = (d, from, to) => (!from || d >= from) && (!to || d <= to);

export function transactions({ from, to, accountIds, types } = {}) {
  return get().transactions.filter((t) =>
    inRange(t.date, from, to) &&
    (!accountIds || accountIds.includes(t.accountId)) &&
    (!types || types.includes(txType(t))));
}

export const activeAccounts = () => get().accounts.filter((a) => !a.archived);

export function balances(asOf) {
  const m = new Map(get().accounts.map((a) => [a.id, 0]));
  for (const t of get().transactions) {
    if (asOf && t.date > asOf) continue;
    m.set(t.accountId, (m.get(t.accountId) || 0) + t.amount);
  }
  for (const [k, v] of m) m.set(k, round2(v));
  return m;
}

export function totalBalance(asOf, accountIds) {
  let s = 0;
  for (const t of get().transactions) {
    if (asOf && t.date > asOf) continue;
    if (accountIds && !accountIds.includes(t.accountId)) continue;
    s += t.amount;
  }
  return round2(s);
}

/** Daily closing balance between two dates (inclusive). */
export function balanceSeries(from, to, accountIds) {
  let base = 0;
  const byDay = new Map();
  for (const t of get().transactions) {
    if (accountIds && !accountIds.includes(t.accountId)) continue;
    if (t.date < from) base += t.amount;
    else if (t.date <= to) byDay.set(t.date, (byDay.get(t.date) || 0) + t.amount);
  }
  const out = [];
  for (let d = from, v = base; d <= to; d = addDays(d, 1)) {
    v += byDay.get(d) || 0;
    out.push({ date: d, value: round2(v) });
  }
  return out;
}

/** Money spent (positive number) on real expenses. */
export const spending = (from, to, accountIds) =>
  round2(-sum(transactions({ from, to, accountIds, types: ['expense'] }), (t) => t.amount));

export const income = (from, to) => round2(sum(transactions({ from, to, types: ['income'] }), (t) => t.amount));

export function monthlyFlows(months) {
  const idx = new Map(months.map((m, i) => [m, i]));
  const rows = months.map((m) => ({ month: m, income: 0, expense: 0, savings: 0, invest: 0, debt: 0, kept: 0 }));
  for (const t of get().transactions) {
    const i = idx.get(monthKey(t.date));
    if (i === undefined) continue;
    const type = txType(t);
    if (type === 'income') rows[i].income += t.amount;
    else if (type === 'expense') rows[i].expense -= t.amount;
    else if (type === 'savings') rows[i].savings += t.amount;
    else if (type === 'invest') rows[i].invest -= t.amount;
    else if (type === 'debt') rows[i].debt += t.amount;
  }
  for (const r of rows) {
    for (const k of ['income', 'expense', 'savings', 'invest', 'debt']) r[k] = round2(r[k]);
    r.kept = round2(r.income - r.expense);
    r.rate = r.income > 0 ? (r.kept / r.income) * 100 : null;
  }
  return rows;
}

export function spendingByCategory(from, to, accountIds) {
  const groups = new Map();
  for (const t of transactions({ from, to, accountIds, types: ['expense'] })) {
    const c = txCat(t);
    const name = c?.name || 'Sans catégorie';
    if (!groups.has(name)) groups.set(name, { name, total: 0, count: 0, subs: new Map(), need: 0, want: 0 });
    const g = groups.get(name);
    g.total -= t.amount;
    g.count++;
    const sub = c?.sub || '—';
    g.subs.set(sub, (g.subs.get(sub) || 0) - t.amount);
    if (c?.nature === 'need') g.need -= t.amount; else g.want -= t.amount;
  }
  return [...groups.values()]
    .map((g) => ({ ...g, total: round2(g.total), subs: [...g.subs].map(([sub, v]) => ({ sub, total: round2(v) })).sort((a, b) => b.total - a.total) }))
    .filter((g) => Math.abs(g.total) > 0.004)
    .sort((a, b) => b.total - a.total);
}

export function needsWants(from, to) {
  let need = 0, want = 0;
  for (const t of transactions({ from, to, types: ['expense'] })) {
    if (txCat(t)?.nature === 'need') need -= t.amount; else want -= t.amount;
  }
  return { need: round2(need), want: round2(want) };
}

export function spendingByDay(from, to) {
  const m = new Map();
  for (const t of transactions({ from, to, types: ['expense'] })) m.set(t.date, (m.get(t.date) || 0) - t.amount);
  return m;
}

export function merchants(from, to, types = ['expense']) {
  const groups = new Map();
  for (const t of transactions({ from, to, types })) {
    const key = merchantKey(t.description) || '(sans libellé)';
    if (!groups.has(key)) groups.set(key, { key, labels: new Map(), count: 0, total: 0, last: t.date, cats: new Map() });
    const g = groups.get(key);
    g.count++;
    g.total -= t.amount;
    if (t.date > g.last) g.last = t.date;
    g.labels.set(t.description, (g.labels.get(t.description) || 0) + 1);
    const c = txCat(t)?.name || '—';
    g.cats.set(c, (g.cats.get(c) || 0) + 1);
  }
  return [...groups.values()].map((g) => ({
    key: g.key,
    label: [...g.labels].sort((a, b) => b[1] - a[1])[0][0],
    count: g.count,
    total: round2(g.total),
    avg: round2(g.total / g.count),
    last: g.last,
    category: [...g.cats].sort((a, b) => b[1] - a[1])[0][0]
  })).sort((a, b) => b.total - a.total);
}

/**
 * Recurring operations (subscriptions, salary…): same label seen in ≥3 of the last
 * 6 months including at least one of the last 2. Returns the predicted next occurrence.
 */
export function recurring() {
  const t0 = today();
  const from = startOfMonth(addMonths(t0, -6));
  const groups = new Map();
  for (const t of transactions({ from, to: t0, types: ['expense', 'income'] })) {
    const key = `${txType(t)}|${merchantKey(t.description)}`;
    if (!merchantKey(t.description)) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  const curMonth = monthKey(t0);
  const recent = [monthKey(addMonths(t0, -1)), curMonth];
  const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  const out = [];
  for (const [key, txs] of groups) {
    const months = new Set(txs.map((t) => monthKey(t.date)));
    if (months.size < 3 || !recent.some((m) => months.has(m))) continue;
    // Skip labels that occur many times a month (e.g. "Ticket de train", "Retrait").
    if (txs.length > months.size * 1.5) continue;
    const day = median(txs.map((t) => Number(t.date.slice(8))));
    const amount = round2(median(txs.slice(-3).map((t) => t.amount)));
    let next;
    if (months.has(curMonth)) {
      const nm = addMonths(startOfMonth(t0), 1);
      next = `${nm.slice(0, 8)}${String(Math.min(day, daysInMonth(nm))).padStart(2, '0')}`;
    } else {
      const d = `${curMonth}-${String(Math.min(day, daysInMonth(t0))).padStart(2, '0')}`;
      next = d < t0 ? t0 : d;
    }
    const last = txs[txs.length - 1];
    out.push({ key, type: key.split('|')[0], label: last.description, amount, day, next, inDays: diffDays(t0, next), accountId: last.accountId, categoryId: last.categoryId, months: months.size });
  }
  return out.sort((a, b) => (a.next < b.next ? -1 : 1));
}

// ---------- portfolio ----------
/** Fund followed for its VL (with a known value), if the asset is linked to one. */
export function fundOf(a) {
  const f = a?.fundId ? (get().funds || []).find((x) => x.id === a.fundId) : null;
  return f && f.nav > 0 ? f : null;
}

/**
 * Value of one unit of position quantity. A linked OPCVM is valued with its VL: directly when
 * the orders are in parts (valuation 'unit'), or as parts × VL spread over the invested amounts
 * when the orders were recorded as amounts at price 1 (valuation 'total').
 */
export function assetPrice(a, qty) {
  const f = fundOf(a);
  if (f) {
    if (a.valuation !== 'total') return f.nav;
    if (a.units > 0 && qty > 0) return (a.units * f.nav) / qty;
  }
  return a.price;
}

/** Parts held in a linked OPCVM (null when unknown). */
export function fundUnits(a, qty) {
  if (a.valuation !== 'total') return qty;
  return a.units > 0 ? a.units : null;
}

/**
 * Positions. With `member`, only that member's share of each order counts (see shareTrades):
 * quantities, costs, fees and results are theirs; prices stay those of the whole position.
 */
export function positions({ member = null } = {}) {
  const { assets } = get();
  const trades = member ? shareTrades(member) : get().trades;
  // An OPCVM recorded as amounts is valued from the parts of the whole position.
  const fullQty = member ? new Map(positions().map((p) => [p.asset.id, p.qty])) : null;
  const res = assets.map((a) => ({ asset: a, qty: 0, cost: 0, invested: 0, realized: 0, dividends: 0, fees: 0, trades: 0, first: null }));
  const byId = new Map(res.map((r) => [r.asset.id, r]));
  const sorted = [...trades].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
  for (const t of sorted) {
    const p = byId.get(t.assetId);
    if (!p) continue;
    p.trades++;
    p.fees += t.fees || 0;
    if (!p.first) p.first = t.date;
    if (t.side === 'buy') {
      p.cost += t.qty * t.price + (t.fees || 0);
      p.invested += t.qty * t.price + (t.fees || 0);
      p.qty += t.qty;
    } else if (t.side === 'sell') {
      const q = Math.min(t.qty, p.qty);
      const avg = p.qty > 0 ? p.cost / p.qty : 0;
      p.realized += q * t.price - (t.fees || 0) - q * avg;
      p.cost -= q * avg;
      p.qty -= q;
    } else if (t.side === 'dividend') {
      p.dividends += t.qty * t.price - (t.fees || 0);
    }
  }
  for (const p of res) {
    p.qty = Math.abs(p.qty) < 1e-9 ? 0 : p.qty;
    p.cost = p.qty === 0 ? 0 : round2(p.cost);
    p.avg = p.qty ? p.cost / p.qty : 0;
    const fund = fundOf(p.asset);
    const whole = fullQty ? fullQty.get(p.asset.id) || 0 : p.qty;
    const price = assetPrice(p.asset, whole || p.qty) ?? p.avg;
    p.price = price;
    p.fund = fund;
    const units = fund ? fundUnits(p.asset, whole || p.qty) : null;
    p.units = units !== null && whole > 0 && fullQty ? (units * p.qty) / whole : units;
    p.priceDate = fund ? fund.navDate : p.asset.priceDate;
    p.value = round2(p.qty * price);
    p.unrealized = round2(p.value - p.cost);
    p.unrealizedPct = p.cost ? (p.unrealized / p.cost) * 100 : 0;
    p.realized = round2(p.realized + p.dividends);
    p.open = p.qty > 0;
  }
  return res;
}

export function portfolioTotals(pos = positions()) {
  const open = pos.filter((p) => p.open);
  const value = round2(sum(open, (p) => p.value));
  const cost = round2(sum(open, (p) => p.cost));
  const realized = round2(sum(pos, (p) => p.realized));
  const unrealized = round2(value - cost);
  return { value, cost, realized, unrealized, unrealizedPct: cost ? (unrealized / cost) * 100 : 0, total: round2(realized + unrealized), fees: round2(sum(pos, (p) => p.fees)) };
}

/**
 * Month by month: capital still engaged in open positions (cost basis) and the
 * cumulative realised gain, using the same average-cost method as positions().
 */
export function capitalSeries(months, { member = SELF_ID } = {}) {
  const trades = [...(member ? shareTrades(member) : get().trades)].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const st = new Map();
  let i = 0, realized = 0;
  return months.map((m) => {
    while (i < trades.length && monthKey(trades[i].date) <= m) {
      const t = trades[i++];
      const p = st.get(t.assetId) || { qty: 0, cost: 0 };
      if (t.side === 'buy') { p.cost += t.qty * t.price + (t.fees || 0); p.qty += t.qty; }
      else if (t.side === 'sell') {
        const q = Math.min(t.qty, p.qty);
        const avg = p.qty ? p.cost / p.qty : 0;
        realized += q * t.price - (t.fees || 0) - q * avg;
        p.cost -= q * avg; p.qty -= q;
      } else if (t.side === 'dividend') realized += t.qty * t.price - (t.fees || 0);
      st.set(t.assetId, p);
    }
    let cost = 0;
    for (const p of st.values()) if (p.qty > 1e-9) cost += p.cost;
    return { month: m, cost: round2(cost), realized: round2(realized) };
  });
}

// ---------- members (co-investors) ----------
/** Normalised allocation of a trade: [{ memberId, pct }] summing to 100 (default: 100 % me). */
export function allocOf(t) {
  const a = (t.alloc || []).filter((x) => x.pct > 0 && x.memberId);
  if (!a.length) return [{ memberId: SELF_ID, pct: 100 }];
  const tot = sum(a, (x) => x.pct);
  return a.map((x) => ({ memberId: x.memberId, pct: (x.pct * 100) / tot }));
}

/**
 * Replays every trade per member. Buys are split with the trade's allocation; sells and
 * dividends follow the explicit allocation if any, otherwise each member's share of the
 * position at that time. Average-cost method, like positions().
 */
export function memberLedger() {
  const trades = [...get().trades].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const hold = new Map(); // assetId -> Map(memberId -> { qty, cost })
  const stats = new Map();
  const events = [];
  const st = (m) => {
    if (!stats.has(m)) stats.set(m, { memberId: m, contributed: 0, withdrawn: 0, realized: 0, dividends: 0, fees: 0, trades: 0 });
    return stats.get(m);
  };
  for (const t of trades) {
    if (!hold.has(t.assetId)) hold.set(t.assetId, new Map());
    const h = hold.get(t.assetId);
    const pos = (m) => { if (!h.has(m)) h.set(m, { qty: 0, cost: 0 }); return h.get(m); };
    const fees = t.fees || 0;
    let shares;
    if (t.side === 'buy' || (t.alloc && t.alloc.length)) shares = allocOf(t).map((a) => [a.memberId, a.pct / 100]);
    else {
      const total = sum([...h.values()], (p) => p.qty);
      shares = total > 1e-9 ? [...h].filter(([, p]) => p.qty > 1e-9).map(([m, p]) => [m, p.qty / total]) : [[SELF_ID, 1]];
    }
    for (const [m, share] of shares) {
      const s = st(m);
      const p = pos(m);
      s.trades++;
      s.fees += fees * share;
      if (t.side === 'buy') {
        const q = t.qty * share;
        const c = (t.qty * t.price + fees) * share;
        p.qty += q; p.cost += c; s.contributed += c;
        events.push({ trade: t, memberId: m, share, qty: q, amount: -c, realized: 0 });
      } else if (t.side === 'sell') {
        const q = Math.min(t.qty * share, p.qty);
        const avg = p.qty > 1e-9 ? p.cost / p.qty : 0;
        const proceeds = (t.qty * t.price - fees) * share;
        const realized = proceeds - q * avg;
        p.cost -= q * avg; p.qty -= q;
        s.withdrawn += proceeds; s.realized += realized;
        events.push({ trade: t, memberId: m, share, qty: q, amount: proceeds, realized });
      } else if (t.side === 'dividend') {
        const amount = (t.qty * t.price - fees) * share;
        s.withdrawn += amount; s.realized += amount; s.dividends += amount;
        events.push({ trade: t, memberId: m, share, qty: 0, amount, realized: amount });
      }
    }
  }
  const assets = new Map(get().assets.map((a) => [a.id, a]));
  const rows = [...stats.values()].map((s) => {
    let value = 0, cost = 0;
    const holdings = [];
    for (const [assetId, h] of hold) {
      const p = h.get(s.memberId);
      if (!p || p.qty <= 1e-9) continue;
      const a = assets.get(assetId);
      const all = sum([...h.values()], (x) => Math.max(0, x.qty));
      const price = (a ? assetPrice(a, all) : null) ?? (p.qty ? p.cost / p.qty : 0);
      const v = p.qty * price;
      value += v; cost += p.cost;
      holdings.push({ asset: a, qty: p.qty, cost: round2(p.cost), value: round2(v), unrealized: round2(v - p.cost) });
    }
    const unrealized = value - cost;
    const total = s.realized + unrealized;
    return {
      ...s,
      contributed: round2(s.contributed), withdrawn: round2(s.withdrawn), realized: round2(s.realized), dividends: round2(s.dividends), fees: round2(s.fees),
      value: round2(value), cost: round2(cost), unrealized: round2(unrealized), total: round2(total),
      roi: s.contributed ? (total / s.contributed) * 100 : 0,
      holdings: holdings.sort((a, b) => b.value - a.value)
    };
  }).sort((a, b) => (a.memberId === SELF_ID ? -1 : b.memberId === SELF_ID ? 1 : b.contributed - a.contributed));
  return { rows, events };
}

/**
 * The orders as one member lived them: each order scaled to that member's share (buys by their
 * allocation; sells and dividends by their explicit allocation, or by the member's part of the
 * position at the time). Prices are unchanged, quantities and fees are the member's.
 */
export function shareTrades(memberId = SELF_ID) {
  return memberLedger().events
    .filter((e) => e.memberId === memberId && (e.trade.side === 'dividend' || e.qty > 1e-12))
    .map((e) => ({ ...e.trade, qty: e.trade.side === 'dividend' ? e.trade.qty * e.share : e.qty, fees: (e.trade.fees || 0) * e.share }));
}

/** True when at least one order is shared with another member. */
export const hasCoInvestors = () => get().trades.some((t) => allocOf(t).some((a) => a.memberId !== SELF_ID));

// ---------- debts ----------
export function debtStatus() {
  const { lenders, loans, repayments, purchases } = get();
  const rows = lenders.map((l) => {
    const ls = loans.filter((x) => x.lenderId === l.id);
    const rs = repayments.filter((r) => r.lenderId === l.id);
    const borrowed = round2(sum(ls, (x) => x.amount));
    const repaid = round2(sum(rs, (r) => r.amount));
    const dates = [...ls, ...rs].map((x) => x.date).filter(Boolean).sort();
    return {
      lender: l, loans: ls, repayments: rs, borrowed, repaid, remaining: round2(borrowed - repaid),
      pct: borrowed ? Math.min(100, (repaid / borrowed) * 100) : 0,
      first: dates[0] || null, last: dates[dates.length - 1] || null
    };
  });
  const borrowed = round2(sum(loans, (x) => x.amount));
  const repaid = round2(sum(repayments, (r) => r.amount));
  const purchaseRows = purchases.map((p) => {
    const financed = round2(sum(loans.filter((x) => x.purchaseId === p.id), (x) => x.amount));
    return { purchase: p, financed, own: round2(p.amount - financed), pct: p.amount ? Math.min(100, (financed / p.amount) * 100) : 0 };
  });
  return {
    rows, purchases: purchaseRows, borrowed, total: borrowed, repaid, remaining: round2(borrowed - repaid),
    pct: borrowed ? (repaid / borrowed) * 100 : 0,
    purchasesTotal: round2(sum(purchases, (p) => p.amount)),
    undated: loans.filter((x) => !x.date).length + repayments.filter((r) => !r.date).length
  };
}

/** Chronological journal of loans received (+) and repayments (−). */
export function debtJournal() {
  const { loans, repayments } = get();
  return [
    ...loans.map((x) => ({ kind: 'loan', item: x, date: x.date, lenderId: x.lenderId, amount: x.amount })),
    ...repayments.map((r) => ({ kind: 'repayment', item: r, date: r.date, lenderId: r.lenderId, amount: -r.amount }))
  ].sort((a, b) => ((a.date || '') < (b.date || '') ? 1 : (a.date || '') > (b.date || '') ? -1 : 0));
}

/**
 * Your share of the results of each sell and dividend (realized gains, minus losses) that can
 * repay a debt by compensation: money held for you by the person the orders went through, which
 * never reached your accounts. `members` = how many people shared the order (3 = a third each).
 * `used` = what compensations already took from it (`exclude`: a compensation being edited).
 * A compensation is a repayment with `offset: { kind: 'gains', trades: [{ id, amount }] }`.
 */
export function offsetGains({ exclude = null } = {}) {
  const { events } = memberLedger();
  const byTrade = new Map();
  for (const e of events) {
    if (e.trade.side === 'buy') continue;
    if (!byTrade.has(e.trade.id)) byTrade.set(e.trade.id, { trade: e.trade, members: new Set(), mine: null });
    const g = byTrade.get(e.trade.id);
    if (e.share > 1e-9) g.members.add(e.memberId);
    if (e.memberId === SELF_ID) g.mine = e;
  }
  const used = new Map();
  for (const r of get().repayments) {
    if (r.id === exclude || r.offset?.kind !== 'gains') continue;
    for (const x of r.offset.trades || []) used.set(x.id, (used.get(x.id) || 0) + (x.amount || 0));
  }
  const rows = [...byTrade.values()].filter((g) => g.mine).map((g) => {
    const realized = round2(g.mine.realized);
    const u = round2(used.get(g.trade.id) || 0);
    return { trade: g.trade, members: g.members.size, share: g.mine.share, realized, used: u, available: round2(realized - u) };
  }).sort((a, b) => (a.trade.date < b.trade.date ? 1 : -1));
  return { rows, used: round2(sum(rows, (r) => r.used)), available: round2(sum(rows, (r) => r.available)) };
}

/** Month by month cumulative borrowed / repaid. Undated movements count from the first month. */
export function debtTimeline() {
  const j = debtJournal();
  const dated = j.filter((e) => e.date).map((e) => e.date).sort();
  const t0 = today();
  const first = monthKey(dated[0] || t0);
  const months = [];
  for (let k = first; k <= monthKey(t0); k = monthKey(addMonths(`${k}-01`, 1))) months.push(k);
  return months.map((m) => {
    const upto = j.filter((e) => !e.date || monthKey(e.date) <= m);
    const borrowed = sum(upto.filter((e) => e.kind === 'loan'), (e) => e.amount);
    const repaid = -sum(upto.filter((e) => e.kind === 'repayment'), (e) => e.amount);
    return { month: m, borrowed: round2(borrowed), repaid: round2(repaid), remaining: round2(borrowed - repaid) };
  });
}

// ---------- budgets ----------
const monthSpent = (month) => new Map(spendingByCategory(`${month}-01`, endOfMonth(`${month}-01`)).map((g) => [g.name, g.total]));

/**
 * Budgets of a month. A budget with `rollover` carries what was left (or overspent) in the
 * previous months, since `since`, into the amount available this month.
 */
export function budgetStatus(month) {
  const spent = monthSpent(month);
  const cache = new Map();
  const spentIn = (m) => { if (!cache.has(m)) cache.set(m, monthSpent(m)); return cache.get(m); };
  return get().budgets.map((b) => {
    const s = spent.get(b.category) || 0;
    let carry = 0;
    if (b.rollover && b.since && b.since < month) {
      for (let m = b.since, n = 0; m < month && n < 60; m = monthKey(addMonths(`${m}-01`, 1)), n++) carry += b.amount - (spentIn(m).get(b.category) || 0);
    }
    carry = round2(carry);
    const available = round2(b.amount + carry);
    return { budget: b, spent: s, carry, available, left: round2(available - s), pct: available > 0 ? (s / available) * 100 : s > 0 ? 999 : 0 };
  }).sort((x, y) => y.pct - x.pct);
}

export const expenseCategoryNames = () =>
  [...new Set(get().categories.filter((c) => c.type === 'expense').map((c) => c.name))].sort((a, b) => a.localeCompare(b, 'fr'));

/** Amount that can still be spent per day this month according to budgets. */
export function safeToSpend() {
  const t0 = today();
  const daysLeft = daysInMonth(t0) - Number(t0.slice(8)) + 1;
  const bills = recurring().filter((r) => r.type === 'expense' && monthKey(r.next) === monthKey(t0));
  const billsTotal = round2(-sum(bills, (b) => b.amount));
  const budgets = get().budgets;
  if (!budgets.length) return { perDay: null, bills: billsTotal, billsCount: bills.length, daysLeft };
  const totalBudget = sum(budgetStatus(monthKey(t0)), (b) => b.available);
  const spent = spending(startOfMonth(t0), t0);
  const perDay = Math.max(0, (totalBudget - spent - billsTotal) / daysLeft);
  return { perDay: round2(perDay), bills: billsTotal, billsCount: bills.length, daysLeft, totalBudget, spent };
}

// ---------- monthly statement: balance brought forward → movements → balance carried forward ----------
/**
 * What happened in a month, starting from the balance brought forward from the previous one.
 * The opening balance is money already owned: it is never revenue. Internal transfers, savings,
 * investments and debts move money without being revenue or spending either.
 *   closing = opening + income − expense + moves
 */
export function monthStatement(month, accountIds = null) {
  const from = `${month}-01`;
  const to = endOfMonth(from);
  const s = { month, from, to, opening: 0, income: 0, expense: 0, moves: { transfer: 0, savings: 0, invest: 0, debt: 0, adjust: 0 }, ins: {}, outs: {}, count: 0 };
  for (const k of MOVE_TYPES) { s.ins[k] = 0; s.outs[k] = 0; }
  for (const t of get().transactions) {
    if (accountIds && !accountIds.includes(t.accountId)) continue;
    if (t.date < from) { s.opening += t.amount; continue; }
    if (t.date > to) continue;
    s.count++;
    const type = txType(t);
    if (type === 'income') s.income += t.amount;
    else if (type === 'expense') s.expense -= t.amount;
    else {
      s.moves[type] = (s.moves[type] || 0) + t.amount;
      if (t.amount >= 0) s.ins[type] = (s.ins[type] || 0) + t.amount; else s.outs[type] = (s.outs[type] || 0) - t.amount;
    }
  }
  s.opening = round2(s.opening);
  s.income = round2(s.income);
  s.expense = round2(s.expense);
  for (const k of Object.keys(s.moves)) { s.moves[k] = round2(s.moves[k]); s.ins[k] = round2(s.ins[k] || 0); s.outs[k] = round2(s.outs[k] || 0); }
  // Transfers and savings move money between your own accounts: over all of them they cancel
  // out. What is left (`internal`) is a transfer whose other side is missing or untracked.
  s.internal = round2(s.moves.transfer + s.moves.savings);
  s.movesNet = round2(sum(Object.values(s.moves)));
  s.result = round2(s.income - s.expense);
  s.available = round2(s.opening + s.income);
  s.net = round2(s.result + s.movesNet);
  s.closing = round2(s.opening + s.net);
  s.rate = s.income > 0 ? (s.result / s.income) * 100 : null;
  return s;
}

/**
 * The lines between the opening and the closing balance, other than income and expenses, as
 * they should be read. Over several accounts, transfers and savings between them are not lines:
 * the money is still yours, it only changed account. Only an unmatched remainder is shown.
 * Over one account, money sent to or received from your other accounts is shown both ways.
 * Debt repayments leave your accounts for good, like spending; loans received come in.
 * Each line: { key, label, value (signed), kind: 'move' | 'gap' | 'debt' | 'invest' | 'adjust' }.
 */
export function statementLines(s, { single = false } = {}) {
  const lines = [];
  const add = (key, label, value, kind) => { if (Math.abs(value) > 0.004) lines.push({ key, label, value: round2(value), kind }); };
  if (single) {
    add('received', 'Reçu de tes comptes', s.ins.transfer + s.ins.savings, 'move');
    add('sent', 'Envoyé vers tes comptes', -(s.outs.transfer + s.outs.savings), 'move');
  } else {
    add('gap', s.internal < 0 ? 'Virements sans arrivée' : 'Virements sans départ', s.internal, 'gap');
  }
  add('repaid', 'Remboursements', -s.outs.debt, 'debt');
  add('borrowed', 'Prêts reçus', s.ins.debt, 'debt');
  add('invest', s.moves.invest < 0 ? 'Placé en bourse' : 'Retiré de la bourse', s.moves.invest, 'invest');
  add('adjust', 'Ajustements', s.moves.adjust, 'adjust');
  return lines;
}

/** The same statement account by account (transfers show where money went between accounts). */
export function monthByAccount(month) {
  return get().accounts.map((a) => ({ account: a, ...monthStatement(month, [a.id]) }))
    .filter((r) => !r.account.archived || r.count || Math.abs(r.opening) > 0.004);
}

/** Opening → closing chain over several months (each closing is the next opening). */
export const carryChain = (months, accountIds = null) => months.map((m) => monthStatement(m, accountIds));

// ---------- net worth ----------
/** What you own (accounts + portfolio) minus what you owe, today. */
export function netWorth() {
  const bal = balances();
  const cash = round2(sum(activeAccounts(), (a) => bal.get(a.id) || 0));
  // Only your share of the portfolio is yours (orders shared with members are split).
  const pf = portfolioTotals(positions({ member: SELF_ID }));
  const debts = debtStatus().remaining;
  return { cash, portfolio: pf.value, debts, net: round2(cash + pf.value - debts), invested: pf.cost };
}

/**
 * Month-end net worth. Past portfolio values come from the recorded daily values when there
 * is one for the month, otherwise from the capital still invested (cost basis).
 */
export function netWorthSeries(months) {
  const d = get();
  const cap = capitalSeries(months);
  const debt = new Map(debtTimeline().map((r) => [r.month, r.remaining]));
  const debtMonths = [...debt.keys()].sort();
  const hist = new Map();
  for (const h of [...(d.pfHistory || [])].sort((x, y) => (x.date < y.date ? -1 : 1))) hist.set(monthKey(h.date), h.value);
  const cur = monthKey(today());
  const nowValue = portfolioTotals(positions({ member: SELF_ID })).value;
  return months.map((m, i) => {
    const end = m === cur ? today() : endOfMonth(`${m}-01`);
    const cash = totalBalance(end);
    const portfolio = m === cur ? nowValue : hist.has(m) ? hist.get(m) : cap[i].cost;
    const debts = debt.has(m) ? debt.get(m) : !debtMonths.length || m < debtMonths[0] ? 0 : debt.get(debtMonths[debtMonths.length - 1]);
    return { month: m, cash, portfolio: round2(portfolio), debts: round2(debts), net: round2(cash + portfolio - debts), estimated: m !== cur && !hist.has(m) };
  });
}

// ---------- savings goals ----------
/** Progress of each goal: money in its linked accounts (envelopes) plus what was set aside by hand. */
export function goalStatus() {
  const bal = balances();
  const t0 = today();
  return (get().goals || []).map((g) => {
    const linked = round2(sum(g.accountIds || [], (id) => bal.get(id) || 0));
    const current = round2(linked + (Number(g.saved) || 0));
    const left = round2(Math.max(0, g.target - current));
    const pct = g.target > 0 ? Math.min(100, (current / g.target) * 100) : 0;
    let monthly = null;
    let monthsLeft = null;
    if (g.deadline && left > 0) {
      monthsLeft = Math.max(1, (Number(g.deadline.slice(0, 4)) - Number(t0.slice(0, 4))) * 12 + Number(g.deadline.slice(5, 7)) - Number(t0.slice(5, 7)) + 1);
      monthly = round2(left / monthsLeft);
    }
    return { goal: g, current, linked, left, pct, monthly, monthsLeft, late: !!g.deadline && g.deadline < t0 && left > 0, reached: left <= 0 };
  });
}

// ---------- transfers ----------
/** The other side of an internal transfer (same transferId), if it is linked. */
export const transferPeer = (t) => (t && t.transferId ? get().transactions.find((x) => x.transferId === t.transferId && x.id !== t.id) || null : null);
/** Transfer operations whose other side is not linked (other account not tracked, or to pair). */
export const unpairedTransfers = () => get().transactions.filter((t) => txType(t) === 'transfer' && !transferPeer(t));
