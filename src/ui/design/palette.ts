/**
 * Design-system colours as literal values, for canvas and SVG drawing where CSS variables don't
 * resolve (2D canvas, OSMD fills). Mirrors docs/design-system/tokens/colors.css; keep in sync.
 */
export const OK = {
  ink: '#111111',
  white: '#ffffff',
  softCloud: '#f5f5f5',
  charcoal: '#39393b',
  ash: '#4b4b4d',
  mute: '#707072',
  stone: '#9e9ea0',
  hairline: '#cacacb',
  hairlineSoft: '#e5e5e5',
  red: '#d30005',
  green: '#007d48',
  greenBright: '#1eaa52',
  blue: '#1151ff',
  purpleSoft: '#beaffd',
} as const;

/** Surfaces and marks for the piano-roll style canvases, in light and dark (neon purple) themes. */
export function canvasColors(dark: boolean) {
  return {
    bg: dark ? '#090612' : OK.white,
    lane: dark ? '#140e24' : OK.softCloud,
    line: dark ? '#2a1f45' : OK.hairlineSoft,
    text: dark ? '#8d80ab' : OK.mute,
    head: dark ? '#a855f7' : OK.ink,
    /** Light: right = blue, left = soft purple. Dark: right = warm amber, left = lavender purple. */
    R: dark ? '#ffb366' : OK.blue,
    L: dark ? '#a78bfa' : OK.purpleSoft,
  };
}
