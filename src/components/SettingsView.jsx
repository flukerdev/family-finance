import { useState, useEffect } from 'react';
import { cardColor } from '../theme';
import { fmt, relTime, ordinal, type, Header, Field, Dot, Disclosure, Segmented } from '../ui';
import PlaidLink from './PlaidLink';
import AccountMappingUI from './AccountMappingUI';

// ─── Settings ────────────────────────────────────────────────────────────────
function CardForm({ card, isNew, fromBank, theme, s, personNames, onSave, onCancel }) {
  const [form, setForm] = useState(card);
  const [busy, setBusy] = useState(false);
  const day = v => v ? Number(v) : null;
  return (
    <form onSubmit={async e => { e.preventDefault(); setBusy(true); await onSave(form); setBusy(false); }} style={{ padding: '0.75rem 0' }}>
      <Field label="Card name" theme={theme}><input style={s.input} required value={form.label} onChange={e => setForm({ ...form, label: e.target.value })} /></Field>
      {/* Once the bank reports the statement, its dates win and there is nothing to type. */}
      {!fromBank && <div className="pair">
        <Field label="Due day" theme={theme}><input style={s.input} type="number" required min="1" max="31" value={form.due_day || ''} onChange={e => setForm({ ...form, due_day: day(e.target.value) })} /></Field>
        <Field label="Statement closing day" theme={theme}><input style={s.input} type="number" min="1" max="31" value={form.statement_close_day || ''} onChange={e => setForm({ ...form, statement_close_day: day(e.target.value) })} /></Field>
      </div>}
      <Field label="Paid from" theme={theme}>
        <select style={s.input} value={form.paid_from_bucket || 'live'} onChange={e => setForm({ ...form, paid_from_bucket: e.target.value })}>
          <option value="live">Live</option><option value="person1">{personNames.person1}</option><option value="person2">{personNames.person2}</option>
        </select>
      </Field>
      <div style={{ display: 'flex', gap: 8 }}><button type="submit" disabled={busy} style={s.primaryBtn}>{isNew ? 'Add card' : 'Save card'}</button><button type="button" style={s.secondaryBtn} onClick={onCancel}>Cancel</button></div>
    </form>
  );
}

export default function SettingsView({ theme, s, api, supabase, authFetch, session, config, cards, items, personNames, loadConfig, loadCards, loadItems, refreshAll, reloadAll, snapshot, attention, bucketLabel, onLock, unlockDays, showToast, themeMode, setThemeMode }) {
  const [form, setForm] = useState(null);
  // Percentages are stored as fractions (0.2) and edited as whole numbers (20).
  const toPct = v => Math.round(Number(v) * 10000) / 100;
  useEffect(() => { if (config) setForm({ person_1_name: config.person_1_name || '', person_2_name: config.person_2_name || '', cushion: config.cushion ?? '', give: toPct(config.split_give ?? 0.2), save: toPct(config.split_save ?? 0.15) }); }, [config]);
  const [editing, setEditing] = useState(null);     // card_id, or 'new'
  const [mapping, setMapping] = useState(false);
  const [mapKey, setMapKey] = useState(0);
  const [fees, setFees] = useState(null);
  useEffect(() => { api('bank_fees').then(j => setFees(j.fees)).catch(console.error); }, [snapshot]);
  const ISSUE = { login: ['Needs you to sign in again', 'Sign in'], consent: ['Statements not shared', 'Allow'] };
  const [saving, setSaving] = useState(false);

  const saveConfig = async (e) => {
    e.preventDefault(); setSaving(true);
    const row = { user_id: session.user.id, updated_at: new Date().toISOString(), person_1_name: form.person_1_name.trim(), person_2_name: form.person_2_name.trim(),
      cushion: Number(form.cushion) || 0, split_give: Number(form.give) / 100, split_save: Number(form.save) / 100 };
    const { error } = await supabase.from('app_config').upsert(row, { onConflict: 'user_id' });
    if (error) showToast(`Couldn't save. ${error.message}`); else { showToast('Saved'); await loadConfig(); reloadAll(); }
    setSaving(false);
  };
  const saveCard = async (card) => {
    let id = card.card_id;
    if (!id) {   // new card: make an id from its name
      const base = card.label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 20) || 'card';
      id = base; for (let n = 2; cards.some(c => c.card_id === id); n++) id = `${base}_${n}`;
    }
    try {
      await api('credit-cards', { ...card, card_id: id });
      setEditing(null); await loadCards(); reloadAll(); showToast('Card saved');
    } catch (e) { showToast(`Couldn't save the card. ${e.message || 'Try again.'}`); }
  };
  const removeItem = async (item) => {
    if (!window.confirm(`Disconnect ${item.institution_name}? Its past transactions stay in Flip.`)) return;
    try {
      await api(`items/${item.item_id}`, null, 'DELETE');
      await loadItems(); showToast(`${item.institution_name} disconnected`);
    } catch { showToast(`Couldn't disconnect ${item.institution_name}. Try again.`); }
  };

  const set = k => e => setForm({ ...form, [k]: e.target.value });
  const rest = form ? 100 - Number(form.give) - Number(form.save) : 0;

  return (
    <>
      <Header title="Settings" theme={theme} s={s} />
      <div className="cols">
        <div>
          {form && <form onSubmit={saveConfig} style={s.card}>
            <h2 style={{ ...s.title, marginBottom: '0.75rem' }}>Each paycheck</h2>
            <div className="pair">
              <Field label="Give (%)" theme={theme}><input style={s.input} required type="number" inputMode="decimal" min="0" max="100" step="0.01" value={form.give} onChange={set('give')} /></Field>
              <Field label="Save (%)" theme={theme}><input style={s.input} required type="number" inputMode="decimal" min="0" max="100" step="0.01" value={form.save} onChange={set('save')} /></Field>
            </div>
            {rest < 0 ? <div role="alert" style={s.error}>Give and Save add up to more than 100%.</div> : <p style={{ ...s.hint, margin: '0 0 1rem' }}>The other {Math.round(rest * 100) / 100}% covers Live, then splits between {personNames.person1} and {personNames.person2}.</p>}
            <Field label="Cushion to leave after paying a card" theme={theme}><input style={s.input} type="number" inputMode="decimal" min="0" step="0.01" value={form.cushion} onChange={set('cushion')} /></Field>
            <div className="pair">
              <Field label="First person" theme={theme}><input style={s.input} required value={form.person_1_name} onChange={set('person_1_name')} /></Field>
              <Field label="Second person" theme={theme}><input style={s.input} required value={form.person_2_name} onChange={set('person_2_name')} /></Field>
            </div>
            <button type="submit" disabled={saving || rest < 0} style={s.primaryBtn}>{saving ? 'Saving…' : 'Save'}</button>
          </form>}

          <h2 style={s.label}>Cards</h2>
          <div className="divided" style={{ ...s.card, padding: '0 1rem' }}>
            {cards.map(c => editing === c.card_id
              ? <CardForm key={c.card_id} card={c} fromBank={!!snapshot?.cards?.[c.card_id]?.last_statement} theme={theme} s={s} personNames={personNames} onSave={saveCard} onCancel={() => setEditing(null)} />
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

        </div>

        <div>
          <h2 className="side-top" style={s.label}>Banks</h2>
          <div className="divided" style={{ ...s.card, padding: '0 1rem' }}>
            {items.map(i => (
              <div key={i.item_id} style={{ ...s.row, flexWrap: 'wrap' }}>
                <div style={{ ...s.grow, minWidth: 140 }}><div style={{ fontWeight: 600 }}>{i.institution_name}</div>
                  <div style={{ ...s.hint, ...(ISSUE[attention[i.item_id]] ? { color: theme.warning } : {}) }}>{ISSUE[attention[i.item_id]]?.[0] || `Checked ${relTime(i.last_synced)}`}</div></div>
                {ISSUE[attention[i.item_id]] && <PlaidLink s={s} authFetch={authFetch} itemId={i.item_id} label={ISSUE[attention[i.item_id]][1]} onSuccess={async () => { showToast(`${i.institution_name} is connected. Updating…`); await refreshAll(true); showToast('Up to date'); }} />}
                <button style={{ ...s.linkBtn, color: theme.danger }} aria-label={`Disconnect ${i.institution_name}`} onClick={() => removeItem(i)}>Disconnect</button>
              </div>
            ))}
            {fees && <div style={s.row}><span style={s.grow}>Estimated bank fees this month</span><span style={s.num}>{fmt(fees.estimate)}</span></div>}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, padding: '0.75rem 0' }}>
              <PlaidLink s={s} authFetch={authFetch} onSuccess={async () => { showToast('Connected. Now assign its accounts.'); await loadItems(); setMapping(true); setMapKey(k => k + 1); }} />
              {items.length > 0 && !mapping && <button style={s.secondaryBtn} onClick={() => setMapping(true)}>Assign accounts</button>}
            </div>
            {mapping && <AccountMappingUI key={mapKey + items.length} theme={theme} s={s} authFetch={authFetch} cards={cards} personNames={personNames} onCancel={() => setMapping(false)}
              onSaved={async () => { setMapping(false); showToast('Accounts saved. Updating…'); await refreshAll(true); showToast('Up to date'); }} />}
          </div>

          <h2 style={s.label}>What Flip has learned</h2>
          <Rules {...{ theme, s, api, reloadAll, bucketLabel, showToast }} />

          <h2 style={s.label}>This device</h2>
          <div className="divided" style={{ ...s.card, padding: '0 1rem' }}>
            <div style={s.row}><span style={s.grow}>Theme</span><Segmented label="Theme" theme={theme} value={themeMode} onChange={setThemeMode} options={[['light', 'Light'], ['dark', 'Dark']]} /></div>
            <div style={s.row}><span style={s.grow}>Stays unlocked for {unlockDays} days</span><button style={s.linkBtn} onClick={onLock}>Lock now</button></div>
          </div>
          <a href="/privacy" style={{ color: theme.textMuted, fontSize: type.sm }}>Privacy policy</a>
        </div>
      </div>
    </>
  );
}

// Merchant rules: made by sorting, so all you ever do here is remove a wrong one.
function Rules({ theme, s, api, reloadAll, bucketLabel, showToast }) {
  const [open, setOpen] = useState(false);
  const [rules, setRules] = useState(null);
  const [busy, setBusy] = useState(null);
  const load = async () => { try { setRules((await api('payoff/rules')).rules || []); } catch (e) { console.error(e); setOpen(false); showToast("Couldn't load the rules. Try again."); } };
  const remove = async (r) => {
    setBusy(r.id);
    try { await api(`payoff/rules/${r.id}`, null, 'DELETE'); await load(); reloadAll(); } catch (e) { console.error(e); showToast("Couldn't remove it. Try again."); }
    setBusy(null);
  };
  return (
    <div className="divided" style={{ ...s.card, padding: '0 1rem' }}>
      <Disclosure theme={theme} s={s} open={open} onToggle={() => { setOpen(!open); if (!open) load(); }}><span style={s.grow}>Merchants it sorts for you</span></Disclosure>
      {open && rules?.length === 0 && <p style={s.hint}>None yet. Sorting a charge teaches it.</p>}
      {open && rules?.map(r => (
        <div key={r.id} style={s.row}>
          <div style={s.grow}><div style={s.clip}>{r.pattern}</div><div style={s.hint}>{bucketLabel(r.bucket)}{r.trusted ? '' : ', still asks you'}</div></div>
          <button disabled={busy === r.id} aria-label={`Remove rule for ${r.pattern}`} onClick={() => remove(r)} style={{ ...s.linkBtn, color: theme.danger }}>Remove</button>
        </div>
      ))}
    </div>
  );
}
