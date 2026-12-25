import { useState, useEffect, useRef } from 'react';
import { cardColor } from '../theme';
import { fmt, fmtDay, sentenceCase, type, Header, Dot, Icon, Bar, Line, Problem, Disclosure, Segmented, Skeleton } from '../ui';

// ─── Spending: how the month went, and every transaction behind it ───────────

const SHOWN = 5;
const thisMonth = () => new Date().toLocaleDateString('en-CA').slice(0, 7);
const shiftMonth = (m, n) => { const d = new Date(`${m}-01T00:00:00`); d.setMonth(d.getMonth() + n); return d.toLocaleDateString('en-CA').slice(0, 7); };

export default function SpendingView(props) {
  const { theme, s, route, go } = props;
  const tab = route.view === 'transactions' ? 'transactions' : 'month';
  return (
    <>
      <Header title="Spending" theme={theme} s={s} go={go} />
      <div style={{ marginBottom: '1.25rem' }}><Segmented label="Spending" fill theme={theme} value={tab} onChange={k => go(k === 'month' ? '/spending' : '/spending/transactions', {}, { replace: true })} options={[['month', 'Month'], ['transactions', 'Transactions']]} /></div>
      {tab === 'month' ? <Month {...props} /> : <Transactions {...props} />}
    </>
  );
}

function Month({ theme, s, api, bucketLabel, bucketColor, route, go }) {
  const now = thisMonth();
  const month = /^\d{4}-\d{2}$/.test(route.query.month || '') ? route.query.month : now;
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  const [open, setOpen] = useState('');
  const [allCats, setAllCats] = useState(false);
  const latest = useRef(0);

  const load = async () => {
    const id = ++latest.current;
    setData(null); setError(false);   // never show one month's numbers under another month's name
    try { const j = await api(`pnl?month=${month}`); if (id === latest.current) setData(j); }
    catch (e) { console.error(e); if (id === latest.current) setError(true); }
  };
  useEffect(() => { load(); }, [month]);

  const step = n => { const m = shiftMonth(month, n); go('/spending', { month: m === now ? null : m }, { replace: true }); };
  const toggle = k => setOpen(open === k ? '' : k);
  const cats = data ? Object.entries(data.spending.by_category) : [];
  const live = data?.live, over = live?.planned_total > 0 && live.variance < 0;
  const split = (rows) => Object.entries(rows).map(([b, v]) => <div key={b} style={s.row}><Dot color={bucketColor(b)} /><span style={s.grow}>{bucketLabel(b)}</span><span style={s.num}>{fmt(v)}</span></div>);

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
        <button onClick={() => step(-1)} aria-label="Previous month" style={s.iconBtn}><Icon name="left" /></button>
        <h2 style={{ fontSize: type.md, fontWeight: 600, margin: 0 }}>{new Date(`${month}-01T00:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</h2>
        <button onClick={() => step(1)} disabled={month >= now} aria-label="Next month" style={s.iconBtn}><Icon name="right" /></button>
      </div>
      {error && <Problem s={s} onRetry={load}>Couldn't load this month.</Problem>}
      {!data && !error && <Skeleton theme={theme} heights={[190, 92, 240]} />}
      {data && <div className="cols">
        <div>
          <section style={{ ...s.card, paddingBottom: '0.25rem' }}>
            <div style={{ color: theme.textMuted }}>{data.net >= 0 ? 'Left over' : 'Overspent'}</div>
            <div style={{ fontSize: type.hero, fontWeight: 700, lineHeight: 1.15, fontVariantNumeric: 'tabular-nums', color: data.net >= 0 ? theme.text : theme.danger, marginBottom: '0.75rem' }}>{fmt(Math.abs(data.net))}</div>
            <div className="divided">
              <Disclosure theme={theme} s={s} open={open === 'in'} onToggle={() => toggle('in')}><span style={s.grow}>Came in</span><span style={{ ...s.num, fontWeight: 600 }}>{fmt(data.income.total)}</span></Disclosure>
              {open === 'in' && split(data.income.by_bucket)}
              <Disclosure theme={theme} s={s} open={open === 'out'} onToggle={() => toggle('out')}><span style={s.grow}>Went out</span><span style={{ ...s.num, fontWeight: 600 }}>{fmt(data.spending.total)}</span></Disclosure>
              {open === 'out' && split(data.spending.by_bucket)}
              {open === 'out' && data.internal.count > 0 && <p style={s.hint}>Leaves out {fmt(data.internal.total)} moved between your accounts and paid to your cards.</p>}
            </div>
          </section>

          <section style={s.card}>
            <h3 style={{ ...s.title, display: 'flex', justifyContent: 'space-between', gap: 12 }}><span>Live</span>{live.planned_total > 0 && <span style={{ color: over ? theme.danger : theme.success }}>{fmt(Math.abs(live.variance))} {over ? 'over' : 'left'}</span>}</h3>
            {live.planned_total > 0
              ? <Bar label={`${fmt(live.actual)} spent`} right={`${fmt(live.planned_total)} planned`} value={live.actual} max={live.planned_total} color={over ? theme.danger : theme.live} theme={theme} />
              : <button style={s.linkBtn} onClick={() => go('/plan')}>Plan your Live spending</button>}
          </section>
        </div>

        <section style={s.card}>
          <h3 style={s.title}>Where it went</h3>
          {(allCats ? cats : cats.slice(0, SHOWN)).map(([c, v]) => <Bar key={c} label={sentenceCase(c)} value={v} max={data.spending.total} color={theme.accent} theme={theme} />)}
          {!cats.length && <div style={{ color: theme.textMuted }}>No spending this month.</div>}
          {cats.length > SHOWN && <button style={s.linkBtn} onClick={() => setAllCats(v => !v)}>{allCats ? 'Show fewer' : `Show ${cats.length - SHOWN} more`}</button>}
        </section>
      </div>}
    </>
  );
}

function Transactions({ theme, s, api, cards, bucketLabel, bucketColor, route, go }) {
  const account = route.query.account || '', q = (route.query.q || '').trim();
  const [text, setText] = useState(q);
  const [res, setRes] = useState(null);       // { rows, total, merchant? }
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const latest = useRef(0);                   // ignore answers for a filter you have already moved off

  const load = async (offset = 0) => {
    const id = ++latest.current;
    setLoading(true); setError(false);
    if (!offset) setRes(null);
    try {
      let next;
      if (q) { const j = await api(`merchant?q=${encodeURIComponent(q)}`); next = { rows: j.items, total: j.items.length, merchant: j }; }
      else { const j = await api(`transactions?${new URLSearchParams({ limit: '60', offset: String(offset), ...(account ? { account_type: account } : {}) })}`); next = { rows: j.transactions, total: j.total || 0 }; }
      if (id === latest.current) setRes(prev => offset && prev ? { ...next, rows: [...prev.rows, ...next.rows] } : next);
    } catch (e) { console.error(e); if (id === latest.current) setError(true); }
    if (id === latest.current) setLoading(false);
  };
  useEffect(() => { setText(q); load(); }, [account, q]);

  const show = (query) => go('/spending/transactions', query, { replace: true });
  const cardOf = t => cards.find(c => c.card_id === String(t).replace(/_total$/, ''));
  const rows = res?.rows || [], m = res?.merchant;
  const groups = rows.reduce((g, t) => { (g[t.date] = g[t.date] || []).push(t); return g; }, {});
  return (
    <>
      <form onSubmit={e => { e.preventDefault(); if (text.trim().length !== 1) show({ q: text.trim() }); }} style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
        <input aria-label="Search by merchant" type="search" placeholder="Search by merchant" value={text} onChange={e => { setText(e.target.value); if (!e.target.value && q) show({}); }} style={{ ...s.input, flex: 1 }} />
        <button type="submit" style={s.secondaryBtn}>Search</button>
      </form>
      {!q && <select aria-label="Account" value={account} onChange={e => show({ account: e.target.value })} style={s.input}>
        <option value="">All accounts</option>
        {['live', 'person1', 'person2', 'give', 'save'].map(b => <option key={b} value={b}>{bucketLabel(b)}</option>)}
        {cards.map(c => <option key={c.card_id} value={c.card_id}>{c.label}</option>)}
      </select>}

      {loading && !rows.length && <div style={{ marginTop: '1rem' }}><Skeleton theme={theme} heights={[60, 60, 60, 60, 60]} /></div>}
      {m && m.count > 0 && <section style={{ ...s.card, marginTop: '1rem' }}>
        <Line s={s} label="Bought" value={fmt(m.purchases)} />
        <Line s={s} label="Refunded" value={fmt(-m.refunds)} />
        <Line s={s} label="Net spent" value={fmt(m.net)} bold />
      </section>}
      {Object.entries(groups).map(([date, txns]) => (
        <section key={date}>
          <h2 style={{ ...s.label, margin: '1.25rem 0 0' }}>{fmtDay(date)}</h2>
          <div className="divided">
            {txns.map(t => {
              const card = cardOf(t.app_account_type);
              return (
                <div key={t.plaid_transaction_id} style={s.row}>
                  <Dot card={!!card} color={card ? cardColor(theme, card) : bucketColor(t.app_account_type)} />
                  <div style={s.grow}><div style={s.clip}>{t.merchant_name || t.name}</div><div style={s.hint}>{card?.label || bucketLabel(t.app_account_type)}{t.pending ? ' (pending)' : ''}</div></div>
                  <span style={{ ...s.num, fontWeight: 600, color: t.amount < 0 ? theme.success : theme.text }}>{t.amount < 0 ? '+' : ''}{fmt(Math.abs(t.amount))}</span>
                </div>
              );
            })}
          </div>
        </section>
      ))}
      {error && <div style={{ marginTop: '1rem' }}><Problem s={s} onRetry={() => load(rows.length)}>Couldn't load transactions.</Problem></div>}
      {!error && rows.length > 0 && rows.length < res.total && <button onClick={() => load(rows.length)} disabled={loading} style={{ ...s.secondaryBtn, width: '100%', marginTop: '1rem' }}>{loading ? 'Loading…' : `Show more (${res.total - rows.length} left)`}</button>}
      {!loading && !error && !rows.length && <p style={{ color: theme.textMuted }}>{q ? `Nothing from ${q}.` : account ? 'No transactions for this account.' : 'No transactions yet.'}</p>}
    </>
  );
}
