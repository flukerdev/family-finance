import { useEffect, useRef } from 'react';

// Everything the screens share: formatting, the type scale, styles and small components.

// ─── Formatting ──────────────────────────────────────────────────────────────
export const fmt = n => (Number(n) || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const dateAs = opts => s => s ? new Date(`${s}T00:00:00`).toLocaleDateString('en-US', opts) : '';
export const fmtDate = dateAs({ month: 'short', day: 'numeric' });
export const fmtDay = dateAs({ weekday: 'short', month: 'short', day: 'numeric' });
export const fmtDateYear = dateAs({ month: 'short', day: 'numeric', year: 'numeric' });
export const relTime = iso => {
  if (!iso) return 'never';
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 2) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hr ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
};
export function ordinal(n) { if (!n) return ''; const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
export const sentenceCase = s => { const t = (s || 'Other').toLowerCase().replace(/_/g, ' '); return t[0].toUpperCase() + t.slice(1); };
// One wording for due dates everywhere.
export const dueText = (days, date) => {
  if (days == null) return '';
  if (days < 0) return `${-days} day${days === -1 ? '' : 's'} late`;
  if (days === 0) return 'Due today';
  if (days === 1) return 'Due tomorrow';
  return `Due ${fmtDay(date)}`;
};
export const dueColor = (theme, days) => days == null ? theme.textMuted : days < 0 ? theme.danger : days <= 3 ? theme.warning : theme.textMuted;
// Unpaid first, then soonest due.
export const sortCards = (cards, summaries) => [...cards].sort((a, b) => {
  const x = summaries[a.card_id], y = summaries[b.card_id];
  return (!!x?.completed - !!y?.completed) || (x?.readiness?.days_until_due ?? 99) - (y?.readiness?.days_until_due ?? 99);
});

// ─── Type scale and styles ───────────────────────────────────────────────────
export const type = { xs: '0.75rem', sm: '0.875rem', md: '1rem', lg: '1.25rem', xl: '1.5rem', xxl: '2rem', hero: '2.75rem' };
const radius = { control: 12, card: 18, pill: 999 };
const button = { borderRadius: radius.control, padding: '0.65rem 1rem', fontSize: type.md, fontWeight: 600, cursor: 'pointer', minHeight: 44 };

export const makeStyles = (theme) => ({
  card: { background: theme.cardBg, borderRadius: radius.card, padding: '1rem', margin: '0 0 1rem', color: theme.text },
  label: { fontSize: type.sm, fontWeight: 600, color: theme.textMuted, margin: '1.5rem 0 0.5rem' },
  title: { fontSize: type.md, fontWeight: 600, margin: '0 0 0.5rem' },
  hint: { fontSize: type.sm, color: theme.textMuted },
  row: { display: 'flex', alignItems: 'center', gap: 12, padding: '0.6rem 0', minHeight: 44 },
  rowBtn: { width: '100%', background: 'none', border: 'none', color: theme.text, cursor: 'pointer', textAlign: 'left', font: 'inherit' },
  grow: { flex: 1, minWidth: 0 },
  clip: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  num: { fontVariantNumeric: 'tabular-nums', textAlign: 'right', whiteSpace: 'nowrap' },
  input: { display: 'block', width: '100%', minWidth: 0, background: theme.cardBgElevated, color: theme.text, border: `1px solid ${theme.border}`, borderRadius: radius.control, padding: '0.55rem 0.7rem', fontSize: type.md, minHeight: 44 },
  primaryBtn: { ...button, background: theme.accent, color: theme.onAccent, border: '1px solid transparent' },
  secondaryBtn: { ...button, background: 'transparent', color: theme.text, border: `1px solid ${theme.border}` },
  linkBtn: { background: 'none', border: 'none', color: theme.accent, cursor: 'pointer', fontSize: type.sm, fontWeight: 600, padding: '0 0.25rem', margin: '0 -0.25rem', minHeight: 44 },
  iconBtn: { background: 'transparent', border: `1px solid ${theme.border}`, color: theme.text, width: 44, height: 44, borderRadius: radius.control, cursor: 'pointer', display: 'grid', placeItems: 'center', flex: '0 0 auto' },
  chip: { ...button, scrollMarginInline: 16, flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 8, background: 'transparent', color: theme.textMuted, border: `1px solid ${theme.border}`, borderRadius: radius.pill, fontSize: type.sm, whiteSpace: 'nowrap' },
  error: { background: theme.dangerBg, color: theme.dangerLight, borderRadius: radius.control, padding: '0.7rem 0.9rem', margin: '0.5rem 0 1rem', fontSize: type.sm },
  nav: { position: 'fixed', bottom: 0, left: 0, right: 0, padding: '0.4rem 0 calc(0.6rem + env(safe-area-inset-bottom))', background: theme.cardBg, zIndex: 50 },
  navBtn: { background: 'none', border: 'none', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 3, fontSize: type.xs, fontWeight: 600, cursor: 'pointer', minWidth: 68, minHeight: 48, borderRadius: radius.control },
  toast: { position: 'fixed', bottom: 'calc(5rem + env(safe-area-inset-bottom))', left: '50%', transform: 'translateX(-50%)', background: theme.text, color: theme.bg, padding: '0.6rem 1rem', borderRadius: radius.control, fontSize: type.sm, zIndex: 100, maxWidth: 'calc(100vw - 2rem)' },
});

// ─── Components ──────────────────────────────────────────────────────────────
export const Page = ({ theme, wide, nav, children }) => (
  <div style={{ minHeight: '100vh', background: theme.bg, color: theme.text }}>
    <div className={wide ? 'page wide' : 'page'} style={{ paddingBottom: nav ? '6.5rem' : '2rem' }}>{children}</div>
  </div>
);

// Top of every screen: the mark on Cards, a title on the others, a back arrow inside a card.
// Pass `go` to show the settings icon.
export const Header = ({ brand, title, theme, s, go, onBack }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 44, marginBottom: '1rem' }}>
    {onBack && <button onClick={onBack} aria-label="Back" style={{ ...s.iconBtn, border: 'none', marginLeft: -12 }}><Icon name="left" size={24} /></button>}
    {brand && <Mark a={theme.text} b={theme.accent} />}
    <h1 style={{ flex: 1, fontSize: type.xl, fontWeight: 700, margin: 0 }}>{brand ? 'Flip' : title}</h1>
    {go && <button onClick={() => go('/settings')} aria-label="Settings" title="Settings" style={{ ...s.iconBtn, border: 'none', marginRight: -10, color: theme.textMuted }}><Icon name="gear" size={24} /></button>}
  </div>
);

export const Field = ({ label, theme, children }) => (
  <label style={{ display: 'block', fontSize: type.sm, color: theme.textMuted, marginBottom: '0.75rem' }}><span style={{ display: 'block', marginBottom: 4 }}>{label}</span>{children}</label>
);

export const Dot = ({ color, card }) => <span aria-hidden="true" style={{ width: card ? 14 : 10, height: 10, borderRadius: card ? 2 : 5, background: color, flex: '0 0 auto' }} />;

const PATHS = {
  left: 'M15 6l-6 6 6 6', right: 'M9 6l6 6-6 6', down: 'M6 9l6 6 6-6', check: 'M20 6L9 17l-5-5',
  gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM9 19.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  refresh: 'M20 11A8 8 0 1 0 18 17M20 5v6h-6',
};
export const Icon = ({ name, size = 20, color = 'currentColor', className }) => (
  <svg className={className} aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flex: '0 0 auto' }}><path d={PATHS[name]} /></svg>
);

// The mark: a coin split down the middle and flipped.
export const Mark = ({ size = 28, a, b }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 28 28"><path d="M13 2a10 10 0 0 0 0 20z" fill={a} /><path d="M15 6a10 10 0 0 1 0 20z" fill={b} /></svg>
);

// An error with a way out.
export const Problem = ({ s, children, onRetry }) => (
  <div role="alert" style={{ ...s.error, display: 'flex', alignItems: 'center', gap: 12 }}><span style={s.grow}>{children}</span>{onRetry && <button style={s.linkBtn} onClick={onRetry}>Try again</button>}</div>
);

// Label on the left, number on the right.
export const Line = ({ s, label, value, bold, style }) => (
  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '0.25rem 0', fontWeight: bold ? 600 : 400, ...style }}><span>{label}</span><span style={s.num}>{value}</span></div>
);

// A row that opens and closes the content under it.
export const Disclosure = ({ open, onToggle, theme, s, children }) => (
  <button onClick={onToggle} aria-expanded={open} style={{ ...s.row, ...s.rowBtn }}>
    {children}
    <Icon name={open ? 'down' : 'right'} size={18} color={theme.textMuted} />
  </button>
);

export const Segmented = ({ options, value, onChange, theme, label, fill }) => (
  <div role="group" aria-label={label} style={{ display: 'flex', border: `1px solid ${theme.border}`, borderRadius: radius.control, padding: 2 }}>
    {options.map(([k, text]) => (
      <button key={k} onClick={() => onChange(k)} aria-pressed={value === k}
        style={{ flex: fill ? 1 : undefined, background: value === k ? theme.cardBgElevated : 'transparent', color: value === k ? theme.text : theme.textMuted, border: 'none', borderRadius: radius.control - 2, padding: '0 0.9rem', minHeight: 40, fontSize: type.sm, fontWeight: 600, cursor: 'pointer' }}>{text}</button>
    ))}
  </div>
);

export const Skeleton = ({ theme, heights }) => heights.map((h, i) => (
  <div key={i} aria-hidden="true" className="shimmer" style={{ height: h, background: theme.cardBg, borderRadius: radius.card, margin: '0 0 1rem' }} />
));

export function Bar({ label, right, value, max, color, theme }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return (
    <div style={{ margin: '0.6rem 0' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: type.sm }}>
        <span>{label}</span><span style={{ fontVariantNumeric: 'tabular-nums' }}>{right || fmt(value)}</span>
      </div>
      <div style={{ height: 6, borderRadius: 3, background: theme.cardBgElevated, marginTop: 4 }}>
        <div style={{ width: `${pct}%`, height: '100%', borderRadius: 3, background: color }} />
      </div>
    </div>
  );
}

// The one dialog: closes on Escape or a tap outside, and gives focus back afterwards.
export function Sheet({ label, theme, onClose, children }) {
  const ref = useRef(null);
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const before = document.activeElement;
    ref.current?.focus();
    const onKey = e => {
      if (e.key === 'Escape') return close.current();
      if (e.key !== 'Tab') return;
      const items = ref.current.querySelectorAll('button:not(:disabled), input, select');
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); before?.focus?.(); };
  }, []);
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'grid', placeItems: 'center', padding: '1rem', zIndex: 2000 }}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} onClick={e => e.stopPropagation()}
        style={{ width: '100%', maxWidth: 440, maxHeight: '85vh', overflowY: 'auto', background: theme.cardBg, color: theme.text, border: `1px solid ${theme.border}`, borderRadius: 16, padding: '1rem', outline: 'none' }}>
        {children}
      </div>
    </div>
  );
}

// ─── Global styles ───────────────────────────────────────────────────────────
const styleSheet = document.createElement('style');
styleSheet.textContent = `
  * { box-sizing: border-box; }
  body { margin: 0; font-family: Figtree, system-ui, sans-serif; }
  input, select, textarea, button { font-family: inherit; touch-action: manipulation; }
  button:disabled { opacity: .5; cursor: default !important; }
  @media (hover: hover) { button:hover:not(:disabled) { filter: brightness(1.1); } }
  :is(button, a, input, select, textarea):focus-visible { outline: 2px solid #4C8DF5; outline-offset: 2px; }
  .page { max-width: 560px; margin: 0 auto; padding: calc(1rem + env(safe-area-inset-top)) 1rem 0; }
  .divided > * + * { border-top: 1px solid var(--line) !important; }
  .pair { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 0 12px; }
  @media (min-width: 1000px) {
    .page.wide { max-width: 1040px; }
    .side-top { margin-top: 0 !important; }
    .page.wide .cols { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 0 24px; align-items: start; }
  }
  .spin { animation: spin 1s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .shimmer { animation: pulse 1.4s ease-in-out infinite; }
  @keyframes pulse { 50% { opacity: .55; } }
  @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
`;
document.head.appendChild(styleSheet);
