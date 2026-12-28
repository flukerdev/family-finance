// ─── Watching paychecks ────────────────────────────────────────────────────────
// Spots two things from deposits the bank already shows, with no payroll login needed:
//   change  the last two regular paychecks agree with each other but not with the plan (a raise, a cut)
//   extra   one deposit well above the usual, or a second one days apart (a bonus, or work paying you back)
// It only suggests. The plan changes when someone taps the button.
const DAY = 86400000;
const num = v => Math.round((Number(v) || 0) * 100) / 100;
const apart = (a, b) => Math.abs(new Date(a) - new Date(b)) / DAY;
const detailed = t => { try { return JSON.parse(t.personal_finance_category || 'null')?.detailed || ''; } catch { return ''; } };
const isPay = t => !t.pending && Number(t.amount) < 0 && (/^INCOME_(WAGES|SALARY)/.test(detailed(t)) || /payroll|salary|direct dep/i.test(t.name || ''));
const bucketOf = t => ({ mat: 'person1', mara: 'person2' })[t.app_account_type] || t.app_account_type;
const same = (a, b, within) => Math.abs(a - b) <= Math.max(a, b) * within;

const SAME = 0.015;        // paychecks this close are the same pay
const EXTRA = 100;         // smaller extras are noise
const LOOKBACK = 30;       // days an extra stays worth mentioning

// What has already been answered is kept in the income line's note: [level:1461.37] and [extra:2026-12-10].
const answered = (line, kind, value) => (line?.note || '').includes(`[${kind}:${value}]`);
export const answer = (line, kind, value) => `${line.note || ''} [${kind}:${value}]`.trim();

// txns: deposits, any order. reimbursed: [{ date, amount }] charges tagged "Reimbursed". split: { give, save } as fractions.
export function spotPay(txns, lines, { names, split, today, reimbursed = [] }) {
  // One employer's deposits on one day are one paycheck, however many accounts it is split into.
  const jobs = {};
  for (const t of txns.filter(isPay)) {
    const job = (t.name || '').replace(/\d+/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
    const day = ((jobs[job] = jobs[job] || {})[t.date] = jobs[job][t.date] || { date: t.date, total: 0, buckets: new Set() });
    day.total = num(day.total + Math.abs(Number(t.amount))); day.buckets.add(bucketOf(t));
  }
  const found = [];
  for (const [job, days] of Object.entries(jobs)) {
    const all = Object.values(days).sort((a, b) => a.date < b.date ? 1 : -1);   // newest first
    // Whose is it? The name on the deposit, else the personal account it lands in.
    const named = ['person1', 'person2'].filter(p => names[p] && new RegExp(`\\b${names[p].replace(/[^a-z]/gi, '')}`, 'i').test(job));
    const landed = ['person1', 'person2'].filter(p => all[0].buckets.has(p));
    const person = named.length === 1 ? named[0] : landed.length === 1 ? landed[0] : null;
    if (!person) continue;
    // Two deposits within four days: the bigger one is the paycheck, the other is an extra.
    const side = all.filter(d => all.some(o => o !== d && apart(o.date, d.date) <= 4 && o.total > d.total));
    const checks = all.filter(d => !side.includes(d));
    const at = checks.findIndex((c, i) => checks[i + 1] && same(c.total, checks[i + 1].total, SAME));
    if (at < 0) continue;
    const usual = Math.min(checks[at].total, checks[at + 1].total);
    const mine = lines.filter(l => l.bucket === `income_${person}` && l.active !== false && l.cadence === 'biweekly' && (!l.end_date || l.end_date >= today));
    const line = mine.length === 1 ? mine[0] : null, before = num(line?.amount);
    const each = amount => ({ give: num(amount * split.give), save: num(amount * split.save) });
    // Deposits already divided between accounts follow the pay by themselves.
    const divided = checks[at].buckets.size > 1;

    if (line && before > 0 && !same(usual, before, SAME) && apart(checks[at].date, today) <= 45 && !answered(line, 'level', usual))
      found.push({ kind: 'change', person, line_id: line.id, usual, before, difference: num(usual - before), divided, each: each(usual) });

    const extras = [...side.map(d => ({ date: d.date, amount: d.total, divided: d.buckets.size > 1 })),
      ...checks.filter(c => c.total - usual >= Math.max(EXTRA, usual * 0.05)).map(c => ({ date: c.date, amount: num(c.total - usual), divided, onTop: true }))];
    for (const x of extras) {
      if (!line || x.amount < EXTRA || apart(x.date, today) > LOOKBACK || answered(line, 'extra', x.date)) continue;
      // Work paying back charges you already tagged is not a bonus.
      const owed = num(reimbursed.filter(r => r.date <= x.date && apart(r.date, x.date) <= 60).reduce((s, r) => s + Number(r.amount), 0));
      if (owed > 0 && same(owed, x.amount, 0.03)) continue;
      // The newest check could also be the first one after a raise. The next paycheck settles that.
      found.push({ kind: 'extra', person, line_id: line.id, date: x.date, amount: x.amount, divided: x.divided, each: each(x.amount), maybeRaise: !!x.onTop && x.date === checks[0].date });
    }
  }
  return found;
}
