import { useState } from 'react';

// ─── Simple view ─────────────────────────────────────────────────────────────
// The one screen Flip opens to. A list of cards; tap one and it walks you
// through paying it in three steps: sort the new charges, move the money, pay.
// Everything else (Flow, Activity, P&L, Settings) lives behind "More".

const fmt = n => (Number(n) || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const fmtDate = s => s ? new Date(`${s}T00:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : '';
const PICK_ORDER = ['live', 'person1', 'person2', 'give', 'save'];

const dueLine = (sm) => {
  const d = sm?.readiness?.days_until_due;
  if (d == null) return '';
  if (d < 0) return `${-d} day${d === -1 ? '' : 's'} late`;
  if (d === 0) return 'Due today';
  if (d === 1) return 'Due tomorrow';
  return `Due ${fmtDate(sm.period?.due)}`;
};

export default function SimpleView({ theme, s, cards, summaries, loaded, authFetch, apiUrl, bucketLabel, bucketColor, reloadCard, onMore }) {
  const [openId, setOpenId] = useState(null);
  const open = cards.find(c => c.card_id === openId);
  if (open) return <PayFlow {...{ theme, s, card: open, sm: summaries[open.card_id], authFetch, apiUrl, bucketLabel, bucketColor, reloadCard }} onBack={() => setOpenId(null)} />;

  const shown = cards.filter(c => summaries[c.card_id]?.linked !== false);
  const sorted = [...shown].sort((a, b) => {
    const pa = !!summaries[a.card_id]?.completed, pb = !!summaries[b.card_id]?.completed;
    if (pa !== pb) return pa ? 1 : -1;
    return (summaries[a.card_id]?.readiness?.days_until_due ?? 99) - (summaries[b.card_id]?.readiness?.days_until_due ?? 99);
  });

  return (
    <main style={{ padding: 'calc(1.25rem + env(safe-area-inset-top)) 1.1rem 2rem' }} className="fade">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem' }}>
        <h1 style={{ fontSize: '1.9rem', fontWeight: 800, margin: 0, letterSpacing: -0.5 }}>Flip</h1>
        <button onClick={onMore} style={{ ...s.linkBtn, color: theme.textDimmed }}>More</button>
      </div>

      {!loaded && sorted.length === 0 && [0, 1, 2].map(i => <div key={i} style={{ ...big(theme), height: 88 }} className="shimmer" />)}
      {loaded && sorted.length === 0 && <div style={{ color: theme.textMuted, fontSize: '1.05rem' }}>Nothing to pay right now.</div>}

      {sorted.map(c => {
        const sm = summaries[c.card_id];
        const paid = !!sm?.completed;
        const toSort = sm?.needs_review_count || 0;
        return (
          <button key={c.card_id} onClick={() => setOpenId(c.card_id)} style={{ ...big(theme), ...s.rowBtn, opacity: paid ? 0.55 : 1 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: '1.15rem', fontWeight: 700 }}>{c.label}</div>
              <div style={{ fontSize: '0.95rem', color: paid ? theme.success : (sm?.readiness?.days_until_due ?? 9) <= 3 ? theme.warning : theme.textMuted, marginTop: 2 }}>
                {paid ? 'Paid ✓' : sm ? dueLine(sm) : '…'}
              </div>
            </div>
            {!paid && sm && (
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: '1.25rem', fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{fmt(sm.statement?.amount)}</div>
                {toSort > 0 && <div style={{ fontSize: '0.85rem', color: theme.accent }}>{toSort} to sort</div>}
              </div>
            )}
            <span style={{ color: theme.textDimmed, marginLeft: 12, fontSize: '1.4rem' }}>›</span>
          </button>
        );
      })}
    </main>
  );
}

const big = (theme) => ({ background: theme.cardBg, border: `1px solid ${theme.border}`, borderRadius: 18, padding: '1.1rem 1.1rem', margin: '0 0 0.75rem', color: theme.text, display: 'flex', alignItems: 'center' });

// ─── Pay one card: sort → move money → pay ───────────────────────────────────
function PayFlow({ theme, s, card, sm, authFetch, apiUrl, bucketLabel, bucketColor, reloadCard, onBack }) {
  const queue = (sm?.transactions || []).filter(t => t.needs_review);
  const [step, setStep] = useState(sm?.completed ? 'done' : queue.length ? 'sort' : 'move');
  const [i, setI] = useState(0);
  const [items] = useState(queue);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const accountName = b => b === 'person1' || b === 'person2' ? `${bucketLabel(b)}'s account` : bucketLabel(b);
  const payFrom = sm ? accountName(sm.paying_bucket) : '';

  const next = async () => {
    setI(n => n + 1);
    if (i + 1 >= items.length) { setBusy(true); await reloadCard(card); setBusy(false); setStep('move'); }
  };
  // Every pick also teaches the app that merchant, so it asks less next month.
  const pick = async (txn, bucket) => {
    try {
      await authFetch(`${apiUrl}/api/payoff/allocate`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plaid_transaction_id: txn.plaid_transaction_id, bucket, card_id: null }) });
    } catch { setErr('That one did not save. You can redo it later.'); }
    await next();
  };

  const finish = async () => {
    setBusy(true); setErr('');
    try {
      const r = await authFetch(`${apiUrl}/api/payoff/complete`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ card_id: card.card_id, period_start: sm.period.start, period_end: sm.period.end, due_date: sm.period.due,
          statement_amount: sm.statement.amount, allocations: sm.totals, transfers: [...sm.transfers, ...(sm.routing?.reimbursements || [])] }) });
      if (!r.ok) throw new Error();
      await reloadCard(card); setStep('done');
    } catch { setErr('Could not save. Check your connection and tap again.'); }
    finally { setBusy(false); }
  };

  const steps = ['sort', 'move', 'pay'];
  const top = (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1rem' }}>
      <button onClick={onBack} style={{ ...s.linkBtn, fontSize: '1rem', paddingLeft: 0 }}>‹ Back</button>
      <div style={{ fontWeight: 700 }}>{card.label}</div>
      <div style={{ width: 52 }} />
    </div>
  );
  const dots = step !== 'done' && (
    <div style={{ display: 'flex', gap: 6, marginBottom: '1.5rem' }}>
      {steps.filter(k => k !== 'sort' || items.length).map(k => (
        <div key={k} style={{ flex: 1, height: 4, borderRadius: 2, background: steps.indexOf(k) <= steps.indexOf(step) ? theme.accent : theme.cardBgElevated }} />
      ))}
    </div>
  );
  const wrap = (children) => <main style={{ padding: 'calc(1rem + env(safe-area-inset-top)) 1.1rem 2rem', minHeight: '100vh' }} className="fade">{top}{dots}{children}{err && <div style={{ ...s.note, marginTop: 12, color: theme.danger }}>{err}</div>}</main>;
  const bigBtn = { ...s.primaryBtn, width: '100%', padding: '1.05rem', fontSize: '1.1rem', borderRadius: 14, marginTop: '1.5rem' };

  if (!sm) return wrap(<div style={{ color: theme.textMuted }}>Loading this card…</div>);

  // Step 1: sort only the charges the app is unsure about
  if (step === 'sort') {
    const txn = items[Math.min(i, items.length - 1)];
    if (busy || i >= items.length) return wrap(<div style={{ color: theme.textMuted }}>Saving…</div>);
    return wrap(<>
      <div style={{ fontSize: '0.95rem', color: theme.textMuted }}>Charge {i + 1} of {items.length}</div>
      <div style={{ fontSize: '1.5rem', fontWeight: 800, margin: '0.4rem 0 0.1rem' }}>{txn.merchant_name || txn.name}</div>
      <div style={{ fontSize: '0.95rem', color: theme.textMuted }}>{fmtDate(txn.date)}</div>
      <div style={{ fontSize: '2.4rem', fontWeight: 800, fontVariantNumeric: 'tabular-nums', margin: '0.75rem 0 1.5rem' }}>{fmt(Math.abs(txn.amount))}</div>
      <div style={{ fontSize: '1.05rem', fontWeight: 600, marginBottom: '0.75rem' }}>Who pays for this?</div>
      <div style={{ display: 'grid', gap: '0.6rem' }}>
        {PICK_ORDER.map(b => (
          <button key={b} onClick={() => pick(txn, b)} style={{ ...s.secondaryBtn, padding: '1rem', fontSize: '1.1rem', textAlign: 'left', borderColor: bucketColor(b), borderWidth: 2, display: 'flex', alignItems: 'center', gap: 12 }}>
            <span style={{ width: 12, height: 12, borderRadius: 6, background: bucketColor(b) }} />{bucketLabel(b)}
          </button>
        ))}
      </div>
      <button onClick={next} style={{ ...s.linkBtn, width: '100%', marginTop: '1rem', color: theme.textMuted }}>Not sure, skip it</button>
    </>);
  }

  // Step 2: the transfers to make, one per line
  if (step === 'move') {
    const moves = sm.transfers || [];
    return wrap(<>
      <div style={{ fontSize: '1.5rem', fontWeight: 800, marginBottom: '0.4rem' }}>{moves.length ? 'Move this money' : 'No money to move'}</div>
      <div style={{ fontSize: '1rem', color: theme.textMuted, marginBottom: '1.25rem' }}>
        {moves.length ? `In the bank app, make ${moves.length === 1 ? 'this transfer' : `these ${moves.length} transfers`}.` : `${payFrom} already covers it.`}
      </div>
      {moves.map((t, k) => (
        <div key={k} style={{ ...big(theme), display: 'block' }}>
          <div style={{ fontSize: '1.6rem', fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{fmt(t.amount)}</div>
          <div style={{ fontSize: '1.05rem', marginTop: 4 }}>from <b>{accountName(t.from)}</b> to <b>{accountName(t.to)}</b></div>
        </div>
      ))}
      {sm.readiness?.short && (
        <div style={{ ...big(theme), display: 'block', borderColor: theme.danger, color: theme.danger }}>
          Even after this, {payFrom} is {fmt(-sm.readiness.after_payment)} short. Talk to Mat before paying.
        </div>
      )}
      <button onClick={() => setStep('pay')} style={bigBtn}>{moves.length ? 'Done, next' : 'Next'}</button>
    </>);
  }

  // Step 3: pay the card
  if (step === 'pay') return wrap(<>
    <div style={{ fontSize: '1.5rem', fontWeight: 800, marginBottom: '1.25rem' }}>Pay the card</div>
    <div style={{ ...big(theme), display: 'block' }}>
      <div style={{ fontSize: '2.2rem', fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{fmt(sm.statement.amount)}</div>
      <div style={{ fontSize: '1.05rem', marginTop: 4 }}>to <b>{card.label}</b> from <b>{payFrom}</b></div>
      {sm.period?.due && <div style={{ fontSize: '0.95rem', color: theme.textMuted, marginTop: 6 }}>Due {fmtDate(sm.period.due)}</div>}
    </div>
    <button disabled={busy} onClick={finish} style={{ ...bigBtn, opacity: busy ? 0.6 : 1 }}>{busy ? 'Saving…' : 'I paid it'}</button>
  </>);

  // Done
  return wrap(<div style={{ textAlign: 'center', paddingTop: '3rem' }}>
    <div style={{ fontSize: '3.5rem', color: theme.success }}>✓</div>
    <div style={{ fontSize: '1.5rem', fontWeight: 800, margin: '0.5rem 0' }}>{card.label} is paid</div>
    <div style={{ color: theme.textMuted, fontSize: '1rem' }}>Nothing else to do for this card.</div>
    <button onClick={onBack} style={bigBtn}>Done</button>
  </div>);
}
