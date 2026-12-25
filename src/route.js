import { useState, useEffect, useCallback } from 'react';

// The URL is the source of truth for which screen is open, so refresh, the phone's
// back swipe and a shared link all land in the right place.
//   /                                  Cards: what to pay next
//   /card/:id?start=&end=              the same screen with a card picked (dates for a past statement)
//   /spending?month=                   the month
//   /spending/transactions?account=&q= every transaction, or one merchant
//   /plan   /settings
const read = () => {
  const [, first = '', second = ''] = window.location.pathname.split('/');
  const query = Object.fromEntries(new URLSearchParams(window.location.search));
  if (first === 'card' && second) return { view: 'cards', cardId: decodeURIComponent(second), query };
  if (first === 'spending') return { view: second === 'transactions' ? 'transactions' : 'spending', query };
  return { view: ['plan', 'settings'].includes(first) ? first : 'cards', query };
};

export function useRoute() {
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const onPop = () => setRoute(read());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  // go('/card/gold') opens a screen; { replace: true } changes a filter without adding a back step.
  const go = useCallback((path, query = {}, { replace = false } = {}) => {
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== '')).toString();
    window.history[replace ? 'replaceState' : 'pushState'](null, '', q ? `${path}?${q}` : path);
    setRoute(read());
    if (!replace) window.scrollTo(0, 0);
  }, []);
  return [route, go];
}
