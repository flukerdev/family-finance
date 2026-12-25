import { useState } from 'react';
import { fmt, fmtDay, dueText, dueColor, sortCards, type, Header, Dot, Icon, Skeleton } from '../ui';

// ─── Simple view ─────────────────────────────────────────────────────────────
// The one screen Flip opens to. A list of cards; tap one and it walks you
// through paying it: sort the new charges, move the money, pay.
// Everything else (Flow, Activity, P&L, Settings) lives behind "More".

const PICK_ORDER = ['live', 'person1', 'person2', 'give', 'save'];

export default function SimpleView(props) {
  const { theme, s, cards, summaries, loaded, loadProblem, route, go } = props;

  if (route.view === 'pay') {
    const card = cards.find(c => c.card_id === route.cardId), sm = summaries[route.cardId];
    if (card && sm) return <PayFlow key={card.card_id} {...props} card={card} sm={sm} onBack={() => go('/')} />;
    return (
      <main>
        <button onClick={() => go('/')} style={{ ...s.linkBtn, display: 'flex', alignItems: 'center' }}><Icon name="left" size={18} />Back</button>
        {loadProblem || (loaded && !card ? <p>That card isn't in Flip.</p> : <Skeleton theme={theme} heights={[120, 52]} />)}
      </main>
    );
  }

  const shown = sortCards(cards.filter(c => summaries[c.card_id]?.linked !== false), summaries);
  return (
    <main>
      <Header title="Flip" theme={theme} right={<button onClick={() => go('/home')} style={s.linkBtn}>More</button>} />
      {loadProblem}
      {!loaded && shown.length === 0 && <Skeleton theme={theme} heights={[84, 84, 84]} />}
      {loaded && !loadProblem && shown.length === 0 && <button onClick={() => go('/settings')} style={s.primaryBtn}>Connect a card</button>}
      {shown.map(c => {
        const sm = summaries[c.card_id], paid = !!sm?.completed, days = sm?.readiness?.days_until_due;
        return (
          <button key={c.card_id} onClick={() => go(`/pay/${encodeURIComponent(c.card_id)}`)} style={{ ...s.card, ...s.row, ...s.rowBtn, background: paid ? 'transparent' : theme.cardBg, border: `1px solid ${theme.border}`, padding: '1rem', margin: '0 0 0.75rem', minHeight: 84 }}>
            <div style={s.grow}>
              <div style={{ fontSize: type.lg, fontWeight: 600 }}>{c.label}</div>
              {sm && <div style={{ color: paid ? theme.success : dueColor(theme, days) }}>{paid ? 'Paid' : dueText(days, sm.period?.due)}</div>}
            </div>
            {!paid && sm && (
              <div style={s.num}>
                <div style={{ fontSize: type.lg, fontWeight: 700 }}>{fmt(sm.statement?.amount)}</div>
                {sm.needs_review_count > 0 && <div style={{ color: theme.accent }}>{sm.needs_review_count} to sort</div>}
              </div>
            )}
            <Icon name="right" color={theme.textMuted} />
          </button>
        );
      })}
    </main>
  );
}

// ─── Pay one card: sort → move money → pay ───────────────────────────────────
function PayFlow({ theme, s, card, sm, authFetch, apiUrl, bucketLabel, bucketColor, reloadCard, onBack }) {
  const [items] = useState(() => (sm.transactions || []).filter(t => t.needs_review));   // only the charges the app is unsure about
  const [chosenStep, setStep] = useState(sm.completed ? 'done' : items.length ? 'sort' : 'move');
  const [i, setI] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const moves = sm.transfers || [];
  const step = chosenStep === 'move' && !moves.length ? 'pay' : chosenStep;   // nothing to move: go straight to paying
  const accountName = b => b === 'person1' || b === 'person2' ? `${bucketLabel(b)}'s account` : bucketLabel(b);
  const payFrom = accountName(sm.paying_bucket);

  const post = async (path, body) => {
    const r = await authFetch(`${apiUrl}/api/payoff/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`${path} failed (${r.status})`);
  };
  const next = async () => {
    if (i + 1 < items.length) return setI(i + 1);
    await reloadCard(card);   // the transfers depend on what was just sorted, so never show old ones
    setStep('move');
  };
  const skip = async () => {
    setBusy(true); setErr('');
    try { await next(); } catch { setErr("Couldn't load the transfers. Check your connection and try again."); }
    finally { setBusy(false); }
  };
  // Every pick also teaches the app that merchant, so it asks less next month.
  const pick = async (txn, bucket) => {
    if (busy) return;
    setBusy(true); setErr('');
    try {
      await post('allocate', { plaid_transaction_id: txn.plaid_transaction_id, bucket, card_id: null });
      await next();
    } catch { setErr("That didn't save. Check your connection and tap it again."); }
    finally { setBusy(false); }
  };
  const finish = async () => {
    setBusy(true); setErr('');
    try {
      await post('complete', { card_id: card.card_id, period_start: sm.period.start, period_end: sm.period.end, due_date: sm.period.due,
        statement_amount: sm.statement.amount, allocations: sm.totals, transfers: [...sm.transfers, ...(sm.routing?.reimbursements || [])] });
      await reloadCard(card); setStep('done');
    } catch { setErr("That didn't save. Check your connection and tap again."); }
    finally { setBusy(false); }
  };

  const heading = { fontSize: type.xl, fontWeight: 700, margin: '0 0 1rem' };
  const amount = { fontSize: type.xxl, fontWeight: 700, fontVariantNumeric: 'tabular-nums', lineHeight: 1.2 };
  const bigBtn = { ...s.primaryBtn, width: '100%', minHeight: 56, fontSize: type.lg, marginTop: '0.5rem' };
  const shortNote = sm.readiness?.short && (
    <div role="alert" style={{ ...s.error, fontSize: type.md }}>{moves.length ? 'Even after this, ' : ''}{payFrom} is {fmt(-sm.readiness.after_payment)} short. Talk to Mat before paying.</div>
  );
  const txn = items[i];

  return (
    <main>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', alignItems: 'center', marginBottom: '1rem' }}>
        <button onClick={onBack} style={{ ...s.linkBtn, display: 'flex', alignItems: 'center', justifySelf: 'start' }}><Icon name="left" size={18} />Back</button>
        <div style={{ fontWeight: 600 }}>{card.label}</div>
        <div style={{ ...s.hint, textAlign: 'right' }}>{step === 'sort' ? `${i + 1} of ${items.length}` : ''}</div>
      </div>

      {step === 'sort' && <>
        <div style={{ fontSize: type.lg, fontWeight: 600 }}>{txn.merchant_name || txn.name}</div>
        <div style={{ ...amount, color: txn.amount < 0 ? theme.success : theme.text }}>{txn.amount < 0 ? '+' : ''}{fmt(Math.abs(txn.amount))}</div>
        <div style={{ color: theme.textMuted, marginBottom: '1.5rem' }}>{txn.amount < 0 ? 'Refund, ' : ''}{fmtDay(txn.date)}</div>
        <h1 style={{ fontSize: type.md, fontWeight: 600, margin: '0 0 0.75rem' }}>{txn.amount < 0 ? 'Who gets this back?' : 'Who pays for this?'}</h1>
        <div style={{ display: 'grid', gap: 8 }}>
          {PICK_ORDER.map(b => (
            <button key={b} disabled={busy} onClick={() => pick(txn, b)} style={{ ...s.secondaryBtn, minHeight: 56, fontSize: type.lg, display: 'flex', alignItems: 'center', gap: 12 }}>
              <Dot color={bucketColor(b)} />{bucketLabel(b)}
            </button>
          ))}
        </div>
        <button disabled={busy} onClick={skip} style={{ ...s.linkBtn, width: '100%', margin: '0.5rem 0 0' }}>Skip</button>
      </>}

      {step === 'move' && <>
        <h1 style={heading}>Move this money in the bank app</h1>
        {moves.map((t, k) => (
          <div key={k} style={s.card}>
            <div style={amount}>{fmt(t.amount)}</div>
            <div>from <b>{accountName(t.from)}</b> to <b>{accountName(t.to)}</b></div>
          </div>
        ))}
        {shortNote}
        <button onClick={() => setStep('pay')} style={bigBtn}>I moved it</button>
      </>}

      {step === 'pay' && <>
        <h1 style={heading}>Pay the card</h1>
        <div style={s.card}>
          <div style={amount}>{fmt(sm.statement.amount)}</div>
          <div>from <b>{payFrom}</b></div>
          <div style={{ color: dueColor(theme, sm.readiness?.days_until_due) }}>{dueText(sm.readiness?.days_until_due, sm.period?.due)}</div>
        </div>
        {shortNote}
        <button disabled={busy} onClick={finish} style={bigBtn}>{busy ? 'Saving…' : 'I paid it'}</button>
      </>}

      {step === 'done' && <div style={{ textAlign: 'center', paddingTop: '3rem' }}>
        <Icon name="check" size={56} color={theme.success} />
        <h1 style={{ ...heading, marginTop: '0.5rem' }}>{card.label} is paid</h1>
        <button onClick={onBack} style={bigBtn}>Done</button>
      </div>}

      {err && <div role="alert" style={s.error}>{err}</div>}
    </main>
  );
}
