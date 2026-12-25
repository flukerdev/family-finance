// Flip's colors. Quiet gray ground, one powder-blue accent. Color only ever means a
// bucket, a card, or a state (paid, tight, short).
export const themes = {
  dark: {
    bg: '#0E1116', cardBg: '#191D24', cardBgElevated: '#242A33', border: '#323945',
    text: '#EEF1F5', textMuted: '#A6B0BD',
    accent: '#A9CCEC', onAccent: '#0E1116',
    success: '#6CC29A', danger: '#EE8D8A', warning: '#DDB067', dangerBg: 'rgba(238, 141, 138, 0.14)',
    give: '#B4A7E5', save: '#6CC29A', live: '#8FB8DE', mat: '#3FB8AF', mara: '#E8A0B4', venmo: '#3D95CE',
    cardGold: '#E0B55A', cardBlue: '#4C8DF5', cardPink: '#F06DA8',
  },
  light: {
    bg: '#F3F5F8', cardBg: '#FFFFFF', cardBgElevated: '#EDF1F6', border: '#D5DDE7',
    text: '#12171E', textMuted: '#566170',
    accent: '#23609F', onAccent: '#FFFFFF',
    success: '#1D7A50', danger: '#B73732', warning: '#8A5B00', dangerBg: 'rgba(183, 55, 50, 0.09)',
    give: '#7C6BC9', save: '#2E9E6B', live: '#3F84CC', mat: '#15938A', mara: '#C4607F', venmo: '#3D95CE',
    cardGold: '#B8860B', cardBlue: '#2A6BD6', cardPink: '#D1458A',
  }
};
// The one filled panel (the next card to pay) is powder blue with dark text in both modes.
export const brand = { blue: '#A9CCEC', ink: '#0E1116' };

// Color for a card by its id or label: gold, blue, pink, then a fallback.
export function cardColor(theme, card) {
  const key = `${card?.card_id || ''} ${card?.label || ''}`.toLowerCase();
  if (/gold|delta/.test(key)) return theme.cardGold;
  if (/blue/.test(key)) return theme.cardBlue;
  if (/discover|pink|mara/.test(key)) return theme.cardPink;
  return theme.accent;
}
