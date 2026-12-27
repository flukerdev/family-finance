// ─── Watching the bank ─────────────────────────────────────────────────────────
// Flip never asks you to mark something done. It looks for the transaction instead.
// Everything here is cautious: a move, payment or bill only counts when the amount matches.

import { advance, sentByHand } from '../src/flow.js';

const detailed = t => { try { return JSON.parse(t.personal_finance_category || 'null')?.detailed || ''; } catch { return ''; } };
const near = (a, b, within) => Math.abs(Math.abs(Number(a)) - Number(b)) <= within;
const day = (ymd, n) => { const d = new Date(`${ymd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
// The names a bucket's account can carry on a transaction (older rows use mat / mara).
export const transferTypes = b => ({ person1: ['person1', 'mat'], person2: ['person2', 'mara'] })[b] || [b];
const isTransfer = t => /^TRANSFER/.test(detailed(t)) || /transfer|xfer|zelle/i.test(t.name || '');

const daysApart = (a, b) => Math.abs(new Date(a) - new Date(b)) / 86400000;

// Adds status to each transfer: 'waiting', 'pending' (the bank is processing it) or 'done'.
// Done means the money arrived in the right account. Money that only left is 'pending' for a few
// days, then 'waiting' again: it went somewhere else. `used` keeps one transaction from checking
// off two moves, and is shared between statements.
export function spotMoves(transfers, txns, used = new Set()) {
  const free = t => !used.has(t.plaid_transaction_id) && isTransfer(t);
  const inBucket = (t, b) => transferTypes(b).includes(t.app_account_type);
  return transfers.map(move => {
    const same = txns.filter(t => free(t) && near(t.amount, move.amount, 0.5));
    const left = same.filter(t => Number(t.amount) > 0), came = same.filter(t => Number(t.amount) < 0);
    // The other half of a transfer: same amount, opposite direction, a different account, days apart at most.
    const halves = (t, list) => list.filter(o => o.app_account_type !== t.app_account_type && daysApart(o.date, t.date) <= 4);
    const arrivals = came.filter(t => inBucket(t, move.to)).map(t => {
      const outs = halves(t, left);
      return { t, twin: outs.find(o => inBucket(o, move.from)), strayed: outs.length > 0 && !outs.some(o => inBucket(o, move.from)) };
    }).filter(x => !x.strayed);
    const best = arrivals.find(x => !x.t.pending && x.twin) || arrivals.find(x => !x.t.pending) || arrivals[0];
    if (best) {
      used.add(best.t.plaid_transaction_id); if (best.twin) used.add(best.twin.plaid_transaction_id);
      return { ...move, status: best.t.pending ? 'pending' : 'done', date: best.t.date };
    }
    const newest = txns.reduce((m, t) => t.date > m ? t.date : m, '');
    const out = left.find(t => inBucket(t, move.from) && !halves(t, came).length && (t.pending || daysApart(t.date, newest) <= 4));
    if (!out) return { ...move, status: 'waiting' };
    used.add(out.plaid_transaction_id);
    return { ...move, status: 'pending', date: out.date };
  });
}

// The same, for a run of statements at once (oldest first). Each statement first claims transfers made
// before the next one closed. Then anything still open can claim a later transfer, so a late move
// checks off the statement it was for, and only that one.
export function spotAcross(statements, txns, within = 90) {
  const used = new Set();
  const own = statements.map((s, i) => spotMoves(s.transfers, txns.filter(t => t.date >= s.end && (!statements[i + 1] || t.date < statements[i + 1].end)), used));
  return statements.map((s, i) => {
    const later = txns.filter(t => t.date >= s.end && t.date <= day(s.end, within));
    return own[i].map(m => m.status === 'waiting' ? spotMoves([m], later, used)[0] : m);
  });
}

// A live balance can be newer than the transactions behind it. `rise` is how far the paying
// account has moved since the bank's last full update. If that is exactly some of the moves we are
// waiting for (and/or the card payment going out), they happened. If it is not, only `unexplained`
// is reported so the caller can avoid counting that money twice.
export function explainRise(moves, rise, amount, date) {
  if (!Number.isFinite(rise) || Math.abs(rise) <= 1) return { moves, paid: false, unexplained: 0 };
  const open = moves.map((m, i) => ({ m, i })).filter(x => x.m.status !== 'done').slice(0, 8);
  for (const out of [0, amount]) for (let mask = 0; mask < 1 << open.length; mask++) {
    const hit = open.filter((_, k) => mask & (1 << k));
    if ((!hit.length && !out) || Math.abs(hit.reduce((n, x) => n + x.m.amount, 0) - out - rise) > 0.5) continue;
    const done = new Set(hit.map(x => x.i));
    return { moves: moves.map((m, i) => done.has(i) ? { ...m, status: 'done', date } : m), paid: out > 0, unexplained: 0 };
  }
  return { moves, paid: false, unexplained: Math.max(0, rise) };
}

// The payment for a statement, seen on the card or leaving the account that pays it.
export function spotPayment({ cardId, payingBucket, amount, charges, after, txns, bank }) {
  if (!(amount > 0)) return null;
  // The card itself says a payment arrived after this statement and covered it.
  if (bank?.paid_on > after && bank.paid >= amount - 1) return { status: 'done', date: bank.paid_on, amount: bank.paid, seen_on: 'card' };
  const pays = txns.filter(t => t.date > after && /CREDIT_CARD_PAYMENT/.test(detailed(t)));
  const onCard = pays.filter(t => Number(t.amount) < 0 && [cardId, `${cardId}_total`].includes(t.app_account_type));
  const fromAccount = pays.filter(t => Number(t.amount) > 0 && transferTypes(payingBucket).includes(t.app_account_type));
  const exact = Math.max(1, amount * 0.01);
  const pick = list => list.find(t => !t.pending) || list[0];
  const hit = pick(onCard.filter(t => near(t.amount, amount, exact)))
    || pick(fromAccount.filter(t => near(t.amount, amount, 1)))
    || pick(onCard.filter(t => charges > 0 && Math.abs(Number(t.amount)) >= Math.max(1, charges * 0.9)));
  if (!hit) return null;
  return { status: hit.pending ? 'pending' : 'done', date: hit.date, amount: Math.abs(Number(hit.amount)), seen_on: Number(hit.amount) < 0 ? 'card' : 'account' };
}

// A bill went through when its own account or a card shows the amount near the due date,
// or when a similar amount carries the bill's name.
// Words too common to identify a bill are ignored. Who gets paid ("Patientco from Save") helps too.
const COMMON = new Set('from save live give mara auto autopay automatic draft drafts pull pulls payment plan policy insurance parents parent monthly card account checking savings bank transfer bill zelle venmo sends amex discover truist'.split(' '));
const words = s => ((s || '').toLowerCase().match(/[a-z]{4,}/g) || []).filter(w => !COMMON.has(w));
export function spotBill(line, txns) {
  const amount = Number(line.amount), from = day(line.next_due, -10);
  const to = day(line.next_due, sentByHand(line) ? 60 : 14);   // something you send yourself can go out late and still count
  const names = words(`${line.name} ${line.paid_how || ''}`);
  return txns.find(t => !t.pending && Number(t.amount) > 0 && t.date >= from && t.date <= to && !/CREDIT_CARD_PAYMENT/.test(detailed(t)) && (
    (near(t.amount, amount, 0.5) && transferTypes(line.bucket).includes(t.app_account_type))
    || (near(t.amount, amount, amount * 0.25) && names.some(w => `${t.merchant_name || ''} ${t.name || ''}`.toLowerCase().includes(w))))) || null;
}

export async function reconcile(supabase, userId, { buildPayoff, today }) {
  const must = ({ data, error }) => { if (error) throw new Error(error.message); return data || []; };
  const [lines, cards, txns, payoffs] = await Promise.all([
    supabase.from('flow_lines').select('*').then(must),
    supabase.from('credit_cards').select('card_id').then(must),
    supabase.from('transactions').select('plaid_transaction_id, date, amount, name, merchant_name, app_account_type, personal_finance_category, pending').gte('date', day(today, -75)).order('date', { ascending: false }).limit(1000).then(must).then(l => l.reverse()),   // newest first, so a long list never drops this week
    supabase.from('payoffs').select('id, paid_at, transfers').not('paid_at', 'is', null).order('paid_at', { ascending: false }).limit(60).then(must),
  ]);

  // Bills: move the due date on once the payment shows up. One transaction settles one bill.
  const bills = [], used = new Set();
  const due = lines.filter(l => l.active !== false && l.next_due && l.next_due <= day(today, 10) && !l.bucket.startsWith('income_'));
  for (const l of due) {
    // An automatic bill that was missed once can still be caught by its next payment.
    let hit = null, paidFor = null;
    for (let at = l.next_due; at && at <= day(today, 10); at = sentByHand(l) ? null : advance(at, l.cadence)) {
      const found = spotBill({ ...l, next_due: at }, txns.filter(t => !used.has(t.plaid_transaction_id)));
      if (found) { hit = found; paidFor = at; used.add(found.plaid_transaction_id); }
    }
    if (!hit) continue;
    const next = advance(paidFor, l.cadence);
    must(await supabase.from('flow_lines').update(next ? { next_due: next } : { next_due: null, active: false }).eq('id', l.id));
    bills.push({ name: l.name, date: hit.date, next_due: next });
  }

  // A card paid with money Save fronted: remember what is owed back, now that the payment is in.
  for (const c of cards) {
    const v = await buildPayoff(supabase, c.card_id);
    if (!v?.routing.reimbursements.length || v.payment?.status !== 'done' || v.completed?.id) continue;
    must(await supabase.from('payoffs').upsert({ user_id: userId, card_id: c.card_id, period_start: v.period.start, period_end: v.period.end, due_date: v.period.due,
      statement_amount: v.statement.amount, allocations: v.totals, transfers: [...v.transfers, ...v.routing.reimbursements], paid_at: v.completed.paid_at }, { onConflict: 'user_id,card_id,period_end' }));
  }

  // Money owed back to Save: settled when that amount lands in Save.
  let repaid = 0;
  for (const p of payoffs) {
    if (!Array.isArray(p.transfers) || !p.transfers.some(t => t.kind === 'reimbursement' && t.status === 'pending')) continue;
    let changed = false;
    const transfers = p.transfers.map(t => {
      if (t.kind !== 'reimbursement' || t.status !== 'pending') return t;
      const hit = txns.find(x => !used.has(x.plaid_transaction_id) && !x.pending && Number(x.amount) < 0 && isTransfer(x) && x.date >= String(p.paid_at).slice(0, 10) && transferTypes(t.to).includes(x.app_account_type) && near(x.amount, t.amount, 0.5));
      if (!hit) return t;
      used.add(hit.plaid_transaction_id); changed = true; repaid++;
      return { ...t, status: 'done', done_at: `${hit.date}T12:00:00Z` };
    });
    if (changed) must(await supabase.from('payoffs').update({ transfers }).eq('id', p.id));
  }
  return { bills, repaid };
}
