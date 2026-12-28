import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { createClient } from '@supabase/supabase-js';
import { processLock } from '@supabase/auth-js';
import { themes } from './theme';
import { useRoute } from './route';
import { API_URL, makeApi } from './api';
import { type, makeStyles, Page, Header, Field, Mark, Problem, Skeleton } from './ui';
import Privacy from './Privacy';
import CardsView from './components/CardsView';
import SpendingView from './components/SpendingView';
import PlanView from './components/PlanView';
import SettingsView from './components/SettingsView';

// ─── Flip ────────────────────────────────────────────────────────────────────
// Three tabs: Cards (what to pay next), Spending (how the month went), Plan (where paychecks go).
// Settings sits behind the icon at the top. This file loads the data and picks the screen.

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const MISSING_ENV = [!supabaseUrl && 'VITE_SUPABASE_URL', !supabaseKey && 'VITE_SUPABASE_ANON_KEY'].filter(Boolean);
if (MISSING_ENV.length) {
  document.body.innerHTML = `<div style="font-family:Figtree,system-ui,sans-serif;padding:2rem;max-width:520px;margin:10vh auto;color:#EEF1F5;background:#191D24;border-radius:12px">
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
const api = makeApi(authFetch);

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
  if (session === undefined) return <Page theme={theme}><Header brand theme={theme} /><Skeleton theme={theme} heights={[176, 132]} /></Page>;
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
        <h1 style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: type.xxl, fontWeight: 700, margin: '0 0 1.5rem' }}><Mark size={40} a={theme.text} b={theme.accent} />Flip</h1>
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
  ['cards', '/', 'Cards', 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18'],
  ['spending', '/spending', 'Spending', 'M5 20v-7M12 20V4M19 20v-10'],
  ['plan', '/plan', 'Plan', 'M12 3v9l6.5 6.2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z'],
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
  const [payNews, setPayNews] = useState([]);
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
  const loadPay = useCallback(async () => { try { setPayNews((await api('pay')).news); } catch (e) { console.error(e); } }, []);
  const loadOwed = useCallback(async () => { try { const r = await authFetch(`${API_URL}/api/payoff/reimbursements`); if (r.ok) setOwed(await r.json()); } catch {} }, []);

  // Returns true when the banks were actually read (not throttled). `live` also asks for
  // up-to-the-minute balances: those cost money, so only a tap does it and the server caps it.
  const sync = useCallback(async (force = false, live = false) => {
    setSyncing(true);
    try {
      // Transactions first, then balances, so a balance is never missing the transactions behind it.
      const post = path => authFetch(`${API_URL}/api/${path}`, { method: 'POST' }).then(r => r.json().catch(() => ({})));
      const txns = await post(`sync_transactions${force ? '?force=true' : ''}`);
      if (txns.skipped) return false;
      const bal = await post(`sync_balances?${live ? 'live=true' : 'force=true'}`);
      if (live && bal.live === 'limit') showToast("This month's live checks are used up. These are your bank's latest numbers.");
      else if (live && (!bal.success || bal.live === 'failed')) showToast("Couldn't check your banks. Try again in a minute.");
      return true;
    } catch (e) { console.error(e); if (live) showToast("Couldn't check your banks. Try again in a minute."); return false; }
    finally { setSyncing(false); }
  }, []);

  const [loadError, setLoadError] = useState('');
  const toastTimer = useRef(null);
  const refreshAll = useCallback(async (force = false, live = false) => {
    setLoadError('');
    try {
      // Database reads all at once; card summaries start as soon as the card list arrives.
      const cardsP = loadCards();
      await Promise.all([cardsP, loadItems(), loadSnapshot(), loadOwed(), loadFlow(), loadPay(), cardsP.then(c => loadSummaries(c))]);
    } catch (e) { console.error(e); setLoadError(e.message || 'Could not load'); }
    setLoaded(true);
    const changed = await sync(force, live);                                                 // then talk to Plaid, in the background
    if (!changed) return;                                                              // throttled: nothing new, skip the re-read
    try {
      // Let Flip tick off bills and repayments the bank now shows, then re-read everything.
      const done = await api('reconcile', {}).catch(e => { console.error(e); return { bills: [] }; });
      if (done.bills.length) showToast(done.bills.length === 1 ? `${done.bills[0].name} went through` : `${done.bills.length} bills went through`);
      else if (done.owes?.length) showToast(done.owes.length === 1 ? `${bucketLabel(done.owes[0].from)} paid ${bucketLabel(done.owes[0].to)} back` : `${done.owes.length} things you owed are settled`);
      const c = await loadCards();
      await Promise.all([loadItems(), loadSnapshot(), loadSummaries(c), loadOwed(), loadFlow(), loadPay()]);
    } catch (e) { console.error(e); }
  }, [sync, loadCards, loadItems, loadSnapshot, loadSummaries, loadOwed, loadFlow]);

  useEffect(() => { loadConfig().catch(console.error); refreshAll(false); }, []);
  // Save what's on screen so the next open paints instantly.
  useEffect(() => { if (cards.length) writeCache({ config, cards, items, snapshot, summaries, owed, flowLines }); }, [config, cards, items, snapshot, summaries, owed, flowLines]);
  // Coming back to a card list after a payoff or a mapping change: re-read local state, no Plaid call.
  const lastView = useRef(view);   // the first paint is handled by refreshAll above
  useEffect(() => {
    const from = lastView.current; lastView.current = view;
    if (from === view || !cards.length || view !== 'cards') return;
    loadSummaries(cards); loadOwed(); loadSnapshot(); loadFlow();
  }, [view]);

  const showToast = (t) => { setToast(t); clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(''), 3000); };
  // Balances are only as fresh as the oldest one on screen.
  const meta = snapshot?.cards?._meta || {};
  const ages = Object.values(meta.as_of || {});
  const balancesAsOf = ages.length && ages.every(Boolean) ? ages.reduce((a, b) => new Date(a) < new Date(b) ? a : b) : null;

  const loadProblem = loadError && <Problem s={s} onRetry={() => refreshAll(false)}>Couldn't reach Flip.{cards.length ? ' These are the last saved numbers.' : ''}</Problem>;
  const reloadCard = async c => { const got = await loadSummaries([c]); if (!got[c.card_id]) throw new Error('Could not reload the card'); };
  // After a settings change that affects the math (percentages, cushion, due days, rules).
  const reloadAll = async () => { try { await loadSummaries(await loadCards()); } catch (e) { console.error(e); } };
  const onLock = () => { try { localStorage.removeItem(UNLOCK_KEY); } catch {} clearCache(); supabase.auth.signOut(); };
  const shared = { theme, s, api, supabase, authFetch, session, config, cards, items, summaries, snapshot, owed, flowLines, payNews, loadPay, loaded, loadProblem, syncing, balancesAsOf, attention: meta.attention || {}, personNames, bucketLabel, bucketColor,
    refreshAll, reloadCard, reloadAll, loadConfig, loadCards, loadItems, loadOwed, loadFlow, showToast, go, route };

  const tab = view === 'transactions' ? 'spending' : view;
  return (
    <Page theme={theme} wide={view !== 'transactions'} nav>
      <main>
        {view === 'cards' && <CardsView {...shared} />}
        {(view === 'spending' || view === 'transactions') && <SpendingView {...shared} />}
        {view === 'plan' && <PlanView {...shared} />}
        {view === 'settings' && <SettingsView {...shared} {...{ themeMode, setThemeMode, onLock, unlockDays: UNLOCK_DAYS }} />}
      </main>
      {toast && <div role="status" style={s.toast}>{toast}</div>}
      <nav style={s.nav}><div style={{ maxWidth: 420, margin: '0 auto', display: 'flex', justifyContent: 'space-around' }}>
        {TABS.map(([k, path, label, d]) => (
          <button key={k} onClick={() => go(path)} aria-current={tab === k ? 'page' : undefined} style={{ ...s.navBtn, color: tab === k ? theme.accent : theme.textMuted }}>
            <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
            {label}
          </button>
        ))}
      </div></nav>
    </Page>
  );
}
