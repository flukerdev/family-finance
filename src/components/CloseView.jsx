import { useState, useEffect, useRef } from 'react';
import { cardColor } from '../theme';
import { fmt, fmtDate, fmtDay, relTime, sentenceCase, dueText, dueColor, sortCards, type, Header, Field, Dot, Icon, Bar, Disclosure, Segmented, Sheet, Skeleton } from '../ui';

// ─── Close view: Payoff (per card) + P&L (per calendar month) ────────────────
// Everything here reads from /api/payoff/* and /api/pnl. Money never moves.

const BUCKET_ORDER = ['live', 'person1', 'person2', 'give', 'save', 'marriage_starter', 'venmo', 'reimbursed'];
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
const today = () => new Date().toLocaleDateString('en-CA');
const shiftMonth = (ymd, n) => { const d = new Date(`${ymd}T00:00:00`); d.setMonth(d.getMonth() + n); return d.toLocaleDateString('en-CA'); };
const addDays = (ymd, n) => { const d = new Date(`${ymd}T00:00:00`); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };

export default function CloseView(props) {
  const { theme, route, go } = props;
  const tab = route.query.tab === 'pnl' ? 'pnl' : 'payoff';
  return (
    <>
      <Header title="Close" theme={theme} right={
        <Segmented label="Close section" theme={theme} value={tab} onChange={k => go('/close', k === 'pnl' ? { tab: 'pnl' } : {}, { replace: true })} options={[['payoff', 'Payoff'], ['pnl', 'P&L']]} />} />
      {tab === 'payoff' ? <Payoff {...props} /> : <Pnl {...props} />}
    </>
  );
}

// JSON in, JSON out, and an error whenever the server says no.
const makeApi = (authFetch, apiUrl) => async (path, body, method = body ? 'POST' : 'GET') => {
  const r = await authFetch(`${apiUrl}/api/${path}`, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `${path} failed (${r.status})`);
  return j;
};

// ─── Payoff ──────────────────────────────────────────────────────────────────
function Payoff({ theme, s, authFetch, apiUrl, cards, summaries, loaded, loadProblem, bucketLabel, bucketColor, onRefresh, showToast, route, go }) {
  const api = makeApi(authFetch, apiUrl);
  const { query } = route;
  const cardId = cards.some(c => c.card_id === query.card) ? query.card : sortCards(cards, summaries)[0]?.card_id;
  const range = isDate(query.start) && isDate(query.end) ? { start: query.start, end: query.end } : null;   // null = current statement
  const [data, setData] = useState(null);
  const [error, setError] = useState('');           // the payoff itself could not load
  const [failed, setFailed] = useState('');         // something you just did was not saved
  const [busy, setBusy] = useState('');             // which action is running
  const [picker, setPicker] = useState(null);       // charge being moved to another bucket
  const [reviewing, setReviewing] = useState(false);
  const [statement, setStatement] = useState(null); // { amount, start, end } while editing
  const [showCharges, setShowCharges] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [rules, setRules] = useState(null);
  const [owed, setOwed] = useState([]);             // pending repayments to Save

  // Keep the starting card put: paying it would otherwise make another card "next" mid-task.
  useEffect(() => { if (loaded && cardId && query.card !== cardId) go('/close', { ...query, card: cardId }, { replace: true }); }, [loaded, cardId]);

  const latest = useRef(0);   // ignore answers for a card you have already moved off
  const load = async () => {
    if (!cardId) return;
    const id = ++latest.current;
    setError('');
    try {
      const j = await api(`payoff/${cardId}${range ? `?start=${range.start}&end=${range.end}` : ''}`);
      if (id === latest.current) setData(j);
    } catch (e) { console.error(e); if (id === latest.current) { setData(null); setError("Couldn't load this card."); } }
  };
  useEffect(() => { setData(null); setStatement(null); setFailed(''); load(); }, [cardId, range?.start, range?.end]);

  const loadOwed = async () => { try { setOwed((await api('payoff/reimbursements')).reimbursements.filter(i => i.status === 'pending')); } catch (e) { console.error(e); } };
  useEffect(() => { loadOwed(); }, []);
  const loadRules = async () => { try { setRules((await api('payoff/rules')).rules || []); } catch (e) { console.error(e); setFailed("Couldn't load the rules. Try again."); } };
  useEffect(() => { if (showRules) loadRules(); }, [showRules]);

  // Runs one save at a time and says so when it fails.
  const act = async (name, fn) => {
    if (busy) return;
    setBusy(name); setFailed('');
    try { await fn(); } catch (e) { console.error(e); setFailed("That didn't save. Try again."); await load(); }
    finally { setBusy(''); }
  };
  const period = () => ({ card_id: cardId, period_start: data.period.start, period_end: data.period.end, due_date: data.period.due });

  // Every decision also teaches a merchant rule (save_rule defaults true server-side).
  const allocate = (txn, bucket) => api('payoff/allocate', { plaid_transaction_id: txn.plaid_transaction_id, bucket, card_id: null });
  const setFront = (front) => act('front', async () => { await api('payoff/route', { ...period(), front }); await load(); });
  const markRepaid = (item) => act(`repaid${item.payoff_id}-${item.index}`, async () => { await api('payoff/reimbursements/done', { payoff_id: item.payoff_id, index: item.index }); await loadOwed(); showToast('Marked repaid'); });
  const deleteRule = (rule) => act(`rule${rule.id}`, async () => { await api(`payoff/rules/${rule.id}`, null, 'DELETE'); await Promise.all([loadRules(), load()]); });
  const saveStatement = (e) => {
    e.preventDefault();
    act('statement', async () => {
      await api('payoff/statement', { ...period(), period_start: statement.start, period_end: statement.end, statement_amount: Number(statement.amount) });
      setStatement(null);
      if (range) go('/close', { card: cardId }, { replace: true }); else await load();
    });
  };
  const complete = () => act('complete', async () => {
    await api('payoff/complete', { ...period(), statement_amount: data.statement.amount, allocations: data.totals, transfers: [...data.transfers, ...(data.routing?.reimbursements || [])] });
    await Promise.all([load(), loadOwed()]); showToast(`${card.label} marked paid`);
  });
  const refresh = () => act('refresh', async () => { await onRefresh(); await load(); });
  const stepPeriod = (dir) => {
    const { start, end } = data.period;
    go('/close', { card: cardId, ...(dir < 0 ? { start: shiftMonth(start, -1), end: addDays(start, -1) } : { start: addDays(end, 1), end: shiftMonth(end, 1) }) }, { replace: true });
  };

  if (!cards.length) return loadProblem || (loaded ? <button style={s.primaryBtn} onClick={() => go('/settings')}>Add a card</button> : <Skeleton theme={theme} heights={[44, 280]} />);

  const card = cards.find(c => c.card_id === cardId);
  const toSort = data ? data.transactions.filter(t => t.needs_review) : [];

  return (
    <>
      <div style={{ display: 'flex', gap: 8, overflowX: 'auto', margin: '0 -1rem 0.5rem', padding: '3px 1rem', scrollbarWidth: 'none' }}>
        {cards.map(c => (
          <button key={c.card_id} aria-pressed={c.card_id === cardId} ref={el => { if (el && c.card_id === cardId) el.scrollIntoView({ inline: 'nearest', block: 'nearest' }); }}
            onClick={() => go('/close', { card: c.card_id }, { replace: true })} style={{ ...s.chip, ...(c.card_id === cardId ? s.chipActive : {}) }}>
            <Dot card color={cardColor(theme, c)} />{c.label}
          </button>
        ))}
      </div>

      {failed && <div role="alert" style={s.error}>{failed}</div>}
      {error && <div role="alert" style={{ ...s.error, display: 'flex', alignItems: 'center' }}><span style={s.grow}>{error}</span><button style={s.linkBtn} onClick={load}>Try again</button></div>}
      {!data && !error && <Skeleton theme={theme} heights={[290, 180]} />}

      {data && <div className="cols">
        <div>
          <Readiness {...{ theme, s, data, range, bucketLabel, busy, statement, setStatement, saveStatement, stepPeriod, refresh }} />

          {toSort.length > 0 && <button onClick={() => setReviewing(true)} style={{ ...s.primaryBtn, width: '100%', marginBottom: '1rem' }}>Sort {toSort.length} charge{toSort.length === 1 ? '' : 's'}</button>}

          <Transfers {...{ theme, s, data, card, bucketLabel, bucketColor, busy, setFront, complete }} primary={toSort.length === 0} />
        </div>

        <div>
          {owed.length > 0 && <div className="divided" style={{ ...s.card, borderColor: theme.warning, padding: '0 1rem' }}>
            {owed.map(i => (
              <div key={`${i.payoff_id}-${i.index}`} style={s.row}>
                <div style={s.grow}><div>{bucketLabel(i.from)} owes {bucketLabel(i.to)}</div><div style={s.hint}>Since {fmtDate(i.paid_at?.slice(0, 10))}, for {cards.find(c => c.card_id === i.card_id)?.label || i.card_id}</div></div>
                <span style={{ ...s.num, fontWeight: 600 }}>{fmt(i.amount)}</span>
                <button disabled={!!busy} onClick={() => markRepaid(i)} style={{ ...s.secondaryBtn, fontSize: type.sm, padding: '0 0.75rem' }}>Mark repaid</button>
              </div>
            ))}
          </div>}

          <div className="divided" style={{ ...s.card, padding: '0 1rem' }}>
            <Disclosure theme={theme} s={s} open={showCharges} onToggle={() => setShowCharges(v => !v)}><span style={s.grow}>{data.transactions.length} charge{data.transactions.length === 1 ? '' : 's'}</span><span style={s.num}>{fmt(data.transactions_total)}</span></Disclosure>
            {showCharges && <Charges {...{ theme, s, data, bucketLabel, bucketColor }} onPick={setPicker} />}
            <Disclosure theme={theme} s={s} open={showRules} onToggle={() => setShowRules(v => !v)}><span style={s.grow}>Merchant rules</span></Disclosure>
            {showRules && rules?.length === 0 && <p style={s.hint}>Sorting a charge creates its rule.</p>}
            {showRules && rules?.map(r => (
              <div key={r.id} style={s.row}>
                <Dot color={bucketColor(r.bucket)} />
                <div style={s.grow}><div style={s.clip}>{r.pattern}</div><div style={s.hint}>{bucketLabel(r.bucket)}{r.confidence < 2 ? ', still asks you' : ''}</div></div>
                <button disabled={!!busy} aria-label={`Remove rule for ${r.pattern}`} onClick={() => deleteRule(r)} style={{ ...s.linkBtn, color: theme.danger }}>Remove</button>
              </div>
            ))}
          </div>
        </div>
      </div>}

      {picker && (
        <Sheet label="Choose a bucket" theme={theme} onClose={() => setPicker(null)}>
          <ChargeTop txn={picker} theme={theme} s={s} />
          <BucketGrid {...{ theme, s, bucketLabel, bucketColor }} value={picker.bucket} onPick={b => { const t = picker; setPicker(null); act('allocate', async () => { await allocate(t, b); await load(); }); }} />
        </Sheet>
      )}
      {reviewing && data && <ReviewStack queue={toSort} {...{ theme, s, bucketLabel, bucketColor }} onPick={allocate} onClose={() => { setReviewing(false); load(); }} />}
    </>
  );
}

// The one thing that matters: can the paying account cover this statement?
function Readiness({ theme, s, data, range, bucketLabel, busy, statement, setStatement, saveStatement, stepPeriod, refresh }) {
  const rd = data.readiness, st = data.statement, paid = data.completed;
  const payer = bucketLabel(data.paying_bucket);
  const known = rd.after_payment != null;
  const tone = paid ? theme.success : !known ? theme.text : rd.short ? theme.danger : rd.below_cushion ? theme.warning : theme.success;
  const headline = paid ? 'Paid' : !known ? 'No balance yet' : rd.short ? `Short ${fmt(-rd.after_payment)}` : rd.below_cushion ? 'Under your cushion' : 'Covered';
  const line = (label, value, extra = {}) => <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '0.2rem 0', ...extra }}><span>{label}</span><span style={s.num}>{value}</span></div>;
  return (
    <section style={{ ...s.card, marginTop: 0, borderColor: !paid && known && (rd.short || rd.below_cushion) ? tone : theme.border }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <button onClick={() => stepPeriod(-1)} aria-label="Previous statement" style={s.iconBtn}><Icon name="left" /></button>
        <div style={{ textAlign: 'center' }}>{fmtDate(data.period.start)} to {fmtDate(data.period.end)}</div>
        <button onClick={() => stepPeriod(1)} disabled={data.period.end >= today()} aria-label="Next statement" style={s.iconBtn}><Icon name="right" /></button>
      </div>

      <h2 style={{ fontSize: type.xxl, fontWeight: 700, color: tone, margin: '0.75rem 0 0', lineHeight: 1.2 }}>{headline}</h2>
      {!paid && !range && <div style={{ color: dueColor(theme, rd.days_until_due) }}>{dueText(rd.days_until_due, data.period.due)}</div>}
      {paid && <div style={{ color: theme.textMuted }}>{fmt(paid.statement_amount)} on {fmtDay(String(paid.paid_at).slice(0, 10))}</div>}

      <div style={{ marginTop: '0.75rem' }}>
        {!paid && known && line(`In ${payer} now`, fmt(rd.paying_balance))}
        {!paid && known && line('Transfers in', `+${fmt(rd.transfers_in)}`)}
        {!paid && line('Statement', `${known ? '-' : ''}${fmt(st.amount)}`)}
        {!paid && known && line('After paying', fmt(rd.after_payment), { fontWeight: 600, borderTop: `1px solid ${theme.border}`, marginTop: 4, paddingTop: 6 })}
      </div>
      {!paid && known && rd.cushion > 0 && rd.shortfall > 0 && <div style={{ ...s.hint, marginTop: 4 }}>{fmt(rd.shortfall)} more keeps your {fmt(rd.cushion)} cushion.</div>}
      {!paid && st.source === 'window' && <div style={{ ...s.hint, marginTop: 4 }}>This statement balance is added up from your charges. Check it against the real one.</div>}
      {!paid && Math.abs(st.difference) > 0.5 && <div style={{ ...s.hint, marginTop: 4 }}>The statement is {fmt(Math.abs(st.difference))} {st.difference > 0 ? 'more' : 'less'} than these charges. {payer} covers the difference.</div>}

      {statement ? (
        <form onSubmit={saveStatement} style={{ marginTop: '0.75rem' }}>
          <Field label="Balance on the statement" theme={theme}><input style={s.input} autoFocus required type="number" inputMode="decimal" min="0" step="0.01" value={statement.amount} onChange={e => setStatement({ ...statement, amount: e.target.value })} /></Field>
          <div className="pair">
            <Field label="First day" theme={theme}><input style={s.input} required type="date" value={statement.start} onChange={e => setStatement({ ...statement, start: e.target.value })} /></Field>
            <Field label="Last day" theme={theme}><input style={s.input} required type="date" value={statement.end} onChange={e => setStatement({ ...statement, end: e.target.value })} /></Field>
          </div>
          <div style={{ display: 'flex', gap: 8 }}><button type="submit" disabled={!!busy} style={s.primaryBtn}>Save statement</button><button type="button" style={s.secondaryBtn} onClick={() => setStatement(null)}>Cancel</button></div>
        </form>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '0 12px', marginTop: '0.25rem' }}>
          <button onClick={() => setStatement({ amount: st.entered ?? '', start: data.period.start, end: data.period.end })} style={s.linkBtn}>Edit statement</button>
          <button onClick={refresh} disabled={!!busy} style={s.linkBtn}>{busy === 'refresh' ? 'Updating…' : `Update balances${rd.balances_as_of ? ` (${relTime(rd.balances_as_of)})` : ''}`}</button>
        </div>
      )}
    </section>
  );
}

function Transfers({ theme, s, data, card, bucketLabel, bucketColor, busy, setFront, complete, primary }) {
  const { transfers, routing, reimbursed_split: split, completed } = data;
  const payer = bucketLabel(data.paying_bucket);
  const repay = routing?.reimbursements || [];
  if (completed && !transfers.length) return null;
  return (
    <section style={s.card}>
      <h2 style={s.title}>{completed ? 'Transfers for this statement' : 'Transfers to make'}</h2>
      {transfers.length === 0 && <div style={{ color: theme.textMuted }}>None. {payer} covers every charge.</div>}
      {transfers.map((t, i) => (
        <div key={i} style={{ ...s.row, padding: '0.25rem 0' }}>
          <Dot color={bucketColor(t.from)} />
          <div style={s.grow}>
            <div>{bucketLabel(t.from)} → {bucketLabel(t.to)}</div>
            {t.kind === 'front' && <div style={s.hint}>In place of {bucketLabel(t.fronted_for)} for now</div>}
            {routing?.slow_sources?.includes(t.from) && <div style={{ fontSize: type.sm, color: theme.warning }}>Takes days to clear</div>}
          </div>
          <span style={{ ...s.num, fontWeight: 600 }}>{fmt(t.amount)}</span>
        </div>
      ))}
      {split && <div style={{ ...s.hint, margin: '0.5rem 0' }}>Includes {fmt(split.total)} reimbursed through your paycheck: {fmt(split.give)} from Give, {fmt(split.save)} from Save and {fmt(split.live)} from Live.</div>}
      {repay.length > 0 && <div style={{ ...s.hint, margin: '0.5rem 0' }}>Once it clears, move {repay.map(r => `${fmt(r.amount)} from ${bucketLabel(r.from)} to ${bucketLabel(r.to)}`).join(', and ')}.</div>}
      {routing?.can_front && !completed && (
        <button disabled={!!busy} onClick={() => setFront(!routing.front_from)} style={{ ...s.linkBtn, display: 'block' }}>{routing.front_from ? 'Pay straight from Marriage Starter' : 'Need the cash now? Use Save first'}</button>
      )}
      {!completed && <>
        <div style={{ ...s.row, borderTop: `1px solid ${theme.border}`, marginTop: '0.5rem' }}>
          <span style={s.grow}>Then pay {card.label} from {payer}</span><span style={{ ...s.num, fontWeight: 600 }}>{fmt(data.statement.amount)}</span>
        </div>
        <button disabled={!!busy} onClick={complete} style={{ ...(primary ? s.primaryBtn : s.secondaryBtn), width: '100%', marginTop: '0.25rem' }}>{busy === 'complete' ? 'Saving…' : 'Mark moved and paid'}</button>
      </>}
    </section>
  );
}

function Charges({ theme, s, data, bucketLabel, bucketColor, onPick }) {
  return (
    <>
      <div style={{ padding: '0.5rem 0' }}>
        {BUCKET_ORDER.filter(b => data.totals[b] != null).map(b => <Bar key={b} label={bucketLabel(b)} value={data.totals[b]} max={data.transactions_total} color={bucketColor(b)} theme={theme} />)}
      </div>
      {data.transactions.map(t => (
        <div key={t.plaid_transaction_id} style={s.row}>
          <div style={s.grow}>
            <div style={s.clip}>{t.merchant_name || t.name}</div>
            <div style={s.hint}>{fmtDate(t.date)}{t.needs_review && <span style={{ color: theme.accent, marginLeft: 8 }}>To sort</span>}</div>
          </div>
          <span style={{ ...s.num, color: t.amount < 0 ? theme.success : theme.text }}>{t.amount < 0 ? '+' : ''}{fmt(Math.abs(t.amount))}</span>
          <button onClick={() => onPick(t)} aria-label={`Change bucket for ${t.merchant_name || t.name}, now ${bucketLabel(t.bucket)}`} style={{ ...s.chip, padding: '0 0.6rem', minWidth: 84 }}>
            <Dot color={bucketColor(t.bucket)} />{bucketLabel(t.bucket)}
          </button>
        </div>
      ))}
      {data.payments?.length > 0 && <p style={s.hint}>{data.payments.length} card payment{data.payments.length > 1 ? 's' : ''} left out.</p>}
    </>
  );
}

const ChargeTop = ({ txn, theme, s }) => {
  const squash = v => (v || '').toLowerCase().replace(/[^a-z]/g, '');
  const bankText = txn.merchant_name && txn.name && !squash(txn.name).includes(squash(txn.merchant_name).slice(0, 5));   // only when it adds a clue
  return (
    <div style={{ marginBottom: '1rem' }}>
      <div style={{ fontSize: type.lg, fontWeight: 600 }}>{txn.merchant_name || txn.name}</div>
      <div style={{ fontSize: type.xxl, fontWeight: 700, lineHeight: 1.2, fontVariantNumeric: 'tabular-nums', color: txn.amount < 0 ? theme.success : theme.text }}>{txn.amount < 0 ? '+' : ''}{fmt(Math.abs(txn.amount))}</div>
      <div style={{ color: theme.textMuted }}>{txn.amount < 0 ? 'Refund, ' : ''}{fmtDay(txn.date)}</div>
      {bankText && <div style={{ ...s.hint, fontFamily: 'ui-monospace, monospace' }}>{txn.name}</div>}
    </div>
  );
};

const BucketGrid = ({ theme, s, bucketLabel, bucketColor, value, onPick }) => (
  <div className="pair" style={{ gap: 8 }}>
    {BUCKET_ORDER.map(b => (
      <button key={b} onClick={() => onPick(b)} aria-pressed={value === b} style={{ ...s.secondaryBtn, padding: '0 0.75rem', minHeight: 52, display: 'flex', alignItems: 'center', gap: 8, textAlign: 'left', ...(value === b ? { background: theme.cardBgElevated, borderColor: theme.accent } : {}) }}>
        <Dot color={bucketColor(b)} />{bucketLabel(b)}
      </button>
    ))}
  </div>
);

// One charge at a time. The suggested bucket is highlighted; tapping it confirms (and raises
// the rule's confidence), tapping another re-teaches the rule.
function ReviewStack({ queue, theme, s, bucketLabel, bucketColor, onPick, onClose }) {
  const [i, setI] = useState(0);
  const [items] = useState(queue);
  const [picks, setPicks] = useState({});           // plaid_transaction_id -> bucket you chose this session
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pick = async (txn, b) => {
    if (busy) return;
    setBusy(true); setFailed(false);
    try { await onPick(txn, b); setPicks(p => ({ ...p, [txn.plaid_transaction_id]: b })); setI(n => n + 1); }
    catch (e) { console.error(e); setFailed(true); }
    finally { setBusy(false); }
  };

  // Recap: every pick from this pass, tap any to go back and change it.
  if (i >= items.length) return (
    <Sheet label="Sorted charges" theme={theme} onClose={onClose}>
      <h2 style={{ ...s.title, fontSize: type.lg }}>{Object.keys(picks).length} of {items.length} sorted</h2>
      <div className="divided">
        {items.map((txn, k) => { const b = picks[txn.plaid_transaction_id]; return (
          <button key={txn.plaid_transaction_id} onClick={() => setI(k)} style={{ ...s.row, ...s.rowBtn }}>
            <span style={{ ...s.grow, ...s.clip }}>{txn.merchant_name || txn.name}</span>
            <span style={s.num}>{txn.amount < 0 ? '+' : ''}{fmt(Math.abs(txn.amount))}</span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6, width: 92, fontSize: type.sm, color: b ? theme.text : theme.textMuted }}>{b && <Dot color={bucketColor(b)} />}{b ? bucketLabel(b) : 'Skipped'}</span>
            <Icon name="right" size={18} color={theme.textMuted} />
          </button>
        ); })}
      </div>
      <button onClick={onClose} style={{ ...s.primaryBtn, width: '100%', marginTop: '1rem' }}>Done</button>
    </Sheet>
  );

  const txn = items[i];
  const chosen = picks[txn.plaid_transaction_id] || (txn.source === 'rule' ? txn.bucket : null);
  return (
    <Sheet label="Sort charges" theme={theme} onClose={() => setI(items.length)}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
        <button onClick={() => setI(i - 1)} disabled={i === 0} style={{ ...s.linkBtn, display: 'flex', alignItems: 'center' }}><Icon name="left" size={18} />Back</button>
        <span style={s.hint}>{i + 1} of {items.length}</span>
        <button onClick={() => setI(items.length)} style={s.linkBtn}>Finish later</button>
      </div>
      <ChargeTop txn={txn} theme={theme} s={s} />
      <div style={{ fontWeight: 600, marginBottom: 8 }}>{txn.amount < 0 ? 'Who gets this back?' : 'Who pays for this?'}</div>
      <BucketGrid {...{ theme, s, bucketLabel, bucketColor }} value={chosen} onPick={b => pick(txn, b)} />
      {failed && <div role="alert" style={{ ...s.error, marginBottom: 0 }}>That didn't save. Tap it again.</div>}
      <button onClick={() => setI(i + 1)} disabled={busy} style={{ ...s.linkBtn, width: '100%', margin: '0.5rem 0 0' }}>{picks[txn.plaid_transaction_id] ? 'Next' : 'Skip'}</button>
    </Sheet>
  );
}

// ─── P&L ─────────────────────────────────────────────────────────────────────
const SHOWN = 6;

function Pnl({ theme, s, authFetch, apiUrl, bucketLabel, bucketColor, route, go }) {
  const api = makeApi(authFetch, apiUrl);
  const thisMonth = today().slice(0, 7);
  const month = /^\d{4}-\d{2}$/.test(route.query.month || '') ? route.query.month : thisMonth;
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  const [allCats, setAllCats] = useState(false);
  const [showInternal, setShowInternal] = useState(false);
  const latest = useRef(0);

  const load = async () => {
    const id = ++latest.current;
    setData(null); setError(false);   // never show one month's numbers under another month's name
    try { const j = await api(`pnl?month=${month}`); if (id === latest.current) setData(j); }
    catch (e) { console.error(e); if (id === latest.current) setError(true); }
  };
  useEffect(() => { load(); }, [month]);

  const step = n => { const m = shiftMonth(`${month}-01`, n).slice(0, 7); go('/close', { tab: 'pnl', month: m === thisMonth ? null : m }, { replace: true }); };
  const cats = data ? Object.entries(data.spending.by_category) : [];
  const live = data?.live;
  const liveMax = live ? Math.max(live.planned_total, live.actual) : 0;

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
        <button onClick={() => step(-1)} aria-label="Previous month" style={s.iconBtn}><Icon name="left" /></button>
        <h2 style={{ fontSize: type.md, fontWeight: 600, margin: 0 }}>{new Date(`${month}-01T00:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</h2>
        <button onClick={() => step(1)} disabled={month >= thisMonth} aria-label="Next month" style={s.iconBtn}><Icon name="right" /></button>
      </div>
      {error && <div role="alert" style={{ ...s.error, display: 'flex', alignItems: 'center' }}><span style={s.grow}>Couldn't load this month.</span><button style={s.linkBtn} onClick={load}>Try again</button></div>}
      <div className="cols">
        <div>
          {!data && !error && <Skeleton theme={theme} heights={[150, 140, 180]} />}
          {data && <>
            <section style={{ ...s.card, marginTop: 0 }}>
              <div style={{ color: theme.textMuted }}>{data.net >= 0 ? 'Left over' : 'Overspent'}</div>
              <div style={{ fontSize: type.xxl, fontWeight: 700, lineHeight: 1.2, fontVariantNumeric: 'tabular-nums', color: data.net >= 0 ? theme.success : theme.danger, marginBottom: '0.5rem' }}>{fmt(Math.abs(data.net))}</div>
              <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0.2rem 0' }}><span>Income</span><span style={s.num}>{fmt(data.income.total)}</span></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0.2rem 0' }}><span>Spending</span><span style={s.num}>{fmt(data.spending.total)}</span></div>
            </section>

            <section style={s.card}>
              <h3 style={s.title}>Live {live.planned_total > 0 && <span style={{ color: live.variance >= 0 ? theme.success : theme.danger }}>{fmt(Math.abs(live.variance))} {live.variance >= 0 ? 'under' : 'over'} plan</span>}</h3>
              {live.planned_total > 0 && <Bar label="Planned" value={live.planned_total} max={liveMax} color={theme.textMuted} theme={theme} />}
              <Bar label="Actual" value={live.actual} max={liveMax} color={live.planned_total && live.variance < 0 ? theme.danger : theme.live} theme={theme} />
              {live.planned_total === 0 && <button style={s.linkBtn} onClick={() => go('/settings')}>Set a Live plan</button>}
            </section>

            <section style={s.card}>
              <h3 style={s.title}>Spending by bucket</h3>
              {Object.entries(data.spending.by_bucket).map(([b, v]) => <Bar key={b} label={bucketLabel(b)} value={v} max={data.spending.total} color={bucketColor(b)} theme={theme} />)}
              {!cats.length && <div style={s.hint}>No spending this month.</div>}
            </section>
          </>}
        </div>

        <div>
          {data && cats.length > 0 && <section style={{ ...s.card, marginTop: 0 }}>
            <h3 style={s.title}>Spending by category</h3>
            {(allCats ? cats : cats.slice(0, SHOWN)).map(([c, v]) => <Bar key={c} label={sentenceCase(c)} value={v} max={data.spending.total} color={theme.accent} theme={theme} />)}
            {cats.length > SHOWN && <button style={s.linkBtn} aria-expanded={allCats} onClick={() => setAllCats(v => !v)}>{allCats ? 'Show fewer' : `Show ${cats.length - SHOWN} more`}</button>}
          </section>}

          {data && Object.keys(data.income.by_bucket).length > 0 && <section style={s.card}>
            <h3 style={s.title}>Income by account</h3>
            {Object.entries(data.income.by_bucket).map(([b, v]) => <Bar key={b} label={bucketLabel(b)} value={v} max={data.income.total} color={bucketColor(b)} theme={theme} />)}
          </section>}

          {data && data.internal.count > 0 && <div className="divided" style={{ ...s.card, padding: '0 1rem' }}>
            <Disclosure theme={theme} s={s} open={showInternal} onToggle={() => setShowInternal(v => !v)}><span style={s.grow}>Transfers and card payments left out</span><span style={s.num}>{fmt(data.internal.total)}</span></Disclosure>
            {showInternal && data.internal.items.map(t => (
              <div key={t.plaid_transaction_id} style={s.row}>
                <div style={s.grow}><div style={s.clip}>{t.merchant_name || t.name}</div><div style={s.hint}>{fmtDate(t.date)}</div></div>
                <span style={s.num}>{fmt(Math.abs(t.amount))}</span>
              </div>
            ))}
          </div>}

          <MerchantLookup theme={theme} s={s} api={api} />
        </div>
      </div>
    </>
  );
}

// "Where am I at with Bonobos?"
function MerchantLookup({ theme, s, api }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState(null);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const run = async (e) => {
    e.preventDefault(); setBusy(true); setError(false); setAll(false);
    try { setRes(await api(`merchant?q=${encodeURIComponent(q.trim())}`)); } catch (err) { console.error(err); setRes(null); setError(true); } finally { setBusy(false); }
  };
  const line = (label, value, bold) => <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0.2rem 0', fontWeight: bold ? 600 : 400 }}><span>{label}</span><span style={s.num}>{value}</span></div>;
  return (
    <section style={s.card}>
      <form onSubmit={run} style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
        <label style={{ ...s.grow, fontWeight: 600 }}><span style={{ display: 'block', marginBottom: 6 }}>Look up a merchant</span><input value={q} onChange={e => setQ(e.target.value)} style={s.input} /></label>
        <button type="submit" disabled={busy || q.trim().length < 2} style={s.secondaryBtn}>{busy ? 'Looking…' : 'Look up'}</button>
      </form>
      {error && <div role="alert" style={{ ...s.error, marginBottom: 0 }}>Couldn't look that up. Try again.</div>}
      {res && res.count === 0 && <p style={s.hint}>Nothing from {res.query}.</p>}
      {res && res.count > 0 && <div style={{ marginTop: '0.75rem' }}>
        {line('Bought', fmt(res.purchases))}
        {line('Refunded', fmt(-res.refunds))}
        {line('Net spent', fmt(res.net), true)}
        <div className="divided" style={{ borderTop: `1px solid ${theme.border}`, marginTop: '0.5rem' }}>
          {(all ? res.items : res.items.slice(0, SHOWN)).map(t => (
            <div key={t.plaid_transaction_id} style={s.row}>
              <div style={s.grow}><div style={s.clip}>{t.name}</div><div style={s.hint}>{fmtDate(t.date)}</div></div>
              <span style={{ ...s.num, color: t.amount < 0 ? theme.success : theme.text }}>{t.amount < 0 ? '+' : ''}{fmt(Math.abs(t.amount))}</span>
            </div>
          ))}
        </div>
        {res.items.length > SHOWN && <button style={s.linkBtn} onClick={() => setAll(v => !v)}>{all ? 'Show fewer' : `Show ${res.items.length - SHOWN} more`}</button>}
      </div>}
    </section>
  );
}
