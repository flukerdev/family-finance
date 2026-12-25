import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { createClient } from '@supabase/supabase-js';
import { processLock } from '@supabase/auth-js';
import { themes, cardColor } from './theme';
import { useRoute } from './route';
import { fmt, fmtDate, fmtDay, relTime, ordinal, dueText, dueColor, sortCards, type, makeStyles, Page, Header, Field, Dot, Icon, Segmented, Skeleton } from './ui';
import { API_URL } from './api';
import Privacy from './Privacy';
import CloseView from './components/CloseView';
import PlaidLink from './components/PlaidLink';
import AccountMappingUI from './components/AccountMappingUI';
import FlowView from './components/FlowView';
import SimpleView from './components/SimpleView';
import { upcoming, advance } from './flow';

// ─── Flip ────────────────────────────────────────────────────────────────────
// Opens to the simple card list. "More" leads to five screens: Home (what's due, where the
// money sits), Close (payoff + P&L), Flow (the Give/Save/Live picture), Activity, Settings.

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const MISSING_ENV = [!supabaseUrl && 'VITE_SUPABASE_URL', !supabaseKey && 'VITE_SUPABASE_ANON_KEY'].filter(Boolean);
if (MISSING_ENV.length) {
  document.body.innerHTML = `<div style="font-family:Inter,system-ui,sans-serif;padding:2rem;max-width:520px;margin:10vh auto;color:#E8ECF1;background:#171A20;border-radius:12px">
    <h2 style="margin:0 0 .5rem">Flip is not configured</h2><p>Missing: <code>${MISSING_ENV.join('</code>, <code>')}</code>. Add them in Vercel → Settings → Environment Variables and redeploy.</p></div>`;
  throw new Error(`Missing env: ${MISSING_ENV.join(', ')}`);
}
// Every network call gets a deadline, so a stalled request on a flaky phone
// connection fails fast instead of leaving the screen loading forever.
const timedFetch = (url, options = {}, ms = 15000) => {
  if (options.signal || typeof AbortSignal === 'undefined' || !AbortSignal.timeout) return fetch(url, options);
  return fetch(url, { ...options, signal: AbortSignal.timeout(ms) });
};
// processLock instead of the browser-wide navigator.locks default: on iPhone a
// home-screen app that iOS froze mid token-refresh can leave that lock held
// forever, and every later getSession() then waits on it (the endless Loading).
const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: { lock: processLock },
  global: { fetch: (url, options) => timedFetch(url, options) },
});
const withTimeout = (promise, ms, label) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out`)), ms)),
]);

const authFetch = async (url, options = {}) => {
  const { data: { session } } = await withTimeout(supabase.auth.getSession(), 10000, 'Sign-in check');
  const headers = { ...(options.headers || {}) };
  if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`;
  return timedFetch(url, { ...options, headers }, /sync_/.test(url) ? 60000 : 20000);
};

// Last-known data, kept on this device so the app paints instantly on open
// and then refreshes in the background. Cleared when you hit Lock.
const CACHE_KEY = 'flipCache:v1';
const readCache = () => { try { return JSON.parse(localStorage.getItem(CACHE_KEY)) || {}; } catch { return {}; } };
const writeCache = (obj) => { try { localStorage.setItem(CACHE_KEY, JSON.stringify(obj)); } catch {} };
const clearCache = () => { try { localStorage.removeItem(CACHE_KEY); } catch {} };
const BUCKET_ORDER = ['live', 'person1', 'person2', 'give', 'save'];
const LIVE_LINES = [
  ['monthly_rent', 'Mortgage + HOA'], ['monthly_power', 'Power'], ['monthly_groceries', 'Groceries'], ['monthly_gas', 'Gas'],
  ['monthly_gym', 'Gym'], ['monthly_insurance', 'Insurance'], ['monthly_date_nights', 'Date nights'], ['monthly_subscriptions', 'Subscriptions'],
];


export default function App() {
  const [themeMode, setThemeMode] = useState(() => { try { return localStorage.getItem('flipThemeMode') || 'dark'; } catch { return 'dark'; } });
  const theme = themes[themeMode];
  useEffect(() => {
    try { localStorage.setItem('flipThemeMode', themeMode); } catch {}
    document.body.style.background = theme.bg;
    document.documentElement.style.colorScheme = themeMode;
    document.documentElement.style.setProperty('--line', theme.border);
  }, [themeMode]);
  const s = useMemo(() => makeStyles(theme), [theme]);

  const [session, setSession] = useState(undefined);
  useEffect(() => {
    withTimeout(supabase.auth.getSession(), 10000, 'Sign-in check').then(async ({ data }) => {
      let at = 0; try { at = Number(localStorage.getItem(UNLOCK_KEY)) || 0; } catch {}
      if (data.session && Date.now() - at > UNLOCK_DAYS * 864e5) { clearCache(); await supabase.auth.signOut(); return setSession(null); }
      setSession(data.session || null);
    }).catch(e => { console.error(e); setSession(null); });   // never strand the app on Loading
    const { data: sub } = supabase.auth.onAuthStateChange((_e, sess) => setSession(sess || null));
    return () => sub.subscription.unsubscribe();
  }, []);

  if (window.location.pathname === '/privacy') return <Privacy theme={theme} />;
  if (session === undefined) return <Page theme={theme}><Header title="Flip" theme={theme} /><Skeleton theme={theme} heights={[84, 84, 84]} /></Page>;
  if (!session) return <Auth theme={theme} s={s} />;
  return <Shell theme={theme} s={s} session={session} themeMode={themeMode} setThemeMode={setThemeMode} />;
}

// ─── Lock screen: one household password (FLIP_PASSWORD in Vercel) ───────────
const UNLOCK_KEY = 'flipUnlockedAt';
const UNLOCK_DAYS = 30;
function Auth({ theme, s }) {
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const unlock = async () => {
    if (!password || busy) return;
    setBusy(true); setMsg('');
    try {
      const r = await fetch(`${API_URL}/api/unlock`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Could not unlock');
      try { localStorage.setItem(UNLOCK_KEY, String(Date.now())); } catch {}
      const { error } = await supabase.auth.setSession({ access_token: j.access_token, refresh_token: j.refresh_token });
      if (error) throw error;
    } catch (e) { setMsg(e.message); setPassword(''); } finally { setBusy(false); }
  };
  return (
    <div style={{ minHeight: '100vh', background: theme.bg, color: theme.text, display: 'grid', placeItems: 'center', padding: '1rem' }}>
      <form onSubmit={e => { e.preventDefault(); unlock(); }} style={{ width: '100%', maxWidth: 320 }}>
        <h1 style={{ fontSize: type.xxl, fontWeight: 700, margin: '0 0 1.25rem' }}>Flip</h1>
        <Field label="Household password" theme={theme}>
          <input style={s.input} type="password" value={password} autoFocus onChange={e => setPassword(e.target.value)} autoComplete="current-password" />
        </Field>
        <button type="submit" disabled={busy || !password} style={{ ...s.primaryBtn, width: '100%' }}>{busy ? 'Unlocking…' : 'Unlock'}</button>
        {msg && <div role="alert" style={s.error}>{msg}</div>}
      </form>
    </div>
  );
}

// ─── Shell: data + navigation ────────────────────────────────────────────────
const TABS = [
  ['home', 'Home', 'M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  ['close', 'Close', 'M20 6L9 17l-5-5'],
  ['flow', 'Flow', 'M3 6h5l3 6 3-6h7M3 18h5l3-6 3 6h7'],
  ['activity', 'Activity', 'M4 6h16M4 12h16M4 18h16'],
  ['settings', 'Settings', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z'],
];

function Shell({ theme, s, session, themeMode, setThemeMode }) {
  const [route, go] = useRoute();
  const { view } = route;
  const cached = useMemo(readCache, []);
  const [config, setConfig] = useState(cached.config || null);
  const [cards, setCards] = useState(cached.cards || []);
  const [items, setItems] = useState(cached.items || []);
  const [snapshot, setSnapshot] = useState(cached.snapshot || null);
  const [summaries, setSummaries] = useState(cached.summaries || {});   // card_id -> payoff summary
  const [owed, setOwed] = useState(cached.owed || null);
  const [flowLines, setFlowLines] = useState(cached.flowLines || []);
  const [syncing, setSyncing] = useState(false);
  const [loaded, setLoaded] = useState(!!cached.cards);
  const [toast, setToast] = useState('');

  const personNames = { person1: config?.person_1_name || 'Person 1', person2: config?.person_2_name || 'Person 2' };
  // Older transactions carry the original account names (mat, mara, gold_total); show those properly too.
  const bucketKey = b => ({ mat: 'person1', mara: 'person2' })[b] || b;
  const bucketLabel = b => ({ live: 'Live', give: 'Give', save: 'Save', ...personNames, marriage_starter: 'Marriage Starter', venmo: 'Venmo', reimbursed: 'Reimbursed', unmapped: 'Not assigned', primary: 'Main account' })[bucketKey(b)] || b;
  const bucketColor = b => ({ live: theme.live, give: theme.give, save: theme.save, person1: theme.mat, person2: theme.mara, marriage_starter: theme.accent, venmo: theme.venmo, reimbursed: theme.success })[bucketKey(b)] || theme.textMuted;

  const loadConfig = useCallback(async () => {
    const { data } = await supabase.from('app_config').select('*').order('created_at', { ascending: false }).limit(1).maybeSingle();
    setConfig(data || {});
  }, []);
  const loadCards = useCallback(async () => {
    const r = await authFetch(`${API_URL}/api/credit-cards`); const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Cards failed (${r.status})`);
    setCards(j.credit_cards || []); return j.credit_cards || [];
  }, []);
  const loadItems = useCallback(async () => { const { data } = await supabase.from('plaid_items').select('item_id, institution_name, last_synced'); setItems(data || []); }, []);
  const loadSnapshot = useCallback(async () => {
    const { data } = await supabase.from('balance_snapshots').select('buckets, cards, created_at').order('created_at', { ascending: false }).limit(1).maybeSingle();
    setSnapshot(data || null);
  }, []);
  const loadSummaries = useCallback(async (cardList) => {
    const out = {};
    await Promise.all((cardList || cards).map(async c => {
      try { const r = await authFetch(`${API_URL}/api/payoff/${c.card_id}`); const j = await r.json(); if (r.ok) out[c.card_id] = j; } catch {}
    }));
    setSummaries(prev => ({ ...prev, ...out }));
    return out;
  }, [cards]);
  const loadFlow = useCallback(async () => { const { data } = await supabase.from('flow_lines').select('*'); setFlowLines(data || []); }, []);
  const loadOwed = useCallback(async () => { try { const r = await authFetch(`${API_URL}/api/payoff/reimbursements`); if (r.ok) setOwed(await r.json()); } catch {} }, []);

  // Returns true when the banks actually sent something new (not throttled).
  const sync = useCallback(async (force = false) => {
    setSyncing(true);
    try {
      const rs = await Promise.all([
        authFetch(`${API_URL}/api/sync_transactions${force ? '?force=true' : ''}`, { method: 'POST' }),
        authFetch(`${API_URL}/api/sync_balances${force ? '?force=true' : ''}`, { method: 'POST' }),
      ]);
      const js = await Promise.all(rs.map(r => r.json().catch(() => ({}))));
      return force || js.some(j => j && !j.skipped);
    } catch (e) { console.error(e); return false; }
    finally { setSyncing(false); }
  }, []);

  const [loadError, setLoadError] = useState('');
  const refreshAll = useCallback(async (force = false) => {
    setLoadError('');
    try {
      // Database reads all at once; card summaries start as soon as the card list arrives.
      const cardsP = loadCards();
      await Promise.all([cardsP, loadItems(), loadSnapshot(), loadOwed(), loadFlow(), cardsP.then(c => loadSummaries(c))]);
    } catch (e) { console.error(e); setLoadError(e.message || 'Could not load'); }
    setLoaded(true);
    const changed = await sync(force);                                                 // then talk to Plaid, in the background
    if (!changed) return;                                                              // throttled: nothing new, skip the re-read
    try {
      const c = await loadCards();
      await Promise.all([loadItems(), loadSnapshot(), loadSummaries(c), loadOwed()]);
    } catch (e) { console.error(e); }
  }, [sync, loadCards, loadItems, loadSnapshot, loadSummaries, loadOwed, loadFlow]);

  useEffect(() => { loadConfig().catch(console.error); refreshAll(false); }, []);
  // Save what's on screen so the next open paints instantly.
  useEffect(() => { if (cards.length) writeCache({ config, cards, items, snapshot, summaries, owed, flowLines }); }, [config, cards, items, snapshot, summaries, owed, flowLines]);
  // Coming back to a card list after a payoff or a mapping change: re-read local state, no Plaid call.
  const lastView = useRef(view);   // the first paint is handled by refreshAll above
  useEffect(() => {
    const from = lastView.current; lastView.current = view;
    if (from === view || from === 'pay' || !cards.length || !['home', 'simple'].includes(view)) return;
    loadSummaries(cards); loadOwed(); loadSnapshot(); loadFlow();
  }, [view]);

  const toastTimer = useRef(null);
  const showToast = (t) => { setToast(t); clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(''), 3000); };
  const lastSynced = items.reduce((m, i) => i.last_synced && (!m || i.last_synced > m) ? i.last_synced : m, null);

  const loadProblem = loadError && (
    <div role="alert" style={{ ...s.error, display: 'flex', alignItems: 'center', gap: 12 }}>
      <span style={s.grow}>Couldn't reach Flip.{cards.length ? ' These are the last saved numbers.' : ''}</span>
      <button style={s.linkBtn} onClick={() => refreshAll(false)}>Try again</button>
    </div>
  );
  const shared = { theme, s, cards, summaries, loaded, loadProblem, bucketLabel, bucketColor, authFetch, apiUrl: API_URL, showToast, go, route };

  if (view === 'simple' || view === 'pay') return (
    <Page theme={theme}><SimpleView {...shared} reloadCard={async c => { const got = await loadSummaries([c]); if (!got[c.card_id]) throw new Error('Could not reload the card'); }} /></Page>
  );

  return (
    <Page theme={theme} wide={view !== 'activity'} nav>
      <button onClick={() => go('/')} style={{ ...s.linkBtn, display: 'flex', alignItems: 'center', gap: 2, marginLeft: '-0.4rem', marginTop: '-0.5rem' }}><Icon name="left" size={18} />Simple view</button>
      <main>
        {view === 'home' && <Home {...shared} {...{ snapshot, owed, syncing, lastSynced, refreshAll, flowLines, loadFlow }} />}
        {view === 'close' && <CloseView {...shared} onRefresh={() => refreshAll(true)} />}
        {view === 'flow' && <FlowView {...shared} {...{ session, config, supabase, personNames }} />}
        {view === 'activity' && <Activity {...shared} />}
        {view === 'settings' && <Settings {...shared} {...{ session, config, items, personNames, loadConfig, loadCards, loadItems, refreshAll, themeMode, setThemeMode }} />}
      </main>
      {toast && <div role="status" style={s.toast}>{toast}</div>}
      <nav style={s.nav}><div style={{ maxWidth: 560, margin: '0 auto', display: 'flex', justifyContent: 'space-around' }}>
        {TABS.map(([k, label, d]) => (
          <button key={k} onClick={() => go(`/${k}`)} aria-current={view === k ? 'page' : undefined} style={{ ...s.navBtn, color: view === k ? theme.accent : theme.textMuted }}>
            <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
            {label}
          </button>
        ))}
      </div></nav>
    </Page>
  );
}

// ─── Home ────────────────────────────────────────────────────────────────────
const daysUntil = (ymd) => Math.round((new Date(`${ymd}T00:00:00`) - new Date(`${new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' })}T00:00:00`)) / 86400000);

function cardStatus(theme, sm) {
  if (!sm) return ['', theme.textMuted];
  if (sm.linked === false) return ['Not connected', theme.textMuted];
  if (sm.completed) return ['Paid', theme.success];
  const rd = sm.readiness;
  if (rd?.after_payment == null) return ['No balance yet', theme.textMuted];
  if (rd.short) return [`Short ${fmt(-rd.after_payment)}`, theme.danger];
  return rd.below_cushion ? ['Under cushion', theme.warning] : ['Covered', theme.success];
}

function Home({ loadProblem, theme, s, cards, snapshot, summaries, owed, syncing, lastSynced, bucketLabel, bucketColor, refreshAll, go, loaded, flowLines, loadFlow, showToast }) {
  const soon = upcoming(flowLines || []);
  const [marking, setMarking] = useState(null);
  const markPaid = async (l) => {
    setMarking(l.id);
    const next = advance(l.next_due, l.cadence);
    const { error } = await supabase.from('flow_lines').update(next ? { next_due: next } : { next_due: null, active: false }).eq('id', l.id);
    if (error) showToast(`Couldn't mark ${l.name} paid. Try again.`);
    else { showToast(next ? `${l.name} is next due ${fmtDate(next)}` : `${l.name} is paid`); await loadFlow(); }
    setMarking(null);
  };
  const buckets = BUCKET_ORDER.filter(b => snapshot?.buckets?.[b] != null);
  const cardBalances = cards.filter(c => snapshot?.cards?.[c.card_id]);
  return (
    <>
      <Header title="Home" theme={theme} sub={syncing ? 'Updating…' : `Updated ${relTime(lastSynced)}`}
        right={<button onClick={() => refreshAll(true)} disabled={syncing} aria-label="Update from banks" title="Update from banks" style={s.iconBtn}><Icon name="refresh" className={syncing ? 'spin' : ''} /></button>} />
      {loadProblem}
      <div className="cols">
        <div>
          <h2 style={{ ...s.label, marginTop: 0 }}>Cards</h2>
          {!loaded && cards.length === 0 && <Skeleton theme={theme} heights={[212]} />}
          {loaded && !loadProblem && cards.length === 0 && <div style={s.card}><button style={s.secondaryBtn} onClick={() => go('/settings')}>Add a card</button></div>}
          {cards.length > 0 && <div className="divided" style={{ ...s.card, padding: '0 1rem' }}>
            {sortCards(cards, summaries).map(c => {
              const sm = summaries[c.card_id], linked = sm?.linked !== false, days = sm?.readiness?.days_until_due;
              const [status, tone] = cardStatus(theme, sm);
              return (
                <button key={c.card_id} onClick={() => linked ? go('/close', { card: c.card_id }) : go('/settings')} style={{ ...s.row, ...s.rowBtn, minHeight: 68 }}>
                  <Dot card color={cardColor(theme, c)} />
                  <div style={s.grow}>
                    <div style={{ fontWeight: 600 }}>{c.label}</div>
                    {sm && linked && !sm.completed && <div style={{ fontSize: type.sm, color: dueColor(theme, days) }}>{dueText(days, sm.period?.due)}</div>}
                    {!sm?.completed && sm?.needs_review_count > 0 && <div style={{ fontSize: type.sm, color: theme.accent }}>{sm.needs_review_count} to sort</div>}
                  </div>
                  <div style={s.num}>
                    <div style={{ fontWeight: 600 }}>{sm && linked ? fmt(sm.statement?.amount) : ''}</div>
                    <div style={{ fontSize: type.sm, color: tone }}>{status}</div>
                  </div>
                  <Icon name="right" size={18} color={theme.textMuted} />
                </button>
              );
            })}
          </div>}

          {owed?.pending_total > 0 && (
            <button onClick={() => go('/close')} style={{ ...s.card, ...s.row, ...s.rowBtn, background: theme.cardBg, border: `1px solid ${theme.warning}`, padding: '0.6rem 1rem' }}>
              <span style={s.grow}>Marriage Starter owes Save</span>
              <span style={{ ...s.num, fontWeight: 600 }}>{fmt(owed.pending_total)}</span>
              <Icon name="right" size={18} color={theme.textMuted} />
            </button>
          )}

          {soon.length > 0 && <>
            <h2 style={s.label}>Bills coming up</h2>
            <div className="divided" style={{ ...s.card, padding: '0 1rem' }}>
              {soon.map(l => (
                <div key={l.id} style={{ ...s.row, minHeight: 68 }}>
                  <div style={s.grow}>
                    <div style={{ fontWeight: 600 }}>{l.name}</div>
                    <div style={{ fontSize: type.sm, color: dueColor(theme, daysUntil(l.next_due)) }}>{dueText(daysUntil(l.next_due), l.next_due)}</div>
                    {l.paid_how && <div style={s.hint}>{l.paid_how}</div>}
                  </div>
                  <span style={{ ...s.num, fontWeight: 600 }}>{fmt(l.amount)}</span>
                  <button disabled={marking === l.id} aria-label={`Mark ${l.name} paid`} style={{ ...s.secondaryBtn, fontSize: type.sm, padding: '0 0.75rem' }} onClick={() => markPaid(l)}>Mark paid</button>
                </div>
              ))}
            </div>
          </>}
        </div>

        <div>
          <h2 style={{ ...s.label, marginTop: 0 }}>Account balances</h2>
          {!loaded && !snapshot && <Skeleton theme={theme} heights={[236]} />}
          {loaded && !loadProblem && !snapshot && <div style={s.card}><button style={s.secondaryBtn} onClick={() => go('/settings')}>Connect a bank</button></div>}
          {buckets.length > 0 && <div className="divided" style={{ ...s.card, padding: '0 1rem' }}>
            {buckets.map(b => (
              <div key={b} style={s.row}><Dot color={bucketColor(b)} /><span style={s.grow}>{bucketLabel(b)}</span><span style={{ ...s.num, fontWeight: 600 }}>{fmt(snapshot.buckets[b])}</span></div>
            ))}
          </div>}
          {cardBalances.length > 0 && <>
            <h2 style={s.label}>Card balances</h2>
            <div className="divided" style={{ ...s.card, padding: '0 1rem' }}>
              {cardBalances.map(c => (
                <div key={c.card_id} style={s.row}><Dot card color={cardColor(theme, c)} /><span style={s.grow}>{c.label}</span><span style={{ ...s.num, fontWeight: 600 }}>{fmt(snapshot.cards[c.card_id].total)}</span></div>
              ))}
            </div>
          </>}
        </div>
      </div>
    </>
  );
}

// ─── Activity ────────────────────────────────────────────────────────────────
function Activity({ theme, s, cards, bucketLabel, bucketColor, route, go }) {
  const filter = route.query.account || '';
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const latest = useRef(0);   // ignore answers for a filter you have already moved off
  const load = async (offset = 0) => {
    const id = ++latest.current;
    setLoading(true); setError(false);
    if (!offset) setRows([]);
    try {
      const p = new URLSearchParams({ limit: '60', offset: String(offset) }); if (filter) p.set('account_type', filter);
      const r = await authFetch(`${API_URL}/api/transactions?${p}`); const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      if (id !== latest.current) return;
      setRows(prev => offset ? [...prev, ...j.transactions] : j.transactions); setTotal(j.total || 0);
    } catch (e) { console.error(e); if (id === latest.current) setError(true); }
    finally { if (id === latest.current) setLoading(false); }
  };
  useEffect(() => { load(0); }, [filter]);
  const cardOf = t => cards.find(c => c.card_id === String(t).replace(/_total$/, ''));
  const groups = rows.reduce((g, t) => { (g[t.date] = g[t.date] || []).push(t); return g; }, {});
  return (
    <>
      <Header title="Activity" theme={theme} right={
        <select aria-label="Account" value={filter} onChange={e => go('/activity', { account: e.target.value }, { replace: true })} style={{ ...s.input, width: 'auto', maxWidth: '60%' }}>
          <option value="">All accounts</option>
          {BUCKET_ORDER.map(b => <option key={b} value={b}>{bucketLabel(b)}</option>)}
          {cards.map(c => <option key={c.card_id} value={c.card_id}>{c.label}</option>)}
        </select>} />
      {loading && rows.length === 0 && <Skeleton theme={theme} heights={[60, 60, 60, 60, 60, 60]} />}
      {Object.entries(groups).map(([date, txns]) => (
        <section key={date}>
          <h2 style={{ ...s.label, marginBottom: 0 }}>{fmtDay(date)}</h2>
          <div className="divided">
            {txns.map(t => {
              const card = cardOf(t.app_account_type);
              return (
                <div key={t.plaid_transaction_id} style={s.row}>
                  <Dot card={!!card} color={card ? cardColor(theme, card) : bucketColor(t.app_account_type)} />
                  <div style={s.grow}>
                    <div style={s.clip}>{t.merchant_name || t.name}</div>
                    <div style={s.hint}>{card?.label || bucketLabel(t.app_account_type)}{t.pending ? ' (pending)' : ''}</div>
                  </div>
                  <div style={{ ...s.num, fontWeight: 600, color: t.amount < 0 ? theme.success : theme.text }}>{t.amount < 0 ? '+' : ''}{fmt(Math.abs(t.amount))}</div>
                </div>
              );
            })}
          </div>
        </section>
      ))}
      {error && <div role="alert" style={{ ...s.error, display: 'flex', alignItems: 'center' }}><span style={s.grow}>Couldn't load transactions.</span><button style={s.linkBtn} onClick={() => load(rows.length)}>Try again</button></div>}
      {!error && rows.length > 0 && rows.length < total && <button onClick={() => load(rows.length)} disabled={loading} style={{ ...s.secondaryBtn, width: '100%', marginTop: '1rem' }}>{loading ? 'Loading…' : `Show more (${total - rows.length} left)`}</button>}
      {!loading && !error && rows.length === 0 && <p style={{ color: theme.textMuted }}>No transactions{filter ? ' for this account' : ' yet'}.</p>}
    </>
  );
}

// ─── Settings ────────────────────────────────────────────────────────────────
function CardForm({ card, isNew, theme, s, personNames, onSave, onCancel }) {
  const [form, setForm] = useState(card);
  const [busy, setBusy] = useState(false);
  const day = v => v ? Number(v) : null;
  return (
    <form onSubmit={async e => { e.preventDefault(); setBusy(true); await onSave(form); setBusy(false); }} style={{ padding: '0.75rem 0' }}>
      <Field label="Card name" theme={theme}><input style={s.input} required value={form.label} onChange={e => setForm({ ...form, label: e.target.value })} /></Field>
      <div className="pair">
        <Field label="Due day" theme={theme}><input style={s.input} type="number" required min="1" max="31" value={form.due_day || ''} onChange={e => setForm({ ...form, due_day: day(e.target.value) })} /></Field>
        <Field label="Statement closing day" theme={theme}><input style={s.input} type="number" min="1" max="31" value={form.statement_close_day || ''} onChange={e => setForm({ ...form, statement_close_day: day(e.target.value) })} /></Field>
      </div>
      <Field label="Paid from" theme={theme}>
        <select style={s.input} value={form.paid_from_bucket || 'live'} onChange={e => setForm({ ...form, paid_from_bucket: e.target.value })}>
          <option value="live">Live</option><option value="person1">{personNames.person1}</option><option value="person2">{personNames.person2}</option>
        </select>
      </Field>
      <div style={{ display: 'flex', gap: 8 }}><button type="submit" disabled={busy} style={s.primaryBtn}>{isNew ? 'Add card' : 'Save card'}</button><button type="button" style={s.secondaryBtn} onClick={onCancel}>Cancel</button></div>
    </form>
  );
}

function Settings({ theme, s, session, config, cards, items, personNames, loadConfig, loadCards, loadItems, refreshAll, showToast, themeMode, setThemeMode }) {
  const [form, setForm] = useState(null);
  useEffect(() => { if (config) setForm({ ...config }); }, [config]);
  const [editing, setEditing] = useState(null);     // card_id, or 'new'
  const [mapping, setMapping] = useState(false);    // looking up accounts is a paid bank call, so only on request
  const [mapKey, setMapKey] = useState(0);
  const [saving, setSaving] = useState(false);

  const saveConfig = async (e) => {
    e.preventDefault(); setSaving(true);
    const keys = ['person_1_name', 'person_2_name', 'cushion', ...LIVE_LINES.map(([k]) => k)];
    const row = { user_id: session.user.id, updated_at: new Date().toISOString() };
    keys.forEach(k => { if (form[k] !== undefined && form[k] !== '') row[k] = form[k]; });
    const { error } = await supabase.from('app_config').upsert(row, { onConflict: 'user_id' });
    if (error) showToast(`Couldn't save. ${error.message}`); else { showToast('Household saved'); await loadConfig(); }
    setSaving(false);
  };
  const saveCard = async (card) => {
    let id = card.card_id;
    if (!id) {   // new card: make an id from its name
      const base = card.label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 20) || 'card';
      id = base; for (let n = 2; cards.some(c => c.card_id === id); n++) id = `${base}_${n}`;
    }
    try {
      const r = await authFetch(`${API_URL}/api/credit-cards`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...card, card_id: id }) });
      const j = await r.json(); if (!r.ok) throw new Error(j.error);
      setEditing(null); await loadCards(); showToast('Card saved');
    } catch (e) { showToast(`Couldn't save the card. ${e.message || 'Try again.'}`); }
  };
  const removeItem = async (item) => {
    if (!window.confirm(`Disconnect ${item.institution_name}? Its past transactions stay in Flip.`)) return;
    try {
      const r = await authFetch(`${API_URL}/api/items/${item.item_id}`, { method: 'DELETE' });
      if (!r.ok) throw new Error();
      await loadItems(); showToast(`${item.institution_name} disconnected`);
    } catch { showToast(`Couldn't disconnect ${item.institution_name}. Try again.`); }
  };

  const num = (k, v) => setForm(f => ({ ...f, [k]: v === '' ? '' : Number(v) }));
  const livePlanTotal = form ? LIVE_LINES.reduce((t, [k]) => t + (Number(form[k]) || 0), 0) : 0;

  return (
    <>
      <Header title="Settings" theme={theme} />
      <div className="cols">
        <div>
          <h2 style={{ ...s.label, marginTop: 0 }}>Cards</h2>
          <div className="divided" style={{ ...s.card, padding: '0 1rem' }}>
            {cards.map(c => editing === c.card_id
              ? <CardForm key={c.card_id} card={c} theme={theme} s={s} personNames={personNames} onSave={saveCard} onCancel={() => setEditing(null)} />
              : (
                <div key={c.card_id} style={s.row}>
                  <Dot card color={cardColor(theme, c)} />
                  <div style={s.grow}>
                    <div style={{ fontWeight: 600 }}>{c.label}</div>
                    <div style={s.hint}>{c.due_day ? `Due the ${ordinal(c.due_day)}` : 'Needs a due day'}, paid from {personNames[c.paid_from_bucket] || 'Live'}</div>
                  </div>
                  <button style={s.linkBtn} aria-label={`Edit ${c.label}`} onClick={() => setEditing(c.card_id)}>Edit</button>
                </div>
              ))}
            {editing === 'new'
              ? <CardForm isNew card={{ label: '', due_day: null, statement_close_day: null, paid_from_bucket: 'live' }} theme={theme} s={s} personNames={personNames} onSave={saveCard} onCancel={() => setEditing(null)} />
              : <div><button style={s.linkBtn} onClick={() => setEditing('new')}>Add a card</button></div>}
          </div>

          <h2 style={s.label}>Banks</h2>
          <div className="divided" style={{ ...s.card, padding: '0 1rem' }}>
            {items.map(i => (
              <div key={i.item_id} style={s.row}>
                <div style={s.grow}><div style={{ fontWeight: 600 }}>{i.institution_name}</div><div style={s.hint}>Updated {relTime(i.last_synced)}</div></div>
                <button style={{ ...s.linkBtn, color: theme.danger }} aria-label={`Disconnect ${i.institution_name}`} onClick={() => removeItem(i)}>Disconnect</button>
              </div>
            ))}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, padding: '0.75rem 0' }}>
              <PlaidLink s={s} authFetch={authFetch} onSuccess={async () => { showToast('Connected. Now assign its accounts.'); await loadItems(); setMapping(true); setMapKey(k => k + 1); }} />
              {items.length > 0 && !mapping && <button style={s.secondaryBtn} onClick={() => setMapping(true)}>Assign accounts</button>}
            </div>
            {mapping && <AccountMappingUI key={mapKey + items.length} theme={theme} s={s} authFetch={authFetch} cards={cards} personNames={personNames} onCancel={() => setMapping(false)}
              onSaved={async () => { setMapping(false); showToast('Accounts saved. Updating…'); await refreshAll(true); showToast('Up to date'); }} />}
          </div>
        </div>

        <div>
          {form && (
            <form onSubmit={saveConfig}>
              <h2 style={{ ...s.label, marginTop: 0 }}>Household</h2>
              <div style={s.card}>
                <div className="pair">
                  <Field label="First person" theme={theme}><input style={s.input} value={form.person_1_name || ''} onChange={e => setForm({ ...form, person_1_name: e.target.value })} /></Field>
                  <Field label="Second person" theme={theme}><input style={s.input} value={form.person_2_name || ''} onChange={e => setForm({ ...form, person_2_name: e.target.value })} /></Field>
                </div>
                <Field label="Cushion to keep after paying a card" theme={theme}><input style={s.input} type="number" step="0.01" value={form.cushion ?? ''} onChange={e => num('cushion', e.target.value)} /></Field>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600, margin: '1rem 0 0.25rem' }}><span>Monthly Live plan for the P&L</span><span style={s.num}>{fmt(livePlanTotal)}</span></div>
                {LIVE_LINES.map(([k, label]) => (
                  <label key={k} style={{ ...s.row, padding: '0.2rem 0' }}>
                    <span style={s.grow}>{label}</span>
                    <input style={{ ...s.input, width: 120, textAlign: 'right' }} type="number" step="0.01" value={form[k] ?? ''} onChange={e => num(k, e.target.value)} />
                  </label>
                ))}
                <button type="submit" disabled={saving} style={{ ...s.primaryBtn, marginTop: '0.75rem' }}>{saving ? 'Saving…' : 'Save household'}</button>
              </div>
            </form>
          )}

          <h2 style={s.label}>This device</h2>
          <div className="divided" style={{ ...s.card, padding: '0 1rem' }}>
            <div style={s.row}><span style={s.grow}>Theme</span><Segmented label="Theme" theme={theme} value={themeMode} onChange={setThemeMode} options={[['light', 'Light'], ['dark', 'Dark']]} /></div>
            <div style={s.row}><span style={s.grow}>Stays unlocked for {UNLOCK_DAYS} days</span><button style={s.linkBtn} onClick={() => { try { localStorage.removeItem(UNLOCK_KEY); } catch {} clearCache(); supabase.auth.signOut(); }}>Lock now</button></div>
          </div>
          <a href="/privacy" style={{ color: theme.textMuted, fontSize: type.sm }}>Privacy policy</a>
        </div>
      </div>
    </>
  );
}
