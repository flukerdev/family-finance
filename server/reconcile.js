// ─── Watching the bank ─────────────────────────────────────────────────────────
// Flip never asks you to mark something done. It looks for the transaction instead.
// Everything here is cautious: a move, payment or bill only counts when the amount matches.

import { advance, sentByHand, openOwes, OWE } from '../src/flow.js';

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
// `close` also accepts a slightly different amount (a typo: 343.19 for 343.91), but only when both
// halves are in the right accounts. The real amount comes back as `moved`.
export function spotMoves(transfers, txns, used = new Set(), close = false) {
  const free = t => !used.has(t.plaid_transaction_id) && isTransfer(t);
  const inBucket = (t, b) => transferTypes(b).includes(t.app_account_type);
  const newest = txns.reduce((m, t) => t.date > m ? t.date : m, '');
  // The other half of a transfer: same amount, opposite direction, a different account, days apart at most.
  const halves = (t, list) => list.filter(o => o.app_account_type !== t.app_account_type && near(o.amount, Math.abs(t.amount), 0.01) && daysApart(o.date, t.date) <= 4);
  return transfers.map(move => {
    const slack = close ? Math.max(1, move.amount * 0.01) : 0.5;
    const same = txns.filter(t => free(t) && near(t.amount, move.amount, slack))
      .sort((a, b) => close ? Math.abs(Math.abs(a.amount) - move.amount) - Math.abs(Math.abs(b.amount) - move.amount) : 0);
    const left = same.filter(t => Number(t.amount) > 0), came = same.filter(t => Number(t.amount) < 0);
    const arrivals = came.filter(t => inBucket(t, move.to)).map(t => {
      const outs = halves(t, left);
      return { t, twin: outs.find(o => inBucket(o, move.from)), strayed: outs.length > 0 && !outs.some(o => inBucket(o, move.from)) };
    }).filter(x => close ? x.twin : !x.strayed);
    const best = arrivals.find(x => !x.t.pending && x.twin) || arrivals.find(x => !x.t.pending) || arrivals[0];
    if (best) {
      used.add(best.t.plaid_transaction_id); if (best.twin) used.add(best.twin.plaid_transaction_id);
      const moved = Math.abs(Number(best.t.amount));
      return { ...move, status: best.t.pending ? 'pending' : 'done', date: best.t.date, ...(Math.abs(moved - move.amount) >= 0.01 ? { moved } : {}) };
    }
    const out = !close && left.find(t => inBucket(t, move.from) && !halves(t, came).length && (t.pending || daysApart(t.date, newest) <= 4));
    if (!out) return { ...move, status: 'waiting' };
    used.add(out.plaid_transaction_id);
    return { ...move, status: 'pending', date: out.date };
  });
}

// The same, for a run of statements at once (oldest first). Each statement first claims transfers made
// before the next one closed. Then anything still open can claim a later transfer, so a late move
// checks off the statement it was for, and only that one. Near-miss amounts go last.
export function spotAcross(statements, txns, within = 210) {
  const used = new Set();
  const own = i => txns.filter(t => t.date >= statements[i].end && (!statements[i + 1] || t.date < statements[i + 1].end));
  const later = i => txns.filter(t => t.date >= statements[i].end && t.date <= day(statements[i].end, within));
  let moves = statements.map((s, i) => spotMoves(s.transfers, own(i), used));
  for (const [range, close] of [[later, false], [own, true], [later, true]])
    moves = moves.map((list, i) => { const pool = range(i); return list.map(m => m.status === 'waiting' ? spotMoves([m], pool, used, close)[0] : m); });
  return moves;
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

// Something one account owed another. It counts only when the bank shows the exact transfer, posted,
// on or after the day it was written down: both halves when both accounts are connected, and with no
// other connected account involved when one side (Marriage Starter) is not. Returns the ids it used.
export function spotOwe(owe, txns, used = new Set()) {
  const outside = b => b === 'marriage_starter';
  const at = (t, b) => transferTypes(b).includes(t.app_account_type);
  const pool = txns.filter(t => !t.pending && !used.has(t.plaid_transaction_id) && isTransfer(t) && t.date >= (owe.start_date || '') && near(t.amount, owe.amount, 0.01));
  const left = pool.filter(t => Number(t.amount) > 0), came = pool.filter(t => Number(t.amount) < 0);
  const pair = (a, b) => a.app_account_type !== b.app_account_type && daysApart(a.date, b.date) <= 4;
  const ids = (...l) => l.map(t => t.plaid_transaction_id);
  if (outside(owe.to)) { const t = left.find(l => at(l, owe.from) && !came.some(c => pair(l, c))); return t ? ids(t) : null; }
  if (outside(owe.from)) { const t = came.find(c => at(c, owe.to) && !left.some(l => pair(l, c))); return t ? ids(t) : null; }
  for (const c of came) if (at(c, owe.to)) { const l = left.find(l => at(l, owe.from) && pair(l, c)); if (l) return ids(c, l); }
  return null;
}
// Transactions that already settled something owed, so a card statement can't count them too.
export const oweUsed = lines => new Set(lines.filter(l => l.bucket === OWE).flatMap(l => (settledBy(l) || '').split(',')).filter(Boolean));

// A bill went through when its own account or a card shows the amount near the due date,
// or when a similar amount carries the bill's name.
// Words too common to identify a bill are ignored. Who gets paid ("Patientco from Save") helps too.
const COMMON = new Set('from save live give mara auto autopay automatic draft drafts pull pulls payment plan policy insurance parents parent monthly card account checking savings bank transfer bill zelle venmo sends amex discover truist'.split(' '));
const words = s => ((s || '').toLowerCase().match(/[a-z]{4,}/g) || []).filter(w => !COMMON.has(w));
export function spotBill(line, txns) {
  const amount = Number(line.amount), byHand = sentByHand(line);
  // Autopay often runs on a different day than the one written down, so look two weeks either side.
  const from = day(line.next_due, line.cadence === 'biweekly' ? -5 : byHand ? -10 : -14);
  const to = day(line.next_due, byHand ? 60 : 14);   // something you send yourself can go out late and still count
  const names = words(`${line.name} ${line.paid_how || ''}`);
  const own = t => transferTypes(line.bucket).includes(t.app_account_type);
  const could = txns.filter(t => !t.pending && Number(t.amount) > 0 && t.date >= from && t.date <= to && !/CREDIT_CARD_PAYMENT/.test(detailed(t)));
  return could.find(t => own(t) && near(t.amount, amount, 0.5))
    || could.find(t => near(t.amount, amount, amount * 0.25) && names.some(w => `${t.merchant_name || ''} ${t.name || ''}`.toLowerCase().includes(w)))
    // An automatic bill can be a few dollars off, under a name nobody would guess ("WEB PMTS Health Bill Pay").
    || (!byHand && could.find(t => own(t) && !/^MOBILE |ONLINE TRANSFER/i.test(t.name || '') && near(t.amount, amount, amount * 0.02))) || null;
}
// The payment that settled a line last time is remembered in its note, so it can't settle the next one too.
const settledBy = l => (l.note || '').match(/\[paid:([^\]]+)\]/)?.[1];
const remember = (l, id) => `${(l.note || '').replace(/\s*\[paid:[^\]]+\]/, '')} [paid:${id}]`.trim();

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
      const found = spotBill({ ...l, next_due: at }, txns.filter(t => !used.has(t.plaid_transaction_id) && t.plaid_transaction_id !== settledBy(l)));
      if (found) { hit = found; paidFor = at; used.add(found.plaid_transaction_id); }
    }
    if (!hit) continue;
    // When autopay runs on another day than the plan says, the bank's day is the right one.
    const learned = !sentByHand(l) && l.cadence !== 'biweekly' && daysApart(hit.date, paidFor) > 3;
    const next = advance(learned ? hit.date : paidFor, l.cadence);
    must(await supabase.from('flow_lines').update({ note: remember(l, hit.plaid_transaction_id), ...(next ? { next_due: next } : { next_due: null, active: false }) }).eq('id', l.id));
    bills.push({ name: l.name, date: hit.date, next_due: next });
  }

  // Clear the paid stamp older versions left on statements where someone only tapped a grey circle.
  must(await supabase.from('payoffs').update({ paid_at: null }).is('statement_amount', null).not('paid_at', 'is', null).select('id'));

  // Things one account owed another.
  const owes = [];
  oweUsed(lines).forEach(id => used.add(id));
  for (const o of openOwes(lines)) {
    const ids = spotOwe(o, txns, used);
    if (!ids) continue;
    ids.forEach(id => used.add(id));
    must(await supabase.from('flow_lines').update({ active: false, note: remember(o, ids.join(',')) }).eq('id', o.id));
    owes.push({ from: o.from, to: o.to });
  }

  // A card paid with money Save fronted: remember what is owed back, now that the payment is in.
  for (const c of cards) {
    const v = await buildPayoff(supabase, c.card_id);
    if (!v?.routing.reimbursements.length || v.payment?.status !== 'done' || v.completed?.id) continue;
    must(await supabase.from('payoffs').upsert({ user_id: userId, card_id: c.card_id, period_start: v.period.start, period_end: v.period.end, due_date: v.period.due,
      statement_amount: v.statement.amount, allocations: { ...v.totals, marked: v.marks }, transfers: [...v.transfers, ...v.routing.reimbursements], paid_at: v.completed.paid_at }, { onConflict: 'user_id,card_id,period_end' }));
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
  return { bills, repaid, owes };
}
