import { useState, useEffect, useRef } from 'react';
import { cardColor, brand } from '../theme';
import { billsNeedingYou, openOwes, OWE, OWE_ACCOUNTS, todayNY } from '../flow';
import { payHeadline } from './PlanView';
import { fmt, fmtDate, fmtDay, relTime, dueText, dueColor, sortCards, type, Header, Field, Dot, Icon, Line, Problem, Disclosure, Sheet, Skeleton } from '../ui';

// ─── Cards: the screen Flip opens to ─────────────────────────────────────────
// Pick a card along the top; the panel under it answers one question: can this bill be
// paid, and what is left to move? Nothing here is marked by hand. Transfers and payments
// check themselves off when the bank shows them.

const BUCKETS = ['live', 'person1', 'person2', 'give', 'save'];
const EVERYDAY = BUCKETS;
const RARE = ['marriage_starter', 'venmo', 'reimbursed'];
const ownerOf = (b, label) => b === 'person1' || b === 'person2' ? `${label(b)}'s account` : label(b);
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '');

export default function CardsView(props) {
  const { theme, s, cards, summaries, loaded, loadProblem, snapshot, owed, flowLines, payNews, syncing, balancesAsOf, attention, items, refreshAll, bucketLabel, bucketColor, route, go } = props;
  const [showMoney, setShowMoney] = useState(false);
  const linked = sortCards(cards, summaries).filter(c => summaries[c.card_id]?.linked !== false);
  const first = useRef(null);   // the starting card stays put even when paying it changes the order
  if (!first.current && linked.length && summaries[linked[0].card_id]) first.current = linked[0].card_id;
  const picked = cards.find(c => c.card_id === route.cardId) || cards.find(c => c.card_id === first.current) || linked[0];
  const accounts = BUCKETS.filter(b => snapshot?.buckets?.[b] != null);
  const bills = billsNeedingYou(flowLines || [], snapshot?.buckets);
  const owes = openOwes(flowLines || []);
  const [owing, setOwing] = useState(null);         // the owed amount being added or changed
  const stuck = items.filter(i => attention[i.item_id]);
  const stale = balancesAsOf && Date.now() - new Date(balancesAsOf) > 36 * 3600000;
  const repay = (owed?.reimbursements || []).filter(i => i.status === 'pending');

  return (
    <>
      <Header brand theme={theme} go={go} s={s} />
      {loadProblem}
      {!loaded && !cards.length && <Skeleton theme={theme} heights={[92, 360]} />}
      {loaded && !loadProblem && !cards.length && <button style={s.primaryBtn} onClick={() => go('/settings')}>Add your first card</button>}

      {linked.length > 0 && <div role="group" aria-label="Cards" style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.min(linked.length, 3)}, minmax(0, 1fr))`, gap: 8, marginBottom: '1.5rem' }}>
        {cards.filter(c => linked.includes(c)).map(c => <Tile key={c.card_id} card={c} sm={summaries[c.card_id]} on={c === picked} theme={theme} onPick={() => go(`/card/${encodeURIComponent(c.card_id)}`, {}, { replace: true })} />)}
      </div>}

      {picked && <CardPanel key={picked.card_id} {...props} card={picked} />}

      {(payNews.length > 0 || stuck.length > 0 || bills.length > 0 || repay.length > 0 || owes.length > 0) && <>
        <h2 style={s.label}>Also needs you</h2>
        <div className="divided" style={{ ...s.card, padding: '0 1rem' }}>
          {stuck.map(i => <Need key={i.item_id} s={s} {...(attention[i.item_id] === 'login' ? { what: `Sign in to ${i.institution_name} again`, note: 'Its numbers have stopped updating', color: theme.danger } : { what: `Let ${i.institution_name} share statements`, note: 'Until then, Flip adds up the charges', color: theme.textMuted })} onClick={() => go('/settings')} theme={theme} />)}
          {payNews.map(n => <Need key={`${n.kind}${n.line_id}${n.date || ''}`} s={s} theme={theme} what={payHeadline(n, bucketLabel)} note="See what it changes" color={theme.textMuted} onClick={() => go('/plan')} />)}
          {owes.map(o => <Owed key={o.id} {...props} owe={o} onOpen={() => setOwing(o)} />)}
          {repay.map(i => <Need key={`${i.payoff_id}-${i.index}`} s={s} what={`Move ${fmt(i.amount)} from ${bucketLabel(i.from)} to ${bucketLabel(i.to)}`} note={`${bucketLabel(i.to)} covered a card for it on ${fmtDate(i.paid_at?.slice(0, 10))}`} color={theme.textMuted} />)}
          {bills.map(l => l.why === 'send' ? <Need key={l.id} s={s} what={`Send ${fmt(l.amount)} for ${l.name}`} note={dueText(l.days, l.next_due) + (l.paid_how ? `, ${l.paid_how}` : '')} color={dueColor(theme, l.days)} />
            : l.why === 'short' ? <Need key={l.id} s={s} what={`${bucketLabel(l.bucket)} is ${fmt(l.short)} short for ${l.name}`} note={`${fmt(l.amount)} comes out ${fmtDay(l.next_due)}`} color={theme.danger} />
            : <Need key={l.id} s={s} what={`${l.name} hasn't gone through`} note={`${fmt(l.amount)} was due ${fmtDay(l.next_due)}`} color={theme.danger} />)}
        </div>
      </>}
      {loaded && cards.length > 0 && <button onClick={() => setOwing({})} style={{ ...s.linkBtn, display: 'block' }}>Add money you owe</button>}
      {owing && <OweSheet {...props} owe={owing} onClose={() => setOwing(null)} />}

      {accounts.length > 0 && <div className="divided" style={{ ...s.card, padding: '0 1rem', marginTop: '1rem' }}>
        <Disclosure theme={theme} s={s} open={showMoney} onToggle={() => setShowMoney(v => !v)}>
          <span style={s.grow}>In your accounts</span><span style={{ ...s.num, fontWeight: 600 }}>{fmt(accounts.reduce((t, b) => t + Number(snapshot.buckets[b]), 0))}</span>
        </Disclosure>
        {showMoney && accounts.map(b => <div key={b} style={s.row}><Dot color={bucketColor(b)} /><span style={s.grow}>{bucketLabel(b)}</span><span style={s.num}>{fmt(snapshot.buckets[b])}</span></div>)}
      </div>}
      {cards.length > 0 && <button onClick={() => refreshAll(true, true)} disabled={syncing} style={{ ...s.linkBtn, ...(stale ? { color: theme.warning } : {}), display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, width: '100%', margin: 0 }}>
        <Icon name="refresh" size={16} className={syncing ? 'spin' : ''} />{syncing ? 'Checking your banks…' : balancesAsOf ? `Balances from ${relTime(balancesAsOf)}` : 'Check my banks'}
      </button>}
    </>
  );
}

// Money one account owes another. It leaves the list by itself once the bank shows the transfer.
function Owed({ theme, s, supabase, bucketLabel, loadFlow, showToast, owe, onOpen }) {
  const [tapped, setTapped] = useState();           // shows at once, then the save catches up
  const [busy, setBusy] = useState(false);
  const mark = async on => {
    if (busy) return;
    setBusy(true); setTapped(on ? todayNY() : null);
    const note = `${(owe.note || '').replace(/\s*\[sent:[^\]]+\]/, '')}${on ? ` [sent:${todayNY()}]` : ''}`.trim();
    const { error } = await supabase.from('flow_lines').update({ note }).eq('id', owe.id);
    if (error) { console.error(error); showToast("That didn't save. Try again."); } else await loadFlow();
    setTapped(undefined); setBusy(false);
  };
  return <Step s={s} theme={theme} status="waiting" amount={owe.amount} title={`${ownerOf(owe.from, bucketLabel)} to ${ownerOf(owe.to, bucketLabel)}`} note={owe.name} marked={tapped === undefined ? owe.marked : tapped} onMark={mark} onToggle={onOpen} />;
}

function OweSheet({ theme, s, supabase, session, bucketLabel, loadFlow, showToast, owe, onClose }) {
  const [form, setForm] = useState({ amount: owe.amount || '', from: owe.from || 'person1', to: owe.to || 'save', name: owe.name || '' });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const set = k => e => setForm({ ...form, [k]: e.target.value });
  const run = async (query, said) => {
    if (busy) return;
    setBusy(true); setFailed(false);
    const { error } = await query();
    if (error) { console.error(error); setFailed(true); return setBusy(false); }
    await loadFlow(); onClose(); showToast(said);
  };
  const save = e => {
    e.preventDefault();
    const row = { bucket: OWE, category: `${form.from}>${form.to}`, name: form.name.trim(), amount: Number(form.amount), cadence: 'once', updated_at: new Date().toISOString() };
    const lines = supabase.from('flow_lines');
    run(() => owe.id ? lines.update(row).eq('id', owe.id) : lines.insert({ ...row, user_id: session.user.id, start_date: todayNY(), active: true }), 'Saved');
  };
  const account = (k, label) => <Field label={label} theme={theme}><select style={s.input} value={form[k]} onChange={set(k)}>{OWE_ACCOUNTS.map(b => <option key={b} value={b}>{bucketLabel(b)}</option>)}</select></Field>;
  const same = form.from === form.to;
  return (
    <Sheet label="Money you owe" theme={theme} onClose={onClose}>
      <form onSubmit={save}>
        <h2 style={s.title}>Money you owe</h2>
        <Field label="Amount" theme={theme}><input style={s.input} required type="number" inputMode="decimal" min="0.01" step="0.01" value={form.amount} onChange={set('amount')} /></Field>
        <div className="pair">{account('from', 'From')}{account('to', 'To')}</div>
        <Field label="What for (optional)" theme={theme}><input style={s.input} value={form.name} maxLength={60} onChange={set('name')} /></Field>
        {same && <p style={{ ...s.hint, margin: '0 0 0.75rem' }}>Pick two different accounts.</p>}
        {failed && <div role="alert" style={s.error}>That didn't save. Try again.</div>}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button type="submit" disabled={busy || same} style={s.primaryBtn}>Save</button>
          <button type="button" onClick={onClose} style={s.secondaryBtn}>Cancel</button>
          {owe.id && <button type="button" disabled={busy} onClick={() => run(() => supabase.from('flow_lines').delete().eq('id', owe.id), 'Removed')} style={{ ...s.linkBtn, color: theme.danger, marginLeft: 'auto' }}>Remove</button>}
        </div>
      </form>
    </Sheet>
  );
}

const Need = ({ s, theme, what, note, color, onClick }) => {
  const body = <div style={s.grow}><div style={{ fontWeight: 600 }}>{what}</div><div style={{ fontSize: type.sm, color }}>{note}</div></div>;
  return onClick ? <button onClick={onClick} style={{ ...s.row, ...s.rowBtn }}>{body}<Icon name="right" size={18} color={theme.textMuted} /></button> : <div style={s.row}>{body}</div>;
};

function Tile({ card, sm, on, theme, onPick }) {
  const paid = !!sm?.completed, clear = !paid && sm && sm.statement.amount <= 0, days = sm?.readiness?.days_until_due;
  const quiet = on ? brand.ink : theme.textMuted;
  return (
    <button onClick={onPick} aria-pressed={on} style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 10, minHeight: 104, padding: '0.75rem', border: 'none', borderRadius: 16, textAlign: 'left', cursor: 'pointer', background: on ? brand.blue : theme.cardBg, color: on ? brand.ink : theme.text }}>
      <span style={{ display: 'block' }}>
        <span aria-hidden="true" style={{ display: 'block', width: 26, height: 17, borderRadius: 4, background: cardColor(theme, card), marginBottom: 6 }} />
        <span style={{ display: 'block', fontSize: type.sm, fontWeight: 600, lineHeight: 1.2 }}>{card.label}</span>
      </span>
      {sm && <span style={{ fontSize: type.sm, display: 'flex', alignItems: 'center', gap: 4, color: !on && !paid && !clear && days <= 3 ? dueColor(theme, days) : quiet }}>
        {paid ? <><Icon name="check" size={16} />Paid</> : clear ? 'Nothing due' : days == null ? '' : days < 0 ? 'Late' : days === 0 ? 'Today' : fmtDate(sm.period?.due)}
      </span>}
    </button>
  );
}

// ─── The picked card ─────────────────────────────────────────────────────────
function CardPanel({ theme, s, api, card, summaries, loaded, syncing, reloadCard, bucketLabel, bucketColor, showToast, route, go }) {
  const { query } = route, id = card.card_id, home = `/card/${encodeURIComponent(id)}`;
  const range = isDate(query.start) && isDate(query.end) ? { start: query.start, end: query.end } : null;   // null = the statement due now
  const [past, setPast] = useState(null);
  const [pastError, setPastError] = useState(false);
  const [history, setHistory] = useState(null);
  const [busy, setBusy] = useState('');
  const [failed, setFailed] = useState(false);
  const [sorting, setSorting] = useState(false);
  const [picker, setPicker] = useState(null);       // one charge being moved
  const [open, setOpen] = useState('');
  const [tapped, setTapped] = useState({});
  const saves = useRef(Promise.resolve()), waiting = useRef(0);

  // Past statements arrive together, ahead of time, so tapping a bar shows it at once.
  const ready = useRef({});
  const loadAhead = async () => {
    const mine = ready.current = {};   // an older answer fills an object nobody reads any more
    try { (await api(`payoff/${id}/past`)).statements.forEach(st => { mine[`${st.period.start} ${st.period.end}`] = st; }); } catch (e) { console.error(e); }
  };
  const latest = useRef(0);
  const loadPast = async (fresh) => {
    const n = ++latest.current, held = range && !fresh ? ready.current[`${range.start} ${range.end}`] : null;
    setPast(p => held || (fresh ? p : null)); setPastError(false); if (!fresh) setOpen('');
    if (!range || held) return;
    try { const j = await api(`payoff/${id}?start=${range.start}&end=${range.end}`); if (n === latest.current) setPast(j); }
    catch (e) { console.error(e); if (n === latest.current) setPastError(true); }
  };
  useEffect(() => { loadPast(); }, [range?.start, range?.end]);
  // New bank data can check off old moves, so what was loaded ahead is loaded again.
  useEffect(() => { if (syncing) return; loadAhead().then(() => { if (range) loadPast(true); }); }, [syncing]);
  const loadHistory = async () => { try { const list = (await api(`payoff/${id}/statements`)).statements; const from = list.findIndex(h => h.amount > 0); setHistory(from < 0 ? [] : list.slice(from)); } catch (e) { console.error(e); setHistory([]); } };
  useEffect(() => { loadHistory(); }, []);

  const data = range ? past : summaries[id];
  const reload = async () => { ready.current = {}; await (range ? loadPast(true) : reloadCard(card)); loadAhead(); };
  // One save at a time, and it says so when it fails.
  const act = async (name, fn) => {
    if (busy) return;
    setBusy(name); setFailed(false);
    try { await fn(); } catch (e) { console.error(e); setFailed(true); }
    setBusy('');
  };
  if (!data) return pastError ? <Problem s={s} onRetry={loadPast}>Couldn't load this statement.</Problem> : (loaded && !range ? <Problem s={s} onRetry={() => act('load', () => reloadCard(card))}>Couldn't load this card.</Problem> : <Skeleton theme={theme} heights={[330]} />);

  const { statement: st, completed: paid, payment, routing, reimbursed_split: split, period } = data;
  // Your own marks show the moment you tap; the save follows, one at a time so none is lost.
  const keyOf = m => m === 'pay' ? 'pay' : `${m.kind || 'transfer'}:${m.from}>${m.to}`;
  const withTap = m => { const t = tapped[`${period.end} ${keyOf(m)}`]; return t === undefined ? m : { ...m, marked: t }; };
  const mark = (m, amount, on) => {
    const slot = `${period.end} ${keyOf(m)}`;
    setTapped(t => ({ ...t, [slot]: on ? new Date().toLocaleDateString('en-CA') : null })); setFailed(false);
    const body = { card_id: id, period_start: period.start, period_end: period.end, due_date: period.due, key: keyOf(m), amount, marked: on };
    waiting.current += 1;
    saves.current = saves.current.then(() => api('payoff/mark', body)).catch(e => { console.error(e); setFailed(true); setTapped(t => { const n = { ...t }; delete n[slot]; return n; }); })
      .then(async () => { waiting.current -= 1; if (waiting.current) return; await reload().catch(console.error); if (!waiting.current) setTapped({}); });
  };
  const transfers = data.transfers.map(withTap), payMarked = tapped[`${period.end} pay`] === undefined ? data.payment_marked : tapped[`${period.end} pay`];
  const owner = b => ownerOf(b, bucketLabel);
  const payer = owner(data.paying_bucket);
  const toSort = data.transactions.filter(t => t.needs_review);
  const owes = !paid && !range && st.amount > 0;   // there is something to do for this statement
  const paidBack = paid ? (routing?.reimbursements || []).map(r => withTap({ ...r, status: r.status === 'done' ? 'done' : 'waiting' })) : [];
  const moves = [...transfers, ...paidBack];
  const showMoves = owes || moves.length > 0;       // kept after paying, so you can see what was moved and what was missed
  const missing = moves.some(t => t.status !== 'done');
  const base = { card_id: id, period_start: period.start, period_end: period.end, due_date: period.due };
  // Every pick also teaches Flip that merchant, so it asks less next month.
  const allocate = (txn, bucket) => api('payoff/allocate', { plaid_transaction_id: txn.plaid_transaction_id, bucket, card_id: null });
  const setFront = (front) => act('front', async () => { await api('payoff/route', { ...base, front }); await reload(); });
  const toggle = k => setOpen(open === k ? '' : k);

  return (
    <section>
      {failed && <Problem s={s}>That didn't save. Try again.</Problem>}
      <div className="cols">
        <div>
          <Verdict {...{ theme, s, range, bucketLabel, payMarked }} data={{ ...data, transfers }} />
          {owes && <Gauge {...{ theme, s, data, payer, bucketColor, bucketLabel }} />}

          {toSort.length > 0 && <button onClick={() => setSorting(true)} style={{ ...s.primaryBtn, width: '100%', marginBottom: '1rem' }}>Sort {toSort.length} {range || paid ? '' : 'new '}charge{toSort.length === 1 ? '' : 's'}</button>}

          {showMoves && <div style={{ ...s.card, padding: '0.25rem 1rem' }}>
            <div className="divided">
              {moves.map((t, i) => <Step key={i} s={s} theme={theme} status={t.status} amount={t.amount} open={open === `move${i}`} onToggle={() => toggle(`move${i}`)} covers={covered(t, data)} marked={t.marked} onMark={on => mark(t, t.amount, on)} title={`${owner(t.from)} to ${owner(t.to)}`}
                note={t.status === 'done' ? `Arrived ${fmtDate(t.date)}${t.moved ? ` as ${fmt(t.moved)}` : ''}` : t.status === 'pending' ? 'On its way' : t.kind === 'reimbursement' ? `Pays ${bucketLabel(t.to)} back` : t.kind === 'front' ? `Covering for ${bucketLabel(t.fronted_for)}` : range || paid ? 'Not seen at the bank' : routing?.slow_sources?.includes(t.from) ? 'Takes days to clear' : ''} />)}
              <Step s={s} theme={theme} status={paid ? 'done' : payment?.status || 'waiting'} amount={paid?.statement_amount ?? st.amount} title={`Pay ${card.label}`} marked={payMarked} onMark={on => mark('pay', st.amount, on)} note={paid ? `Paid ${fmtDate(String(paid.paid_at).slice(0, 10))}` : payment ? 'On its way' : `From ${payer}`} />
            </div>
            {split && <p style={s.hint}>Includes {fmt(split.total)} reimbursed through your paycheck.</p>}
            {owes && routing?.can_front && <button disabled={!!busy} onClick={() => setFront(!routing.front_from)} style={s.linkBtn}>{routing.front_from ? 'Use Marriage Starter directly' : 'Need the cash now? Use Save first'}</button>}
          </div>}
          {(owes || (showMoves && missing)) && <p style={{ ...s.hint, margin: '0 0 1.5rem' }}>Tap a circle once you've sent it. It turns green when the bank shows it.</p>}
        </div>

        <div>
          {history?.length > 0 && <History {...{ theme, s, history, card }} current={summaries[id]} selected={range?.end || period.end}
            onPick={(w, isNow) => go(home, isNow ? {} : { start: w.start, end: w.end }, { replace: true })} />}
          <div className="divided" style={{ ...s.card, padding: '0 1rem' }}>
            <Disclosure theme={theme} s={s} open={open === 'charges'} onToggle={() => toggle('charges')}><span style={s.grow}>{data.transactions.length} charge{data.transactions.length === 1 ? '' : 's'}</span></Disclosure>
            {open === 'charges' && data.transactions.map(t => (
              <div key={t.plaid_transaction_id} style={s.row}>
                <div style={s.grow}><div style={s.clip}>{t.merchant_name || t.name}</div><div style={s.hint}>{fmtDate(t.date)}{t.source === 'guess' ? ', Flip sorted this' : ''}</div></div>
                <Amount n={t.amount} theme={theme} s={s} />
                <button onClick={() => setPicker(t)} aria-label={`Change bucket for ${t.merchant_name || t.name}, now ${bucketLabel(t.bucket)}`} style={{ ...s.chip, padding: '0 0.6rem', minWidth: 84 }}><Dot color={t.needs_review ? 'transparent' : bucketColor(t.bucket)} />{t.needs_review ? 'Sort' : bucketLabel(t.bucket)}</button>
              </div>
            ))}
            <Disclosure theme={theme} s={s} open={open === 'fix'} onToggle={() => toggle('fix')}><span style={s.grow}>Something look wrong?</span></Disclosure>
            {open === 'fix' && <Fix key={`${period.start}${st.amount}`} {...{ theme, s, data, payer, busy }}
              onSave={f => act('statement', async () => { await api('payoff/statement', { ...base, period_start: f.start, period_end: f.end, statement_amount: Number(f.amount) }); if (range) go(home, {}, { replace: true }); await reloadCard(card); loadHistory(); showToast('Statement corrected'); })}
              onPaid={() => act('complete', async () => { await api('payoff/complete', { ...base, statement_amount: st.amount, allocations: data.totals, transfers: [...transfers, ...(routing?.reimbursements || [])] }); await reload(); showToast('Got it'); })} />}
          </div>
        </div>
      </div>

      {picker && <Sheet label="Choose a bucket" theme={theme} onClose={() => setPicker(null)}>
        <Charge txn={picker} theme={theme} s={s} />
        <Buckets {...{ theme, s, bucketLabel, bucketColor }} value={picker.needs_review ? null : picker.bucket} onPick={b => { const t = picker; setPicker(null); act('allocate', async () => { await allocate(t, b); await reload(); }); }} />
      </Sheet>}
      {sorting && <SortCharges queue={toSort} {...{ theme, s, bucketLabel, bucketColor }} onPick={allocate}
        onClose={(n) => { setSorting(false); if (n) act('sort', async () => { await reload(); showToast(`${n} sorted`); }); }} />}
    </section>
  );
}

// The answer in a few words.
function Verdict({ theme, s, data, range, bucketLabel, payMarked }) {
  const { readiness: rd, statement: st, completed: paid, payment, transfers, period } = data;
  const left = transfers.filter(t => t.status === 'waiting' && !t.marked).reduce((n, t) => n + t.amount, 0);
  const [text, color] = paid ? ['Paid', theme.success]
    : range ? [fmt(st.amount), theme.text]
    : st.amount <= 0 ? ['Nothing due', theme.success]
    : payment ? ['Payment on its way', theme.success]
    : payMarked ? ['Waiting on the bank', theme.text]
    : rd.after_payment == null ? ['No balance yet', theme.text]
    : rd.short ? [`${fmt(-rd.after_payment)} short`, theme.danger]
    : left > 0 ? [`Move ${fmt(left)}`, theme.text] : ['Ready to pay', theme.success];
  return (
    <div style={{ marginBottom: '1.25rem' }}>
      <h2 style={{ fontSize: type.hero, fontWeight: 700, lineHeight: 1.1, margin: 0, color, fontVariantNumeric: 'tabular-nums' }}>{text}</h2>
      {paid ? <div style={{ color: theme.textMuted }}>{fmt(paid.statement_amount)} on {fmtDay(String(paid.paid_at).slice(0, 10))}{paid.seen_on ? `, seen on the ${paid.seen_on === 'card' ? 'card' : `${bucketLabel(data.paying_bucket)} account`}` : ''}</div>
        : range ? <div style={{ color: theme.textMuted }}>{fmtDate(period.start)} to {fmtDate(period.end)}{st.amount > 0 ? '. No payment seen.' : ''}</div>
        : st.amount > 0 && <div style={{ color: dueColor(theme, rd.days_until_due) }}>{dueText(rd.days_until_due, period.due)}</div>}
      {paid && left > 0 && <div style={{ color: theme.warning }}>{fmt(left)} still to move</div>}
      {!paid && !range && st.amount > 0 && !payment && rd.below_cushion && <div style={{ color: theme.warning }}>Leaves {fmt(rd.after_payment)}, under your {fmt(rd.cushion)} cushion</div>}
    </div>
  );
}

// Two bars on one scale: the bill, and the money there to pay it. A gap is a shortfall.
function Gauge({ theme, s, data, payer, bucketColor, bucketLabel }) {
  const { readiness: rd, statement: st } = data;
  if (rd.after_payment == null) return null;
  const coming = data.transfers.filter(t => t.status !== 'done');
  // Same math as the verdict, so the picture and the words can never disagree.
  const total = Math.max(0, rd.after_payment + st.amount), have = Math.max(0, total - coming.reduce((n, t) => n + t.amount, 0));
  const scale = Math.max(st.amount, total) || 1, w = n => `${(n / scale) * 100}%`;
  const bar = { height: 30, borderRadius: 8, minWidth: 3 };
  const row = (label, value, children) => <div style={{ marginBottom: '0.9rem' }}><div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 4 }}><span>{label}</span><span style={{ ...s.num, fontWeight: 600 }}>{value}</span></div><div style={{ display: 'flex', gap: 3 }}>{children}</div></div>;
  return (
    <div style={{ ...s.card, paddingBottom: '0.35rem' }}>
      {row('The bill', fmt(st.amount), <div style={{ ...bar, width: w(st.amount), background: theme.textMuted }} />)}
      {row(coming.length ? `${payer}, after moves` : payer, fmt(total), <>
        {have > 0 && <div title={`${payer} now: ${fmt(have)}`} style={{ ...bar, width: w(have), background: bucketColor(data.paying_bucket) }} />}
        {coming.map((t, i) => <div key={i} title={`From ${bucketLabel(t.from)}: ${fmt(t.amount)}`} style={{ ...bar, width: w(t.amount), background: bucketColor(t.from) }} />)}
        {rd.short && <div style={{ ...bar, flex: 1, border: `2px dashed ${theme.danger}` }} />}
      </>)}
      {coming.length > 0 && <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 14px', marginBottom: '0.75rem', fontSize: type.sm, color: theme.textMuted }}>
        {[[data.paying_bucket, 'Already there', have], ...coming.map(t => [t.from, `From ${bucketLabel(t.from)}`, t.amount])].map(([b, label], i) => <span key={i} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Dot color={bucketColor(b)} />{label}</span>)}
        {rd.short && <span style={{ color: theme.danger }}>Missing {fmt(-rd.after_payment)}</span>}
      </div>}
      {st.source === 'window' && <p style={s.hint}>The bank hasn't sent this statement's total yet, so this adds up your charges.</p>}
    </div>
  );
}

// An empty ring, a half ring while the bank processes it, a filled check when it lands.
// Tap a move to see the charges it covers.
// The circle: empty, grey once you say you sent it, half green while the bank works on it, green when it lands.
function Step({ s, theme, status, title, note, amount, covers, open, onToggle, marked, onMark }) {
  const done = status === 'done', mine = status === 'waiting' && !!marked;
  const old = mine && Date.now() - new Date(`${marked}T12:00:00`) > 5 * 86400000;
  const shown = mine ? `Marked ${fmtDate(marked)}, ${old ? 'the bank still isn\'t showing it' : 'waiting for the bank'}` : note;
  const circle = (
      <svg role="img" aria-label={done ? 'Done' : status === 'pending' ? 'On its way' : mine ? 'Marked, waiting for the bank' : 'Not yet'} width="24" height="24" viewBox="0 0 24 24" fill="none" style={{ flex: '0 0 auto' }}>
        <circle cx="12" cy="12" r="10" stroke={done || status === 'pending' ? theme.success : theme.textMuted} strokeWidth="2" fill={done ? theme.success : mine ? theme.textMuted : 'none'} />
        {status === 'pending' && <path d="M12 6a6 6 0 0 1 0 12z" fill={theme.success} />}
        {(done || mine) && <path d="M7.5 12.5l3 3 6-6.5" stroke={theme.cardBg} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />}
      </svg>
  );
  const dot = status === 'waiting' && onMark
    ? <button onClick={() => onMark(!marked)} aria-pressed={mine} aria-label={`${title}, sent`} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flex: '0 0 auto', width: 44, height: 44, margin: '0 -10px', padding: 0, background: 'none', border: 'none', cursor: 'pointer' }}>{circle}</button>
    : circle;
  const line = (
    <>
      <div style={{ ...s.grow, color: done ? theme.textMuted : theme.text }}><div>{title}</div>{shown && <div style={{ ...s.hint, ...(old ? { color: theme.warning } : {}) }}>{shown}</div>}</div>
      <span style={{ ...s.num, fontSize: type.lg, fontWeight: 700, color: done ? theme.textMuted : theme.text }}>{fmt(amount)}</span>
      {(covers || onToggle) && <Icon name={open ? 'down' : 'right'} size={18} color={theme.textMuted} />}
    </>
  );
  if (!covers && !onToggle) return <div style={{ ...s.row, minHeight: 60 }}>{dot}{line}</div>;
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: s.row.gap }}>{dot}<button onClick={onToggle} aria-expanded={covers ? open : undefined} style={{ ...s.row, ...s.rowBtn, flex: 1, minWidth: 0, minHeight: 60 }}>{line}</button></div>
      {open && covers && <ul style={{ listStyle: 'none', margin: 0, padding: '0 0 0.75rem 36px' }}>
        {covers.map(c => <li key={c.id} style={{ display: 'flex', gap: 12, padding: '0.35rem 0' }}>
          <div style={s.grow}><div style={s.clip}>{c.name}</div><div style={s.hint}>{fmtDate(c.date)}{c.share ? `, ${c.share}% of ${fmt(c.full)} reimbursed in your paycheck` : ''}</div></div><Amount n={c.amount} theme={theme} s={s} />
        </li>)}
      </ul>}
    </div>
  );
}

// The charges behind one move: its bucket's own, plus that bucket's share of anything work paid back.
function covered(move, data) {
  const bucket = move.fronted_for || move.from, split = data.reimbursed_split;
  const share = split && { give: split.give_pct, save: split.save_pct, live: 1 - split.give_pct - split.save_pct }[bucket];
  return data.transactions.flatMap(t => {
    const base = { id: t.plaid_transaction_id, name: t.merchant_name || t.name, date: t.date };
    if (t.bucket === bucket) return [{ ...base, amount: Number(t.amount) }];
    return share && t.bucket === 'reimbursed' ? [{ ...base, amount: Math.round(Number(t.amount) * share * 100) / 100, full: Number(t.amount), share: Math.round(share * 100) }] : [];
  });
}

// Every statement at once: taller is more. Tap one to open it.
function History({ theme, s, history, card, current, selected, onPick }) {
  const list = history.map((h, i) => i === history.length - 1 && current ? { start: current.period.start, end: current.period.end, amount: current.statement.amount } : h);
  const max = Math.max(...list.map(h => h.amount), 1);
  return (
    <div style={s.card}>
      <h3 style={s.title}>Statements</h3>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${list.length}, minmax(0, 1fr))`, gap: 4 }}>
        {list.map((h, i) => {
          const on = h.end === selected;
          return (
            <button key={h.end} aria-pressed={on} aria-label={`${card.label} statement ending ${fmtDay(h.end)}, ${fmt(h.amount)}`} onClick={() => onPick(h, i === list.length - 1)}
              style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', alignItems: 'center', gap: 4, height: 132, padding: 0, background: 'none', border: 'none', color: on ? theme.text : theme.textMuted, fontSize: type.xs, fontWeight: on ? 600 : 400, cursor: 'pointer' }}>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>${Math.round(h.amount).toLocaleString('en-US')}</span>
              <span style={{ width: '100%', maxWidth: 40, height: Math.max(3, (Math.max(0, h.amount) / max) * 76), borderRadius: 6, background: on ? theme.accent : theme.border }} />
              <span>{fmtDate(h.end)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// The way out when the bank data is wrong or slow.
function Fix({ theme, s, data, payer, busy, onSave, onPaid }) {
  const { period, statement: st, current_balance: now } = data;
  const [form, setForm] = useState({ amount: st.entered ?? st.amount, start: period.start, end: period.end });
  const set = k => e => setForm({ ...form, [k]: e.target.value });
  return (
    <div style={{ padding: '0.75rem 0' }}>
      {Math.abs(st.difference) > 0.5 && <p style={{ ...s.hint, margin: '0 0 0.75rem' }}>The statement is {fmt(Math.abs(st.difference))} {st.difference > 0 ? 'more' : 'less'} than these charges. {payer} covers the difference.</p>}
      {now != null && <Line s={s} label="On the card today" value={fmt(now)} style={{ marginBottom: '0.75rem' }} />}
      {st.source !== 'bank' && <form onSubmit={e => { e.preventDefault(); onSave(form); }}>
        <Field label="Statement balance" theme={theme}><input style={s.input} required type="number" inputMode="decimal" min="0" step="0.01" value={form.amount} onChange={set('amount')} /></Field>
        <div className="pair">
          <Field label="First day" theme={theme}><input style={s.input} required type="date" value={form.start} onChange={set('start')} /></Field>
          <Field label="Last day" theme={theme}><input style={s.input} required type="date" value={form.end} onChange={set('end')} /></Field>
        </div>
        <button type="submit" disabled={!!busy} style={s.secondaryBtn}>Correct the statement</button>
      </form>}
      {!data.completed && <button onClick={onPaid} disabled={!!busy} style={{ ...s.linkBtn, display: 'block', marginTop: '0.5rem' }}>It's paid, but the bank isn't showing it</button>}
    </div>
  );
}

const Amount = ({ n, theme, s, style }) => <span style={{ ...s.num, color: n < 0 ? theme.success : theme.text, ...style }}>{n < 0 ? '+' : ''}{fmt(Math.abs(n))}</span>;

const Charge = ({ txn, theme, s }) => {
  const squash = v => (v || '').toLowerCase().replace(/[^a-z]/g, '');
  const bankText = txn.merchant_name && txn.name && !squash(txn.name).includes(squash(txn.merchant_name).slice(0, 5));   // only when it adds a clue
  return (
    <div style={{ marginBottom: '1.25rem' }}>
      <div style={{ fontSize: type.lg, fontWeight: 600 }}>{txn.merchant_name || txn.name}</div>
      <Amount n={txn.amount} theme={theme} s={s} style={{ display: 'block', textAlign: 'left', fontSize: type.xxl, fontWeight: 700, lineHeight: 1.2 }} />
      <div style={{ color: theme.textMuted }}>{txn.amount < 0 ? 'Refund, ' : ''}{fmtDay(txn.date)}</div>
      {bankText && <div style={{ ...s.hint, fontFamily: 'ui-monospace, monospace' }}>{txn.name}</div>}
      <h2 style={{ ...s.title, margin: '1.25rem 0 0' }}>{txn.amount < 0 ? 'Who gets this back?' : 'Who pays for this?'}</h2>
    </div>
  );
};

// Five everyday choices; the three rare ones stay behind "Something else".
function Buckets({ theme, s, bucketLabel, bucketColor, value, onPick, disabled }) {
  const [more, setMore] = useState(RARE.includes(value));
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      {[...EVERYDAY, ...(more ? RARE : [])].map(b => (
        <button key={b} disabled={disabled} onClick={() => onPick(b)} aria-pressed={value === b} style={{ ...s.secondaryBtn, minHeight: 50, display: 'flex', alignItems: 'center', gap: 12, textAlign: 'left', ...(value === b ? { background: theme.cardBgElevated, borderColor: theme.accent } : {}) }}>
          <Dot color={bucketColor(b)} />{bucketLabel(b)}{value === b && <span style={{ marginLeft: 'auto' }}><Icon name="check" size={18} /></span>}
        </button>
      ))}
      {!more && <button onClick={() => setMore(true)} style={s.linkBtn}>Something else</button>}
    </div>
  );
}

// One charge at a time. A bucket Flip already suspects is ticked; tapping it confirms.
function SortCharges({ queue, theme, s, bucketLabel, bucketColor, onPick, onClose }) {
  const [items] = useState(queue);
  const [i, setI] = useState(0);
  const [picks, setPicks] = useState({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const done = (p = picks) => onClose(Object.keys(p).length);
  const forward = (p) => i + 1 < items.length ? setI(i + 1) : done(p);
  const pick = async (b) => {
    if (busy) return;
    setBusy(true); setFailed(false);
    try { await onPick(txn, b); const p = { ...picks, [txn.plaid_transaction_id]: b }; setPicks(p); forward(p); }
    catch (e) { console.error(e); setFailed(true); }
    setBusy(false);
  };
  const txn = items[i], id = txn.plaid_transaction_id;
  return (
    <Sheet label="Sort charges" theme={theme} onClose={() => done()}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', alignItems: 'center', marginBottom: '0.5rem' }}>
        <span>{i > 0 && <button onClick={() => setI(i - 1)} style={s.linkBtn}>Back</button>}</span>
        <span style={s.hint}>{i + 1} of {items.length}</span>
        <button onClick={() => done()} style={{ ...s.linkBtn, justifySelf: 'end' }}>Close</button>
      </div>
      <Charge txn={txn} theme={theme} s={s} />
      <Buckets key={id} {...{ theme, s, bucketLabel, bucketColor }} disabled={busy} value={picks[id] || (txn.source === 'rule' ? txn.bucket : null)} onPick={pick} />
      {failed && <div role="alert" style={{ ...s.error, margin: '0.5rem 0 0' }}>That didn't save. Tap it again.</div>}
      <button onClick={() => forward()} disabled={busy} style={{ ...s.linkBtn, width: '100%', margin: 0, color: theme.textMuted }}>{picks[id] ? 'Next' : 'Skip'}</button>
    </Sheet>
  );
}
