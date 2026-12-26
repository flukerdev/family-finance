// ─── Every bank call Flip makes, and what it costs ─────────────────────────────
// Free, as often as we like:    accountsGet (balances as of the bank's last update), itemGet, transactionsSync
// Monthly, fixed per account:   transactions, and card statements (liabilitiesGet)
// Paid per call:                accountsBalanceGet. step 6 of syncBanks() is the ONLY place that may call it.
//
// Bookkeeping lives in balance_snapshots.cards._meta, so no extra table is needed:
//   live      paid checks this row used        as_of     bucket -> when that balance was true
//   base      bucket -> balance at the bank's last full update, and base_as_of for when that was
//   attention item_id -> 'login' | 'consent'   accounts / statement_cards -> what the monthly fees are based on

// Rates from the Plaid dashboard notes in CLAUDE.md. They only drive the estimate and the cap.
export const RATES = { transactions: 0.30, statements: 0.20, live: 0.10 };
export const LIVE_CHECKS_PER_MONTH = 20;   // $2
export const MONTHLY_LIMIT = 10;           // dollars, everything included
const LIVE_COOLDOWN_MS = 5 * 60 * 1000;    // a double tap should not pay twice
const DAY_MS = 86400000;

const code = err => err?.response?.data?.error_code || '';
const NEEDS_LOGIN = ['ITEM_LOGIN_REQUIRED', 'ITEM_LOCKED', 'USER_SETUP_REQUIRED', 'INVALID_CREDENTIALS', 'PENDING_EXPIRATION', 'PENDING_DISCONNECT', 'ACCESS_NOT_GRANTED'];
const NEEDS_CONSENT = ['ADDITIONAL_CONSENT_REQUIRED'];

export const estimate = ({ accounts = 0, statement_cards = 0 }, live) =>
  Math.round((accounts * RATES.transactions + statement_cards * RATES.statements + live * RATES.live) * 100) / 100;

// How many paid checks this calendar month (UTC, like the bill) has used. Throws if it cannot
// tell, so a database problem can never lead to unlimited spending.
export async function liveUsed(supabase, now = new Date()) {
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const { data, error } = await supabase.from('balance_snapshots').select('cards').gte('created_at', from).gt('cards->_meta->live', 0).limit(1000);
  if (error) throw new Error(error.message);
  return (data || []).reduce((n, r) => n + (Number(r.cards?._meta?.live) || 0), 0);
}

// ─── Reading the banks ───────────────────────────────────────────────────────
// Free balances plus when each bank last updated them.
async function readBank(plaid, item) {
  const [accounts, info] = await Promise.all([
    plaid.accountsGet({ access_token: item.access_token }),
    plaid.itemGet({ access_token: item.access_token }).catch(() => null),
  ]);
  const problem = info?.data?.item?.error?.error_code;
  return {
    accounts: accounts.data.accounts.map(a => ({ ...a, item_id: item.item_id })),
    as_of: info?.data?.status?.transactions?.last_successful_update || null,
    attention: NEEDS_LOGIN.includes(problem) ? 'login' : null,
  };
}

// The real statement for each card at one bank: { account_id: { balance, issued, due, paid, paid_on } }
async function readStatements(plaid, item) {
  const { data } = await plaid.liabilitiesGet({ access_token: item.access_token });
  return Object.fromEntries((data.liabilities?.credit || []).filter(c => c.account_id && c.last_statement_balance != null && c.last_statement_issue_date)
    .map(c => [c.account_id, { balance: Number(c.last_statement_balance), issued: c.last_statement_issue_date, due: c.next_payment_due_date || null,
      paid: c.last_payment_amount != null ? Number(c.last_payment_amount) : null, paid_on: c.last_payment_date || null }]));
}

// ─── Turning accounts into buckets ───────────────────────────────────────────
const LEGACY = { mat: 'person1', mara: 'person2' };
function addToBuckets(out, mapping, amount, config) {
  const add = (b, v) => { out[b] = Math.round(((out[b] || 0) + v) * 100) / 100; };
  if (mapping.mapping_mode === 'primary') {
    const give = amount * Number(config.split_give ?? 0.2), save = amount * Number(config.split_save ?? 0.15);
    add('give', give); add('save', save); add('live', amount - give - save);
  } else {
    const b = mapping.bucket || LEGACY[mapping.app_account_type] || mapping.app_account_type;
    if (b) add(b, amount);
  }
}
// A bank can leave a balance blank. That means unknown, never $0.
const known = a => a.balances?.current != null;
const cardIdOf = m => m.card_id || (/_total$/.test(m.app_account_type || '') ? m.app_account_type.replace('_total', '') : null);
const isCard = m => m.mapping_mode === 'credit_card' || (!m.mapping_mode && !!cardIdOf(m));
const newer = (a, b) => !!a && (!b || new Date(a) > new Date(b));

// One sync. `live` asks for up-to-the-minute balances for the accounts that pay the cards.
// Returns { snapshot, live: 'used' | 'recent' | 'limit' | 'failed' | null }.
export async function syncBanks({ supabase, plaid, userId, live = false, now = new Date() }) {
  const must = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
  const [items, mappings, cards, configs, snaps] = await Promise.all([
    supabase.from('plaid_items').select('*').then(must),
    supabase.from('account_mappings').select('*').then(must),
    supabase.from('credit_cards').select('*').then(must),
    supabase.from('app_config').select('split_give, split_save').order('created_at', { ascending: false }).limit(1).then(must),
    supabase.from('balance_snapshots').select('*').order('created_at', { ascending: false }).limit(1).then(must),
  ]);
  if (!items?.length) return { snapshot: null, message: 'No connected accounts' };
  const config = configs?.[0] || {}, prev = snaps?.[0] || {}, was = prev.cards?._meta || {};
  const mapOf = Object.fromEntries((mappings || []).map(m => [m.plaid_account_id, m]));

  // 1. Free balances from every bank.
  const banks = [], attention = {};
  await Promise.all(items.map(async item => {
    try { const b = await readBank(plaid, item); banks.push({ item, ...b }); if (b.attention) attention[item.item_id] = b.attention; }
    catch (e) { console.error('balances', item.institution_name, code(e) || e.message); if (NEEDS_LOGIN.includes(code(e))) attention[item.item_id] = 'login'; }
  }));
  const pays = b => b.accounts.some(a => mapOf[a.account_id] && !isCard(mapOf[a.account_id]));
  const cardsAt = b => b.accounts.filter(a => mapOf[a.account_id] && isCard(mapOf[a.account_id]));

  // 2. Real statements, only from banks that hold one of our cards.
  const statements = {};
  let statementCards = 0, missed = false;
  await Promise.all(banks.filter(b => cardsAt(b).length).map(async b => {
    try { Object.assign(statements, await readStatements(plaid, b.item)); statementCards += cardsAt(b).length; }
    catch (e) { missed = true; console.error('statements', b.item.institution_name, code(e) || e.message); if (NEEDS_CONSENT.includes(code(e)) && !attention[b.item.item_id]) attention[b.item.item_id] = 'consent'; }
  }));

  // One failed read does not stop the monthly fee, so keep counting those cards.
  if (missed || banks.length < items.length) statementCards = Math.max(statementCards, was.statement_cards || 0);
  const meta = {
    live: 0, attention, statement_cards: statementCards,
    accounts: banks.reduce((n, b) => n + b.accounts.length, 0) + (items.length > banks.length ? Math.max(0, (was.accounts || 0) - banks.reduce((n, b) => n + b.accounts.length, 0)) : 0),
    as_of: { ...was.as_of }, base: { ...was.base }, base_as_of: { ...was.base_as_of }, live_at: was.live_at || null,
  };
  const buckets = { ...(prev.buckets || {}) };
  const snapCards = { ...(prev.cards || {}) };

  // 3. Buckets: take the bank's number unless we already hold a newer one from a live check.
  // A bucket with an account we could not read keeps its last number instead of showing part of it.
  const free = {}, freeAsOf = {}, unread = new Set();
  const readable = new Set(banks.flatMap(b => b.accounts.filter(known).map(a => a.account_id)));
  const listed = new Set(banks.flatMap(b => b.accounts.map(a => a.account_id)));
  for (const m of mappings || []) {
    if (isCard(m) || readable.has(m.plaid_account_id) || (!listed.has(m.plaid_account_id) && banks.length === items.length)) continue;   // the last case is an account that no longer exists
    const one = {}; addToBuckets(one, m, 1, config); Object.keys(one).forEach(k => unread.add(k));
  }
  for (const b of banks) for (const a of b.accounts) {
    const m = mapOf[a.account_id]; if (!m || isCard(m)) continue;
    const one = {}; addToBuckets(one, m, Number(a.balances.current) || 0, config);
    for (const [k, v] of Object.entries(one)) {
      free[k] = Math.round(((free[k] || 0) + v) * 100) / 100;
      freeAsOf[k] = !(k in freeAsOf) ? b.as_of : freeAsOf[k] && b.as_of ? (newer(freeAsOf[k], b.as_of) ? b.as_of : freeAsOf[k]) : null;   // as old as its oldest part
    }
  }
  for (const [k, v] of Object.entries(free)) {
    if (unread.has(k)) continue;
    const at = freeAsOf[k], held = meta.as_of[k];
    const heldIsLive = held && was.live_at === held;
    if (at ? !heldIsLive || newer(at, held) : !heldIsLive || now - new Date(held) > DAY_MS) { buckets[k] = v; meta.as_of[k] = at; }
    if (at && (!meta.base_as_of[k] || newer(at, meta.base_as_of[k]))) { meta.base[k] = v; meta.base_as_of[k] = at; }
  }

  // 4. Cards: what is owed today, and the last real statement.
  for (const b of banks) for (const a of cardsAt(b)) {
    const id = cardIdOf(mapOf[a.account_id]); if (!id) continue;
    const total = known(a) ? Math.abs(Number(a.balances.current)) : prev.cards?.[id]?.total ?? null, old = prev.cards?.[id]?.last_statement || null, got = statements[a.account_id];
    // Remember the previous closing date: it is where this statement's charges begin.
    const last = got ? { ...got, previous_issued: old && old.issued !== got.issued ? old.issued : old?.previous_issued || null } : old;
    snapCards[id] = { total, statement: last ? last.balance : total, last_statement: last };
  }
  snapCards._meta = meta;

  const save = (row, patch) => row
    ? supabase.from('balance_snapshots').update(patch).eq('id', row.id).select().then(must).then(d => d[0])
    : supabase.from('balance_snapshots').insert({ user_id: userId, ...patch }).select().then(must).then(d => d[0]);

  // 5. Only banks that answered count as checked.
  if (banks.length) must(await supabase.from('plaid_items').update({ last_synced: now.toISOString() }).in('item_id', banks.map(b => b.item.item_id)));

  // 6. Paid: live balances for the accounts that pay the cards, if there is room under the cap.
  let row = null, liveResult = null;
  if (live) {
    const targets = banks.filter(pays);
    const used = await liveUsed(supabase, now);
    if (was.live_at && now - new Date(was.live_at) < LIVE_COOLDOWN_MS) liveResult = 'recent';
    else if (!targets.length) liveResult = 'failed';
    else if (used + targets.length > LIVE_CHECKS_PER_MONTH || estimate(meta, used + targets.length) > MONTHLY_LIMIT) liveResult = 'limit';
    else {
      // Write the cost down first, so a crash half way still counts against the cap.
      meta.live = targets.length;
      row = await save(null, { buckets, cards: snapCards });
      // Count again with our own row in it, so two phones tapping at once cannot slip past the cap.
      if (await liveUsed(supabase, now) > LIVE_CHECKS_PER_MONTH) {
        meta.live = 0;
        return { snapshot: await save(row, { buckets, cards: snapCards }), live: 'limit' };
      }
      const got = {};
      const oks = await Promise.all(targets.map(async b => {
        try { const { data } = await plaid.accountsBalanceGet({ access_token: b.item.access_token }); data.accounts.filter(known).forEach(a => { got[a.account_id] = Number(a.balances.current); }); return true; }
        catch (e) { console.error('live', b.item.institution_name, code(e) || e.message); if (NEEDS_LOGIN.includes(code(e))) attention[b.item.item_id] = 'login'; return false; }
      }));
      if (oks.every(Boolean)) {
        const fresh = {};
        const blank = new Set(unread);
        for (const b of targets) for (const a of b.accounts) {
          const m = mapOf[a.account_id]; if (!m || isCard(m)) continue;
          if (got[a.account_id] == null) { const one = {}; addToBuckets(one, m, 1, config); Object.keys(one).forEach(k => blank.add(k)); }
          else addToBuckets(fresh, m, got[a.account_id], config);
        }
        blank.forEach(k => delete fresh[k]);
        const at = now.toISOString();
        for (const [k, v] of Object.entries(fresh)) { buckets[k] = v; meta.as_of[k] = at; }
        meta.live_at = at; liveResult = 'used';
      } else liveResult = 'failed';
    }
  }
  const snapshot = await save(row, { buckets, cards: snapCards });

  // 7. The bank knows the due and closing days better than Settings does.
  for (const c of cards || []) {
    const s = snapCards[c.card_id]?.last_statement; if (!s) continue;
    const patch = {}, close = Number(s.issued.slice(8, 10)), due = s.due ? Number(s.due.slice(8, 10)) : null;
    if (close !== c.statement_close_day) patch.statement_close_day = close;
    if (due && due !== c.due_day) patch.due_day = due;
    if (Object.keys(patch).length) must(await supabase.from('credit_cards').update(patch).eq('card_id', c.card_id));
  }
  return { snapshot, live: liveResult };
}

// This month's estimated bill, for Settings.
export async function bankFees(supabase) {
  const { data, error } = await supabase.from('balance_snapshots').select('cards').order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(error.message);
  const meta = data?.cards?._meta;
  if (!meta) return null;
  const used = await liveUsed(supabase);
  return { estimate: estimate(meta, used), limit: MONTHLY_LIMIT };
}
