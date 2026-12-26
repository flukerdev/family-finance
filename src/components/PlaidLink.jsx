import { useEffect, useState, useCallback } from 'react';
import { usePlaidLink } from 'react-plaid-link';
import { API_URL } from '../api';

// Opens Plaid's own window as soon as it is ready.
function PlaidWindow({ token, onSuccess, onExit }) {
  const { open, ready } = usePlaidLink({ token, onSuccess, onExit });
  useEffect(() => { if (ready) open(); }, [ready, open]);
  return null;
}

// "Connect a bank", or with an itemId, fix one that is already connected (sign in again, allow
// statements). The link token is fetched on tap, not every time Settings opens.
export default function PlaidLink({ s, onSuccess, authFetch, itemId, label = 'Connect a bank' }) {
  const [token, setToken] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const call = async (path, body) => {
    const r = await authFetch(`${API_URL}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `${path} failed (${r.status})`);
    return j;
  };
  const fail = (e) => { console.error(e); setToken(null); setBusy(false); setError("Couldn't connect the bank. Try again in a minute."); };
  const start = async () => {
    setBusy(true); setError('');
    try { setToken((await call('create_link_token', itemId ? { item_id: itemId } : {})).link_token); } catch (e) { fail(e); }
  };
  const linked = useCallback(async (publicToken, metadata) => {
    try {
      if (!itemId) await call('exchange_public_token', { public_token: publicToken, institution: metadata.institution });
      setToken(null); setBusy(false); onSuccess?.(metadata);
    } catch (e) { fail(e); }
  }, [authFetch, onSuccess, itemId]);
  const exited = useCallback(() => { setToken(null); setBusy(false); }, []);

  return (
    <>
      <button onClick={start} disabled={busy} style={{ ...s.secondaryBtn, ...(itemId ? { fontSize: s.hint.fontSize } : {}) }}>{busy ? 'Connecting…' : label}</button>
      {token && <PlaidWindow token={token} onSuccess={linked} onExit={exited} />}
      {error && <div role="alert" style={{ ...s.error, order: 9, width: '100%', margin: 0 }}>{error}</div>}
    </>
  );
}
