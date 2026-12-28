import { useState, useEffect } from 'react';
import { API_URL } from '../api';
import { type, Field, Skeleton } from '../ui';

// Which bank account is which: checking and savings go to a bucket, cards get a payer.
// Mappings are keyed by Plaid account id: { mode, bucket, cardId, cardLabel, paidFromBucket }.

const LEGACY_CARDS = { blue: 'live', gold: 'person1', discover: 'person2' };
const bucketMapping = (bucket) => ({ mode: 'direct', bucket });
const cardMapping = (cardId, cardLabel, paidFromBucket) => ({ mode: 'credit_card', cardId, cardLabel, paidFromBucket });

// Reads both the current format (mapping_mode) and the original one (mapped_to).
const fromServer = (acc) => {
  if (acc.mapping_mode === 'credit_card') return cardMapping(acc.card_id, acc.card_label || acc.name || '', acc.paid_from_bucket || 'live');
  if (acc.mapping_mode) return { mode: acc.mapping_mode, bucket: acc.bucket || null };
  if (!acc.mapped_to) return null;
  const cardId = acc.mapped_to.replace('_total', '');
  if (LEGACY_CARDS[cardId]) return cardMapping(cardId, acc.name || cardId, LEGACY_CARDS[cardId]);
  return bucketMapping({ mat: 'person1', mara: 'person2' }[acc.mapped_to] || acc.mapped_to);
};

export default function AccountMappingUI({ theme, s, authFetch, cards, personNames, onSaved, onCancel }) {
  const [accounts, setAccounts] = useState(null);
  const [mappings, setMappings] = useState({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    setError('');
    try {
      const r = await authFetch(`${API_URL}/api/accounts/with-mappings`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      setMappings(Object.fromEntries((j.accounts || []).map(a => [a.account_id, fromServer(a)]).filter(([, m]) => m)));
      setAccounts(j.accounts || []);
    } catch (e) { console.error(e); setError("Couldn't load your accounts."); }
  };
  useEffect(() => { load(); }, []);

  const set = (id, mapping) => setMappings(prev => { const next = { ...prev }; if (mapping) next[id] = mapping; else delete next[id]; return next; });
  const newCard = (a) => cardMapping(a.name?.toLowerCase().replace(/[^a-z0-9]/g, '_').substring(0, 20) || `card_${a.account_id.substring(0, 8)}`, a.name || 'Card', 'live');
  // Name and payer of a card Flip already has are edited under Cards, so always use those.
  const current = (m) => { const c = cards.find(x => x.card_id === m.cardId); return c ? { ...m, cardLabel: c.label, paidFromBucket: c.paid_from_bucket || m.paidFromBucket } : m; };

  const save = async () => {
    setSaving(true); setError('');
    try {
      // app_account_type is the original column; the server still writes it alongside the new fields.
      const rows = Object.entries(mappings).map(([id, raw]) => {
        const m = raw.mode === 'credit_card' ? current(raw) : raw;
        const base = { plaid_account_id: id, plaid_account_name: accounts.find(a => a.account_id === id)?.name || 'Unknown', mapping_mode: m.mode };
        if (m.mode === 'direct') return { ...base, bucket: m.bucket, app_account_type: { person1: 'mat', person2: 'mara' }[m.bucket] || m.bucket };
        if (m.mode === 'primary') return { ...base, app_account_type: 'live' };
        return { ...base, card_id: m.cardId, card_label: m.cardLabel, paid_from_bucket: m.paidFromBucket, ...(m.dueDay ? { due_day: Number(m.dueDay) } : {}), app_account_type: LEGACY_CARDS[m.cardId] ? `${m.cardId}_total` : m.cardId, is_credit_card: true };
      });
      const r = await authFetch(`${API_URL}/api/mappings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mappings: rows }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.success) throw new Error(j.error);
      onSaved();
    } catch (e) { console.error(e); setError(/^Add a due day/.test(e.message) ? e.message : "Couldn't save. Try again."); setSaving(false); }
  };

  if (error && !accounts) return <div style={{ padding: '0.75rem 0' }}><div role="alert" style={s.error}>{error}</div><button style={s.secondaryBtn} onClick={load}>Try again</button></div>;
  if (!accounts) return <div style={{ padding: '0.5rem 0' }}><Skeleton theme={theme} heights={[60, 60, 60, 60]} /></div>;
  if (!accounts.length) return <p style={s.hint}>Your bank returned no accounts. Connect it again.</p>;

  const byBank = accounts.reduce((g, a) => { (g[a.institution || 'Other'] = g[a.institution || 'Other'] || []).push(a); return g; }, {});
  const payers = [['live', 'Live'], ['person1', personNames.person1], ['person2', personNames.person2]];

  return (
    <div style={{ padding: '0.25rem 0 1rem' }}>
      {Object.entries(byBank).map(([bank, list]) => (
        <section key={bank}>
          <h3 style={{ ...s.label, marginBottom: 0 }}>{bank}</h3>
          {list.map(a => {
            const m = mappings[a.account_id], credit = a.type === 'credit';
            const isNewCard = credit && m && !cards.some(c => c.card_id === m.cardId);
            const update = (k, v) => set(a.account_id, { ...m, [k]: v });
            return (
              <div key={a.account_id}>
                <div style={s.row}>
                  <div style={s.grow}><div style={s.clip}>{a.name}</div>{a.mask && <div style={s.hint}>Ends in {a.mask}</div>}</div>
                  <select aria-label={`${a.name} is`} style={{ ...s.input, width: 150, flex: '0 0 auto' }}
                    value={!m ? '' : credit ? 'card' : m.mode === 'primary' ? 'primary' : m.bucket}
                    onChange={e => set(a.account_id, !e.target.value ? null : credit ? newCard(a) : e.target.value === 'primary' ? { mode: 'primary' } : bucketMapping(e.target.value))}>
                    <option value="">Not used</option>
                    {credit ? <option value="card">{m ? current(m).cardLabel || 'Card' : 'Use this card'}</option> : <>
                      {[['give', 'Give'], ['save', 'Save'], ...payers].map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                      {m?.mode === 'primary' && <option value="primary">Main account</option>}
                    </>}
                  </select>
                </div>
                {isNewCard && (
                  <div className="pair">
                    <Field label="Card name" theme={theme}><input style={s.input} value={m.cardLabel} onChange={e => update('cardLabel', e.target.value)} /></Field>
                    <Field label="Paid from" theme={theme}><select style={s.input} value={m.paidFromBucket} onChange={e => update('paidFromBucket', e.target.value)}>{payers.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></Field>
                    <Field label="Due day" theme={theme}><input style={s.input} type="number" inputMode="numeric" min="1" max="31" value={m.dueDay || ''} onChange={e => update('dueDay', e.target.value)} /></Field>
                  </div>
                )}
              </div>
            );
          })}
        </section>
      ))}
      {error && <div role="alert" style={s.error}>{error}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: '0.75rem' }}>
        <button onClick={save} disabled={saving || !Object.keys(mappings).length} style={{ ...s.secondaryBtn, fontSize: type.md }}>{saving ? 'Saving…' : 'Save accounts'}</button>
        <button onClick={onCancel} disabled={saving} style={s.linkBtn}>Cancel</button>
      </div>
    </div>
  );
}
