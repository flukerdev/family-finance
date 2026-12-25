import { useState, useEffect, useCallback } from 'react';

// The URL is the source of truth for which screen is open, so refresh, the phone's
// back swipe and a shared link all land in the right place.
//   /                          the simple card list
//   /pay/:card                 pay one card, step by step
//   /home  /flow  /settings
//   /close?card=&start=&end=   payoff       /close?tab=pnl&month=
//   /activity?account=
export const VIEWS = ['home', 'close', 'flow', 'activity', 'settings'];

const read = () => {
  const [, first = '', second = ''] = window.location.pathname.split('/');
  const query = Object.fromEntries(new URLSearchParams(window.location.search));
  if (first === 'pay' && second) return { view: 'pay', cardId: decodeURIComponent(second), query };
  return { view: VIEWS.includes(first) ? first : 'simple', cardId: null, query };
};

export function useRoute() {
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const onPop = () => setRoute(read());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  // go('/close', { card: 'gold' }) opens a screen; { replace: true } changes a filter without adding a back step.
  const go = useCallback((path, query = {}, { replace = false } = {}) => {
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== '')).toString();
    window.history[replace ? 'replaceState' : 'pushState'](null, '', q ? `${path}?${q}` : path);
    setRoute(read());
    if (!replace) window.scrollTo(0, 0);
  }, []);
  return [route, go];
}
