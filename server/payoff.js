// ─── Payoff + P&L routes ───────────────────────────────────────────────────────
// Mounted at /api by server/index.js AFTER requireAuth, so every handler has
// req.supabase (RLS-scoped client) and req.userId.
//
//   GET  /api/payoff/rules                       list allocation rules
//   POST /api/payoff/rules                       { pattern, bucket, card_id? } upsert
//   DELETE /api/payoff/rules/:id
//   GET  /api/payoff/:card_id?start=&end=        statement window, transactions w/ allocations, transfers and what the bank already shows
//   GET  /api/payoff/:card_id/statements         the last six statements, for the history bars
//   POST /api/reconcile                          tick off bills and repayments the bank already shows
//   POST /api/payoff/allocate                    { plaid_transaction_id, bucket, save_rule?, card_id? }
//   POST /api/payoff/complete                    { card_id, period_start, period_end, due_date, statement_amount, allocations, transfers }
//   GET  /api/pnl?month=YYYY-MM                  household income statement for a calendar month
//
// Money never moves. These endpoints only compute what to move and record what you did.

import { Router } from 'express';
import { monthly } from '../src/flow.js';
import { spotPay, answer } from './pay.js';
import { spotAcross, spotPayment, explainRise, reconcile, transferTypes, oweUsed } from './reconcile.js';

const router = Router();

export const BUCKETS = ['give', 'save', 'live', 'person1', 'person2', 'marriage_starter', 'venmo', 'reimbursed'];
// 'venmo' = someone is paying this back on Venmo; that cash covers it. Never learned as a rule.
// 'reimbursed' = a work/expense reimbursement came in with the paycheck and the payday split
// spread it across buckets, so the charge is paid back from Give/Save/Live in those same percentages.
export const NO_RULE_BUCKETS = ['venmo', 'reimbursed'];
// Buckets that take days to move money out of (brokerage cash). A transfer from one of these can
// be "fronted": Save pays the paying account today, and the slow bucket reimburses Save later.
export const SLOW_SOURCES = ['marriage_starter'];
export const FRONT_FROM = 'save';

// Turn the plain transfer list into the routed plan: fronted transfers become two legs.
export function routeTransfers(transfers, frontFrom) {
  if (!frontFrom) return { plan: transfers.map(t => ({ ...t, kind: 'transfer' })), reimbursements: [] };
  const plan = [], reimbursements = [];
  for (const t of transfers) {
    if (SLOW_SOURCES.includes(t.from) && t.from !== frontFrom) {
      plan.push({ from: frontFrom, to: t.to, amount: t.amount, kind: 'front', fronted_for: t.from });
      reimbursements.push({ from: t.from, to: frontFrom, amount: t.amount, kind: 'reimbursement', status: 'pending' });
    } else plan.push({ ...t, kind: 'transfer' });
  }
  return { plan, reimbursements };
}

// Plaid detailed categories that are internal money movement, not income or spending.
const INTERNAL_DETAILED = new Set([
  'TRANSFER_IN_ACCOUNT_TRANSFER',
  'TRANSFER_OUT_ACCOUNT_TRANSFER',
  'TRANSFER_IN_SAVINGS',
  'TRANSFER_OUT_SAVINGS',
  'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
  'TRANSFER_IN_INVESTMENT_AND_RETIREMENT_FUNDS',
  'TRANSFER_OUT_INVESTMENT_AND_RETIREMENT_FUNDS',
]);

// ─── Date helpers (all YYYY-MM-DD strings, no timezone games) ────────────────
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const parse = s => new Date(`${s}T00:00:00Z`);
const addDays = (s, n) => { const d = parse(s); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const daysInMonth = (y, m0) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
// Date in (year, month0) on `day`, clamped to month length (so "31" works in Feb).
const onDay = (y, m0, day) => ymd(new Date(Date.UTC(y, m0, Math.min(day, daysInMonth(y, m0)))));
// 'Today' in the household's timezone, not the server's (Vercel runs in UTC).
const TZ = process.env.HOUSEHOLD_TZ || 'America/New_York';
export const todayLocal = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });

// Most recent occurrence of `day` on or before `today`.
function lastOccurrence(today, day) {
  const t = parse(today);
  let y = t.getUTCFullYear(), m = t.getUTCMonth();
  let candidate = onDay(y, m, day);
  if (candidate > today) { m -= 1; if (m < 0) { m = 11; y -= 1; } candidate = onDay(y, m, day); }
  return candidate;
}
// First occurrence of `day` strictly after `from`.
function nextOccurrence(from, day) {
  const f = parse(from);
  let y = f.getUTCFullYear(), m = f.getUTCMonth();
  let candidate = onDay(y, m, day);
  if (candidate <= from) { m += 1; if (m > 11) { m = 0; y += 1; } candidate = onDay(y, m, day); }
  return candidate;
}

// Statement window for a card given its close day. Returns { start, end, due }.
export function statementWindow(card, today = todayLocal()) {
  const closeDay = card.statement_close_day || 1;
  const end = lastOccurrence(today, closeDay);
  const prevEnd = lastOccurrence(addDays(end, -1), closeDay);
  const start = addDays(prevEnd, 1);
  const due = card.due_day ? nextOccurrence(end, card.due_day) : null;
  return { start, end, due };
}

// ─── Allocation ──────────────────────────────────────────────────────────────
const num = v => Math.round((Number(v) || 0) * 100) / 100;

// "Mat" learned on Mat's card means "personal", so it says nothing about the same shop on Mara's card.
const otherPerson = { person1: 'person2', person2: 'person1' };
function matchRule(txn, rules, cardId, payer) {
  const hay = `${txn.merchant_name || ''} ${txn.name || ''}`.toLowerCase();
  // Card-specific rules win over global ones; longer patterns win over shorter.
  const sorted = [...rules]
    .filter(r => r.card_id ? r.card_id === cardId : r.bucket !== otherPerson[payer] || !otherPerson[payer])
    .sort((a, b) => (b.card_id ? 1 : 0) - (a.card_id ? 1 : 0) || b.pattern.length - a.pattern.length || (b.confidence || 0) - (a.confidence || 0));
  return sorted.find(r => hay.includes(r.pattern.toLowerCase())) || null;
}

// How a charge gets its bucket, most certain first:
//   1. you picked it                          (manual)
//   2. you answered for this merchant before  (rule), unless your answers disagree with each other
//   3. your past picks for this kind of charge on this card nearly all agree (guess), small amounts only
//   4. otherwise it goes to the card's own payer and Flip asks you
const GUESS_MIN_VOTES = 3, GUESS_AGREEMENT = 0.8, GUESS_MAX_AMOUNT = 150;

export function allocateTransactions(txns, { rules, overrides, defaultBucket, cardId, votes = {} }) {
  return txns.map(t => {
    const override = overrides[t.plaid_transaction_id];
    if (override) return { ...t, bucket: override.bucket, source: 'manual', needs_review: false, note: override.note || null };
    const rule = matchRule(t, rules, cardId, defaultBucket);
    if (rule) return { ...t, bucket: rule.bucket, source: 'rule', rule_id: rule.id, rule_pattern: rule.pattern, needs_review: !rule.trusted };
    const tally = Object.entries(votes[`${cardId}|${pfc(t)?.detailed}`] || {}).sort((x, y) => y[1] - x[1]);
    const total = tally.reduce((s, [, n]) => s + n, 0);
    if (total >= GUESS_MIN_VOTES && tally[0][1] / total >= GUESS_AGREEMENT && Math.abs(Number(t.amount)) <= GUESS_MAX_AMOUNT)
      return { ...t, bucket: tally[0][0], source: 'guess', needs_review: false };
    return { ...t, bucket: defaultBucket, source: 'default', needs_review: true };
  });
}

// Reads every pick you have made and works out (a) how far each merchant rule agrees with
// them and (b) which bucket each kind of charge usually lands in, per card.
async function learn(supabase) {
  const must = ({ data, error }) => { if (error) throw new Error(error.message); return data || []; };
  const everyPick = async () => {   // the database hands out 1,000 rows at a time
    const all = [];
    for (let i = 0; ; i += 1000) {
      const page = await supabase.from('transaction_allocations').select('*').order('plaid_transaction_id').range(i, i + 999).then(must);
      all.push(...page); if (page.length < 1000) return all;
    }
  };
  const [rules, allocs] = await Promise.all([supabase.from('allocation_rules').select('*').then(must), everyPick()]);
  const overrides = Object.fromEntries(allocs.map(o => [o.plaid_transaction_id, o]));
  const picks = allocs.filter(x => !NO_RULE_BUCKETS.includes(x.bucket));
  const ids = picks.map(x => x.plaid_transaction_id), txn = {}, chunks = [];
  for (let i = 0; i < ids.length; i += 200) chunks.push(ids.slice(i, i + 200));
  (await Promise.all(chunks.map(c => supabase.from('transactions').select('plaid_transaction_id, merchant_name, name, app_account_type, personal_finance_category').in('plaid_transaction_id', c).then(must)))).flat()
    .forEach(t => { txn[t.plaid_transaction_id] = { ...t, hay: `${t.merchant_name || ''} ${t.name || ''}`.toLowerCase() }; });
  const votes = {};
  for (const x of picks) {
    const t = txn[x.plaid_transaction_id], detailed = t && pfc(t)?.detailed;
    if (!detailed) continue;
    const key = `${String(t.app_account_type).replace(/_total$/, '')}|${detailed}`;
    votes[key] = votes[key] || {}; votes[key][x.bucket] = (votes[key][x.bucket] || 0) + 1;
  }
  const judged = rules.map(r => {
    const same = picks.filter(x => x.bucket !== otherPerson[r.bucket] && (txn[x.plaid_transaction_id]?.hay || '').includes(r.pattern.toLowerCase()));
    const agree = same.filter(x => x.bucket === r.bucket).length;
    return { ...r, confidence: Math.max(1, agree), trusted: Math.max(1, agree) > same.length - agree };
  });
  return { rules: judged, votes, overrides };
}

// Sum by bucket, then turn that into the transfers needed into the paying account.
export function buildTransfers(allocated, payingBucket, split = {}) {
  const totals = {};
  for (const t of allocated) totals[t.bucket] = num((totals[t.bucket] || 0) + Number(t.amount));
  // Spread 'reimbursed' back over the buckets the payday split sent that money to.
  const sources = { ...totals };
  let reimbursedSplit = null;
  if (totals.reimbursed) {
    const r = totals.reimbursed;
    const g = num(r * (split.give ?? 0.2)), s = num(r * (split.save ?? 0.15)), l = num(r - g - s);
    delete sources.reimbursed;
    sources.give = num((sources.give || 0) + g); sources.save = num((sources.save || 0) + s); sources.live = num((sources.live || 0) + l);
    reimbursedSplit = { total: r, give: g, save: s, live: l, give_pct: split.give ?? 0.2, save_pct: split.save ?? 0.15 };
  }
  const transfers = Object.entries(sources)
    .filter(([b, amt]) => b !== payingBucket && amt > 0)
    .map(([b, amt]) => ({ from: b, to: payingBucket, amount: amt }))
    .sort((a, b) => b.amount - a.amount);
  const total = num(Object.values(totals).reduce((s, v) => s + v, 0));
  return { totals, transfers, total, reimbursedSplit };
}

// Several statements need the same rows. A reader fetches each thing once and hands it to all of them.
export const reader = () => { const got = new Map(); return (key, fetch) => { if (!got.has(key)) got.set(key, Promise.resolve(fetch())); return got.get(key); }; };

async function loadCard(supabase, cardId) {
  const { data } = await supabase.from('credit_cards').select('*').eq('card_id', cardId).maybeSingle();
  return data;
}

// Transactions for a card. app_account_type is the card_id for flexible mappings,
// or `${card_id}_total` for legacy rows.
function cardTxnQuery(supabase, cardId, start, end) {
  return supabase.from('transactions').select('*')
    .in('app_account_type', [cardId, `${cardId}_total`])
    .gte('date', start).lte('date', end)
    .order('date', { ascending: false });
}

// ─── Rules ───────────────────────────────────────────────────────────────────
router.get('/payoff/rules', async (req, res) => {
  const { data, error } = await req.supabase.from('allocation_rules').select('*').order('pattern');
  if (error) return res.status(500).json({ error: error.message });
  res.json({ rules: (await learn(req.supabase)).rules });
});

router.post('/payoff/rules', async (req, res) => {
  const { pattern, bucket, card_id = null } = req.body || {};
  if (!pattern || typeof pattern !== 'string' || pattern.trim().length < 2) return res.status(400).json({ error: 'pattern must be at least 2 characters' });
  if (!BUCKETS.includes(bucket)) return res.status(400).json({ error: `bucket must be one of ${BUCKETS.join(', ')}` });
  const { data, error } = await req.supabase.from('allocation_rules')
    .upsert({ user_id: req.userId, pattern: pattern.trim(), bucket, card_id }, { onConflict: 'user_id,pattern,card_id' })
    .select().single();
  if (error) return res.status(500).json({ error: error.message });
  res.json({ rule: data });
});

router.delete('/payoff/rules/:id', async (req, res) => {
  const { error } = await req.supabase.from('allocation_rules').delete().eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ success: true });
});

// ─── Allocate one transaction (and optionally save it as a rule) ─────────────
router.post('/payoff/allocate', async (req, res) => {
  const { plaid_transaction_id, bucket, note = null, save_rule = true, card_id = null } = req.body || {};
  if (!plaid_transaction_id) return res.status(400).json({ error: 'plaid_transaction_id required' });
  if (!BUCKETS.includes(bucket)) return res.status(400).json({ error: `bucket must be one of ${BUCKETS.join(', ')}` });

  const { error } = await req.supabase.from('transaction_allocations')
    .upsert({ user_id: req.userId, plaid_transaction_id, bucket, note, updated_at: new Date().toISOString() },
      { onConflict: 'user_id,plaid_transaction_id' });
  if (error) return res.status(500).json({ error: error.message });

  let rule = null;
  if (save_rule && !NO_RULE_BUCKETS.includes(bucket)) {
    const { data: txn } = await req.supabase.from('transactions')
      .select('merchant_name, name, app_account_type').eq('plaid_transaction_id', plaid_transaction_id).maybeSingle();
    const pattern = (txn?.merchant_name || txn?.name || '').trim();
    if (pattern.length >= 2) {
      // Personal means whose card it was, so it is learned for that card only. The rest is shared.
      const ruleCard = card_id || (otherPerson[bucket] ? String(txn.app_account_type).replace(/_total$/, '') : null);
      const { data } = await req.supabase.from('allocation_rules')
        .upsert({ user_id: req.userId, pattern, bucket, card_id: ruleCard }, { onConflict: 'user_id,pattern,card_id' })
        .select().single();
      rule = data;
    }
  }
  res.json({ success: true, rule });
});

// ─── Complete a payoff ───────────────────────────────────────────────────────
// Marks: "I sent this one". Kept beside the statement (payoffs.allocations.marked) as
// { key, amount, on }. A mark is only a note from you. The bank still decides what is done.
export const moveKey = m => m === 'pay' ? 'pay' : `${m.kind || 'transfer'}:${m.from}>${m.to}`;
const marksOf = row => row?.allocations?.marked || [];
// A mark stands while the amount is still the one you sent. Sorting a charge afterwards can change it.
const markedOn = (row, key, amount) => marksOf(row).find(x => x.key === key && Math.abs(x.amount - amount) <= 0.5)?.on || null;
router.post('/payoff/mark', async (req, res) => {
  try {
    const { card_id, period_start, period_end, due_date = null, key, amount, marked } = req.body || {};
    if (!card_id || !period_start || !period_end || !/^(pay|\w+:\w+>\w+)$/.test(key || '') || !(Number(amount) > 0)) return res.status(400).json({ error: 'card_id, period_start, period_end, key, amount required' });
    const { data: rows, error } = await req.supabase.from('payoffs').select('*').eq('card_id', card_id);
    if (error) throw new Error(error.message);
    const row = savedFor(rows || [], period_end);
    const list = marksOf(row).filter(x => x.key !== key).concat(marked ? [{ key, amount: num(amount), on: todayLocal() }] : []);
    const allocations = { ...(row?.allocations || {}), marked: list };
    const saved = row ? await req.supabase.from('payoffs').update({ allocations }).eq('id', row.id)
      : await req.supabase.from('payoffs').insert({ user_id: req.userId, card_id, period_start, period_end, due_date, allocations, paid_at: null });   // the table stamps new rows as paid unless told not to
    if (saved.error) throw new Error(saved.error.message);
    res.json({ success: true });
  } catch (err) { console.error('POST /api/payoff/mark', err); res.status(500).json({ error: err.message }); }
});

router.post('/payoff/complete', async (req, res) => {
  const { card_id, period_start, period_end, due_date = null, statement_amount = null, allocations = {}, transfers = [] } = req.body || {};
  if (!card_id || !period_start || !period_end) return res.status(400).json({ error: 'card_id, period_start, period_end required' });
  const { data: before } = await req.supabase.from('payoffs').select('allocations').eq('card_id', card_id).eq('period_end', period_end).maybeSingle();
  const { data, error } = await req.supabase.from('payoffs')
    .upsert({ user_id: req.userId, card_id, period_start, period_end, due_date, statement_amount, allocations: { ...allocations, marked: marksOf(before) }, transfers, paid_at: new Date().toISOString() },
      { onConflict: 'user_id,card_id,period_end' })
    .select().single();
  if (error) return res.status(500).json({ error: error.message });
  res.json({ payoff: data });
});

// Record the official statement balance for a period (from the Amex/Discover statement).
// Stored on the payoffs row with paid_at NULL until the payoff is completed.
router.post('/payoff/statement', async (req, res) => {
  const { card_id, period_start, period_end, due_date = null, statement_amount } = req.body || {};
  if (!card_id || !period_start || !period_end || !(Number(statement_amount) >= 0)) return res.status(400).json({ error: 'card_id, period_start, period_end, statement_amount required' });
  const { data: near } = await req.supabase.from('payoffs').select('id, paid_at, period_end').eq('card_id', card_id)
    .gte('period_end', addDays(period_end, -5)).lte('period_end', addDays(period_end, 5));
  const existing = (near || [])[0] || null;
  for (const r of (near || [])) if (r.period_end !== period_end) await req.supabase.from('payoffs').delete().eq('id', r.id);
  const row = { user_id: req.userId, card_id, period_start, period_end, due_date, statement_amount: num(statement_amount), paid_at: existing?.paid_at || null };
  const { data, error } = await req.supabase.from('payoffs').upsert(row, { onConflict: 'user_id,card_id,period_end' }).select().single();
  if (error) return res.status(500).json({ error: error.message });
  res.json({ payoff: data });
});

// "Need the cash now": front slow-bucket transfers from Save for this cycle (or turn it off).
router.post('/payoff/route', async (req, res) => {
  const { card_id, period_start, period_end, due_date = null, front = true } = req.body || {};
  if (!card_id || !period_start || !period_end) return res.status(400).json({ error: 'card_id, period_start, period_end required' });
  const { data: existing } = await req.supabase.from('payoffs').select('*').eq('card_id', card_id).eq('period_end', period_end).maybeSingle();
  if (existing?.paid_at && existing.statement_amount != null) return res.status(400).json({ error: 'This payoff is already marked paid' });
  const row = { user_id: req.userId, card_id, period_start, period_end, due_date, paid_at: null,
    statement_amount: existing?.statement_amount ?? null, transfers: { front_from: front ? FRONT_FROM : null } };
  const { data, error } = await req.supabase.from('payoffs').upsert(row, { onConflict: 'user_id,card_id,period_end' }).select().single();
  if (error) return res.status(500).json({ error: error.message });
  res.json({ payoff: data });
});

// Reimbursements still owed to Save by slow buckets (from completed payoffs), and marking them done.
router.get('/payoff/reimbursements', async (req, res) => {
  const { data, error } = await req.supabase.from('payoffs').select('id, card_id, period_end, paid_at, transfers').not('paid_at', 'is', null).order('paid_at', { ascending: false }).limit(60);
  if (error) return res.status(500).json({ error: error.message });
  const items = [];
  for (const p of data || []) {
    const list = Array.isArray(p.transfers) ? p.transfers : [];
    list.forEach((t, i) => { if (t.kind === 'reimbursement') items.push({ payoff_id: p.id, index: i, card_id: p.card_id, period_end: p.period_end, paid_at: p.paid_at, ...t }); });
  }
  res.json({ reimbursements: items, pending_total: num(items.filter(i => i.status === 'pending').reduce((s, i) => s + i.amount, 0)) });
});

router.post('/payoff/reimbursements/done', async (req, res) => {
  const { payoff_id, index } = req.body || {};
  const { data: p } = await req.supabase.from('payoffs').select('transfers').eq('id', payoff_id).maybeSingle();
  if (!p || !Array.isArray(p.transfers) || !p.transfers[index]) return res.status(404).json({ error: 'reimbursement not found' });
  const transfers = p.transfers.map((t, i) => i === index ? { ...t, status: 'done', done_at: new Date().toISOString() } : t);
  const { error } = await req.supabase.from('payoffs').update({ transfers }).eq('id', payoff_id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ success: true });
});

// Merchant lookup: "where am I at with Bonobos?"
router.get('/merchant', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.status(400).json({ error: 'q must be at least 2 characters' });
  const like = `*${q.replace(/[%*,()]/g, '')}*`;
  const { data, error } = await req.supabase.from('transactions').select('plaid_transaction_id, date, amount, name, merchant_name, app_account_type, pending')
    .or(`merchant_name.ilike.${like},name.ilike.${like}`).order('date', { ascending: false }).limit(200);
  if (error) return res.status(500).json({ error: error.message });
  const rows = (data || []).filter(r => !r.pending);
  const purchases = num(rows.filter(r => Number(r.amount) > 0).reduce((s, r) => s + Number(r.amount), 0));
  const refunds = num(rows.filter(r => Number(r.amount) < 0).reduce((s, r) => s + Number(r.amount), 0));
  res.json({ query: q, count: rows.length, purchases, refunds, net: num(purchases + refunds), first: rows.length ? rows[rows.length - 1].date : null, last: rows[0]?.date || null, items: rows });
});

router.get('/payoff/history', async (req, res) => {
  const { data, error } = await req.supabase.from('payoffs').select('*').order('period_end', { ascending: false }).limit(36);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ payoffs: data || [] });
});

// ─── The payoff view for one card ────────────────────────────────────────────
const isPayment = t => Number(t.amount) < 0 && /CREDIT_CARD_PAYMENT|^TRANSFER_IN/.test(pfc(t)?.detailed || '');

// Returns null when the card does not exist.
// Did Save front the Marriage Starter money? Before a statement is paid that is a small note on the
// saved row; afterwards the row holds the finished list of moves.
const frontedBy = saved => Array.isArray(saved?.transfers) ? saved.transfers.find(t => t.kind === 'front')?.from || null : saved?.transfers?.front_from || null;

// The saved row for a statement, matched by close date give or take 3 days.
// "Paid by hand" always records the amount. A paid date with no amount was only the table's default
// stamp on a row made for a grey circle, so it does not count.
const savedFor = (rows, end) => rows.map(p => p.statement_amount == null ? { ...p, paid_at: null } : p).filter(p => p.period_end >= addDays(end, -3) && p.period_end <= addDays(end, 3)).sort((a, b) => a.period_end < b.period_end ? 1 : -1)[0] || null;

const HISTORY = 6;   // statements shown on the bars

// Which of this statement's moves the bank shows. Looks at the card's recent statements together,
// so one transfer is never counted for two of them.
async function trackMoves(supabase, card, view, { rules, votes, overrides, split }, read) {
  const must = ({ data, error }) => { if (error) throw new Error(error.message); return data || []; };
  const nominal = []; let w = statementWindow(card);
  for (let i = 0; i <= HISTORY; i++) { nominal.push(w); w = statementWindow(card, addDays(w.start, -1)); }
  const accounts = ['give', 'save', 'live', 'person1', 'person2', 'marriage_starter'].flatMap(transferTypes);
  const from = [addDays(nominal[HISTORY].start, -5), view.start].sort()[0];
  const [saved, charges, all, owes] = await Promise.all([
    read('payoffs', () => supabase.from('payoffs').select('*').eq('card_id', card.card_id).then(must)),
    read(`charges ${from}`, () => cardTxnQuery(supabase, card.card_id, from, todayLocal()).then(must)),
    read(`moved ${from}`, () => supabase.from('transactions').select('plaid_transaction_id, date, amount, name, app_account_type, personal_finance_category, pending')
      .in('app_account_type', accounts).gte('date', from).order('date', { ascending: false }).limit(1000).then(must)),
    read('owes', () => supabase.from('flow_lines').select('bucket, note').eq('bucket', 'owe').then(must)),
  ]);
  const taken = oweUsed(owes), moved = all.filter(t => !taken.has(t.plaid_transaction_id));
  const list = nominal.filter(n => Math.abs(parse(n.end) - parse(view.end)) > 5 * 86400000).map(n => {
    const s = savedFor(saved, n.end);
    return { start: s?.period_start || n.start, end: s?.period_end || n.end, front: frontedBy(s) };
  });
  list.push(view); list.sort((a, b) => a.end < b.end ? -1 : 1);
  const real = charges.filter(t => !t.pending && !isPayment(t)), payer = card.paid_from_bucket || 'live';
  const statements = list.map(x => x === view ? view : { ...x, transfers: routeTransfers(buildTransfers(
    allocateTransactions(real.filter(t => t.date >= x.start && t.date <= x.end), { rules, overrides, votes, defaultBucket: payer, cardId: card.card_id }), payer, split).transfers, x.front).plan });
  return spotAcross(statements, [...moved].reverse())[statements.indexOf(view)];
}

async function buildPayoff(supabase, cardId, query = {}, read = reader()) {
    const must = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
    // Everything that depends on nothing else is asked for at once.
    const [card, snap, savedRows, learned, cfg] = await Promise.all([
      read('card', () => loadCard(supabase, cardId)),
      read('snap', () => supabase.from('balance_snapshots').select('buckets, cards, created_at').order('created_at', { ascending: false }).limit(1).maybeSingle().then(must)),
      read('payoffs', () => supabase.from('payoffs').select('*').eq('card_id', cardId).then(must)),
      read('learn', () => learn(supabase)),
      read('config', () => supabase.from('app_config').select('cushion, split_give, split_save').order('created_at', { ascending: false }).limit(1).maybeSingle().then(must)),
    ]);
    if (!card) return null;

    const computed = statementWindow(card);
    const snapCard = snap?.cards?.[cardId] || null, meta = snap?.cards?._meta || {};
    // The bank's own statement, once it matches the cycle we are looking at. Right after a closing
    // date the bank can lag a day, and until then the charges are added up instead.
    const last = snapCard?.last_statement;
    const bank = last && Math.abs(parse(last.issued) - parse(computed.end)) <= 3 * 86400000 ? last : null;
    if (bank) {
      computed.end = bank.issued;
      const gap = bank.previous_issued ? Math.round((parse(bank.issued) - parse(bank.previous_issued)) / 86400000) : 0;
      if (gap >= 15 && gap <= 62) computed.start = addDays(bank.previous_issued, 1);
      if (bank.due && bank.due > bank.issued) computed.due = bank.due;
    }
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    let start = dateRe.test(query.start || '') ? query.start : computed.start;
    let end = dateRe.test(query.end || '') ? query.end : computed.end;
    const payingBucket = card.paid_from_bucket || 'live';

    // A saved statement for this cycle (matched by close date, +/- 3 days) pins the exact window,
    // because real statement periods drift a day or two around the nominal close day.
    const prior = savedFor(savedRows || [], end);
    if (prior && !bank && !query.start && !query.end) { start = prior.period_start; end = prior.period_end; }

    const [txns, since] = await Promise.all([
      cardTxnQuery(supabase, cardId, start, end).then(must),
      // What has happened at the bank since this statement closed.
      supabase.from('transactions').select('plaid_transaction_id, date, amount, name, merchant_name, app_account_type, personal_finance_category, pending')
        .gte('date', end).lte('date', addDays(end, 60)).order('date', { ascending: true }).then(must),
    ]);

    // Card payments and other credits coming INTO the card are not spending: keep them out of the
    // allocation and report them separately.
    const posted = (txns || []).filter(t => !t.pending);
    const payments = posted.filter(isPayment);
    const list = posted.filter(t => !isPayment(t));
    const { rules, overrides, votes } = learned;
    const allocated = allocateTransactions(list, { rules, overrides, votes, defaultBucket: payingBucket, cardId });
    const split = { give: cfg?.split_give != null ? Number(cfg.split_give) : undefined, save: cfg?.split_save != null ? Number(cfg.split_save) : undefined };
    const { totals, transfers: rawTransfers, total, reimbursedSplit } = buildTransfers(allocated, payingBucket, split);
    const frontFrom = frontedBy(prior);
    const routed = routeTransfers(rawTransfers, frontFrom);
    const transfers = routed.plan;
    const canFront = rawTransfers.some(t => SLOW_SOURCES.includes(t.from));

    // Statement amount: the bank's own figure > what you typed > the charges added up.
    // Any gap between the statement and the charges is attributed to the paying bucket, not hidden.
    const bankStatement = bank && !query.start && !query.end ? bank.balance : null;   // the bank only reports the latest one
    const enteredStatement = prior?.statement_amount != null ? Number(prior.statement_amount) : null;
    const statementAmount = bankStatement ?? enteredStatement ?? total;
    const statementSource = bankStatement != null ? 'bank' : enteredStatement != null ? 'entered' : 'window';
    const difference = num(statementAmount - total);
    const payingBalance = snap?.buckets?.[payingBucket] ?? null;
    const spotted = await trackMoves(supabase, card, { start, end, transfers }, { rules, votes, overrides, split }, read);
    // Money owed back to Save: the saved row knows whether it has landed.
    const savedMoves = Array.isArray(prior?.transfers) ? prior.transfers : [];
    const paybacks = routed.reimbursements.map(r => { const m = savedMoves.find(t => t.kind === 'reimbursement' && t.from === r.from); return m ? { ...r, status: m.status, date: m.done_at?.slice(0, 10) } : r; });
    const asOf = meta.as_of?.[payingBucket] || null, current = !query.start && !query.end;
    const isLive = current && asOf && asOf === meta.live_at && meta.base?.[payingBucket] != null;
    const { moves: tracked, paid: leftAccount, unexplained } = explainRise(spotted, isLive ? num(payingBalance - meta.base[payingBucket]) : 0, statementAmount, isLive ? asOf.slice(0, 10) : null);
    const payment = spotPayment({ cardId, payingBucket, amount: statementAmount, charges: total, after: end, txns: since || [], bank: current ? bank : null })
      || (leftAccount ? { status: 'pending', date: asOf.slice(0, 10), amount: statementAmount, seen_on: 'account' } : null);
    // Money that already arrived is in the balance, so only count what is still to come.
    const transfersIn = num(Math.max(0, tracked.filter(t => t.status !== 'done').reduce((s, t) => s + t.amount, 0) - unexplained));
    const cushion = Number(cfg?.cushion ?? 0);
    const afterPayment = payingBalance != null ? num(payingBalance + transfersIn - statementAmount) : null;
    const daysUntilDue = computed.due ? Math.round((parse(computed.due) - parse(todayLocal())) / 86400000) : null;
    const needsReview = allocated.filter(t => t.needs_review);

    const linked = !!(card.plaid_account_id) || list.length > 0;
    return {
      statement: { amount: statementAmount, source: statementSource, difference, entered: enteredStatement },
      readiness: {
        paying_balance: payingBalance, transfers_in: transfersIn, after_payment: afterPayment, cushion,
        shortfall: afterPayment != null ? Math.max(0, num(cushion - afterPayment)) : null,
        short: afterPayment != null && afterPayment < 0,
        below_cushion: afterPayment != null && afterPayment >= 0 && afterPayment < cushion,
        days_until_due: daysUntilDue,
        balances_as_of: asOf || snap?.created_at || null,
      },
      routing: { front_from: frontFrom, can_front: canFront, slow_sources: SLOW_SOURCES, reimbursements: paybacks.map(m => ({ ...m, marked: markedOn(prior, moveKey(m), m.amount) })) },
      needs_review_count: needsReview.length,
      needs_review_ids: needsReview.map(t => t.plaid_transaction_id),
      payments: payments.map(t => ({ date: t.date, amount: Math.abs(Number(t.amount)), name: t.merchant_name || t.name })),
      card,
      period: { start, end, due: bank ? computed.due : prior?.due_date || computed.due, computed: start === computed.start && end === computed.end, pinned: !!prior },
      paying_bucket: payingBucket,
      reimbursed_split: reimbursedSplit,
      transactions: allocated,
      pending_count: (txns || []).length - list.length,
      totals,
      transfers: tracked.map(m => ({ ...m, marked: markedOn(prior, moveKey(m), m.amount) })),
      payment,
      payment_marked: markedOn(prior, 'pay', statementAmount),
      marks: marksOf(prior),
      transactions_total: total,
      current_balance: snapCard?.total ?? null,
      // Paid means the bank shows it, or you said so by hand.
      completed: payment?.status === 'done' ? { ...(prior?.paid_at ? prior : {}), seen_on: payment.seen_on, paid_at: `${payment.date}T12:00:00Z`, statement_amount: payment.amount } : prior?.paid_at ? prior : null,
      linked,
    };
}

router.get('/payoff/:card_id', async (req, res) => {
  try {
    const view = await buildPayoff(req.supabase, req.params.card_id, req.query);
    if (!view) return res.status(404).json({ error: 'No such card' });
    res.json(view);
  } catch (err) {
    console.error('GET /api/payoff/:card_id', err);
    res.status(500).json({ error: err.message });
  }
});

// Every past statement in full, in one request, so tapping a bar is instant.
router.get('/payoff/:card_id/past', async (req, res) => {
  try {
    const cardId = req.params.card_id, read = reader();
    const [card, saved] = await Promise.all([read('card', () => loadCard(req.supabase, cardId)),
      read('payoffs', () => req.supabase.from('payoffs').select('*').eq('card_id', cardId).then(({ data, error }) => { if (error) throw new Error(error.message); return data || []; }))]);
    if (!card) return res.status(404).json({ error: 'No such card' });
    const windows = []; let w = statementWindow(card);
    for (let i = 1; i < HISTORY; i++) { w = statementWindow(card, addDays(w.start, -1)); const s = savedFor(saved, w.end); windows.push({ start: s?.period_start || w.start, end: s?.period_end || w.end }); }
    res.json({ statements: await Promise.all(windows.map(q => buildPayoff(req.supabase, cardId, q, read))) });
  } catch (err) {
    console.error('GET /api/payoff/:card_id/past', err);
    res.status(500).json({ error: err.message });
  }
});

// The last few statements for one card, oldest first, for the history bars.
router.get('/payoff/:card_id/statements', async (req, res) => {
  try {
    const cardId = req.params.card_id, card = await loadCard(req.supabase, cardId);
    if (!card) return res.status(404).json({ error: 'No such card' });
    const windows = []; let w = statementWindow(card);
    for (let i = 0; i < HISTORY; i++) { windows.unshift({ start: w.start, end: w.end }); w = statementWindow(card, addDays(w.start, -1)); }
    const [{ data: txns, error }, { data: saved }] = await Promise.all([
      cardTxnQuery(req.supabase, cardId, windows[0].start, windows[HISTORY - 1].end),
      req.supabase.from('payoffs').select('period_start, period_end, statement_amount').eq('card_id', cardId),
    ]);
    if (error) throw new Error(error.message);
    const charges = (txns || []).filter(t => !t.pending && !isPayment(t));
    res.json({ statements: windows.map(({ start, end }) => {
      const s = (saved || []).find(p => p.period_end >= addDays(end, -3) && p.period_end <= addDays(end, 3));
      const from = s?.period_start || start, to = s?.period_end || end;
      return { start: from, end: to, amount: s?.statement_amount != null ? num(s.statement_amount) : num(charges.filter(t => t.date >= from && t.date <= to).reduce((sum, t) => sum + Number(t.amount), 0)) };
    }) });
  } catch (err) {
    console.error('GET /api/payoff/:card_id/statements', err);
    res.status(500).json({ error: err.message });
  }
});

// Runs after each bank update: spots bills and repayments that went through and updates them.
router.post('/reconcile', async (req, res) => {
  try {
    res.json(await reconcile(req.supabase, req.userId, { buildPayoff, today: todayLocal() }));
  } catch (err) {
    console.error('POST /api/reconcile', err);
    res.status(500).json({ error: err.message });
  }
});

// ─── Monthly P&L ─────────────────────────────────────────────────────────────
function pfc(t) {
  try { return t.personal_finance_category ? JSON.parse(t.personal_finance_category) : null; } catch { return null; }
}
const isCardType = (type, cardIds) => cardIds.has(type) || cardIds.has(type.replace(/_total$/, ''));

// What paychecks have done lately: a new regular amount, or something extra.
async function payNews(supabase) {
  const must = ({ data, error }) => { if (error) throw new Error(error.message); return data || []; };
  const today = todayLocal(), since = addDays(today, -130);
  const [deposits, lines, cfg, tagged] = await Promise.all([
    supabase.from('transactions').select('plaid_transaction_id, date, amount, name, app_account_type, personal_finance_category, pending')
      .in('app_account_type', ['give', 'save', 'live', 'primary', 'person1', 'person2'].flatMap(transferTypes)).lt('amount', 0).gte('date', since).order('date', { ascending: false }).limit(1000).then(must),
    supabase.from('flow_lines').select('*').in('bucket', ['income_person1', 'income_person2']).then(must),
    supabase.from('app_config').select('split_give, split_save, person_1_name, person_2_name').order('created_at', { ascending: false }).limit(1).then(must),
    supabase.from('transaction_allocations').select('plaid_transaction_id').eq('bucket', 'reimbursed').then(must),
  ]);
  const reimbursed = tagged.length ? await supabase.from('transactions').select('date, amount').in('plaid_transaction_id', tagged.slice(-200).map(t => t.plaid_transaction_id)).gte('date', since).then(must) : [];
  const c = cfg[0] || {};
  return { lines, news: spotPay(deposits, lines, { today, reimbursed, names: { person1: c.person_1_name, person2: c.person_2_name }, split: { give: Number(c.split_give ?? 0.2), save: Number(c.split_save ?? 0.15) } }) };
}
router.get('/pay', async (req, res) => {
  try { res.json({ news: (await payNews(req.supabase)).news }); }
  catch (err) { console.error('GET /api/pay', err); res.status(500).json({ error: err.message }); }
});
// { line_id, kind, date?, update? }: put the new amount in the plan, or stop mentioning it.
router.post('/pay', async (req, res) => {
  try {
    const { line_id, kind, date, update } = req.body || {};
    const { lines, news } = await payNews(req.supabase);
    const item = news.find(n => String(n.line_id) === String(line_id) && n.kind === kind && (kind === 'change' || n.date === date));
    if (!item) return res.status(409).json({ error: 'That is no longer current' });
    const line = lines.find(l => l.id === item.line_id);
    const patch = kind === 'change' ? (update ? { amount: item.usual } : { note: answer(line, 'level', item.usual) }) : { note: answer(line, 'extra', item.date) };
    const { error } = await req.supabase.from('flow_lines').update(patch).eq('id', line.id);
    if (error) throw new Error(error.message);
    res.json({ success: true });
  } catch (err) { console.error('POST /api/pay', err); res.status(500).json({ error: err.message }); }
});

router.get('/pnl', async (req, res) => {
  try {
    const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : todayLocal().slice(0, 7);
    const [y, m] = month.split('-').map(Number);
    const start = `${month}-01`;
    const end = `${month}-${pad(daysInMonth(y, m - 1))}`;

    const [{ data: txns, error }, { data: cards }, { data: liveLines, error: planErr }] = await Promise.all([
      req.supabase.from('transactions').select('*').gte('date', start).lte('date', end).eq('pending', false),
      req.supabase.from('credit_cards').select('*'),
      req.supabase.from('flow_lines').select('name, amount, cadence, start_date, end_date, active').eq('bucket', 'live'),
    ]);
    if (planErr) return res.status(500).json({ error: planErr.message });
    if (error) return res.status(500).json({ error: error.message });

    const cardIds = new Set((cards || []).map(c => c.card_id).concat(['blue', 'gold', 'discover']));
    const payingBucketByCard = {};
    (cards || []).forEach(c => { payingBucketByCard[c.card_id] = c.paid_from_bucket || 'live'; });

    const all = txns || [];
    const { rules, overrides, votes } = await learn(req.supabase);

    const income = [];        // negative amounts on checking accounts (Plaid: negative = money in)
    const spending = [];      // positive amounts anywhere (cards + checking), refunds net against them
    const internal = [];      // transfers, card payments: excluded from both

    for (const t of all) {
      const cat = pfc(t);
      const detailed = cat?.detailed || '';
      const primary = cat?.primary || 'OTHER';
      const type = ({ mat: 'person1', mara: 'person2' })[t.app_account_type] || t.app_account_type || 'unmapped';
      const onCard = isCardType(type, cardIds);

      if (INTERNAL_DETAILED.has(detailed) || (onCard && Number(t.amount) < 0 && /PAYMENT|TRANSFER/.test(detailed))) {
        internal.push({ ...t, primary, detailed });
        continue;
      }
      if (!onCard && Number(t.amount) < 0) {
        income.push({ ...t, primary, detailed, bucket: type });
        continue;
      }
      // Spending: allocate card charges to a bucket the same way payoff does; checking debits belong to their account.
      let bucket = type;
      if (onCard) {
        const cardId = type.replace(/_total$/, '');
        const [a] = allocateTransactions([t], { rules, overrides, votes, defaultBucket: payingBucketByCard[cardId] || 'live', cardId });
        bucket = a.bucket;
      }
      spending.push({ ...t, primary, detailed, bucket });
    }

    // Income rows are negative in Plaid's convention; report them as positive magnitudes.
    // Spending rows keep their sign so refunds net against purchases.
    const sumBy = (arr, key, { magnitude = false } = {}) => {
      const out = {};
      for (const t of arr) { const k = t[key] || 'OTHER'; const v = magnitude ? Math.abs(Number(t.amount)) : Number(t.amount); out[k] = num((out[k] || 0) + v); }
      return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
    };
    const incomeTotal = num(income.reduce((s, t) => s + Math.abs(Number(t.amount)), 0));
    const spendTotal = num(spending.reduce((s, t) => s + Number(t.amount), 0));

    // Live plan: the Live lines on the Plan screen that were running during this month.
    const livePlan = {};
    for (const l of liveLines || []) {
      if (l.active === false || (l.start_date && l.start_date > end) || (l.end_date && l.end_date < start)) continue;
      livePlan[l.name] = num((livePlan[l.name] || 0) + monthly(l.amount, l.cadence));
    }
    const livePlanTotal = num(Object.values(livePlan).reduce((s, v) => s + v, 0));
    const liveActual = num(spending.filter(t => t.bucket === 'live').reduce((s, t) => s + Number(t.amount), 0));

    res.json({
      month, start, end,
      income: { total: incomeTotal, by_bucket: sumBy(income, 'bucket', { magnitude: true }), by_category: sumBy(income, 'primary', { magnitude: true }), items: income },
      spending: { total: spendTotal, by_bucket: sumBy(spending, 'bucket'), by_category: sumBy(spending, 'primary'), items: spending },
      net: num(incomeTotal - spendTotal),
      live: { planned: livePlan, planned_total: livePlanTotal, actual: liveActual, variance: num(livePlanTotal - liveActual) },
      internal: { count: internal.length, total: num(internal.reduce((s, t) => s + Math.abs(Number(t.amount)), 0)), items: internal },
      transaction_count: all.length,
    });
  } catch (err) {
    console.error('GET /api/pnl', err);
    res.status(500).json({ error: err.message });
  }
});

export default router;
