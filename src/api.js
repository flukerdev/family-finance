// Single source of truth for the API base URL.
// Production: the Express app runs as a Vercel function on this same origin, so ''.
// Local dev: `npm run server` on :3001. VITE_API_URL overrides both.
export const API_URL = import.meta.env.VITE_API_URL ?? (import.meta.env.DEV ? 'http://localhost:3001' : '');

// JSON in, JSON out, and an error whenever the server says no.
export const makeApi = (authFetch) => async (path, body, method = body ? 'POST' : 'GET') => {
  const r = await authFetch(`${API_URL}/api/${path}`, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `${path} failed (${r.status})`);
  return j;
};
