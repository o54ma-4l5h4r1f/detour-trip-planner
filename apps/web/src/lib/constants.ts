/** Per-day route / pin colours from the design prototype (cycled when a trip has more than 10 days). */
export const DAYC = ['#d9481f', '#2f6fd0', '#23946a', '#8b54d6', '#c98a12', '#168f96', '#cf3f78', '#5f7f26', '#7a5a3c', '#44506b'] as const;
export const dayColour = (d: number): string => DAYC[((d % DAYC.length) + DAYC.length) % DAYC.length]!;

export const MIN_DAYS = 1;
export const MAX_DAYS = 10;
/** Steps that show the trip on the map (Discover shares the border treatment). */
export const PLANNING_STEPS = ['setup', 'plan'] as const;

const luminance = (hex: string): number => {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const DAY_INK_DARK = '#0b0e14';
/** Text colour for a number on a day colour: white or near-black, whichever contrasts more (the palette itself is unchanged). */
export const inkOn = (bg: string): string => {
  const l = luminance(bg);
  const white = 1.05 / (l + 0.05);
  const dark = (l + 0.05) / (luminance(DAY_INK_DARK) + 0.05);
  return white >= dark ? '#ffffff' : DAY_INK_DARK;
};
export const dayInk = (d: number): string => inkOn(dayColour(d));

/** Same hues, lighter, for route lines on the dark map (the two darkest day colours vanish into the dark tiles otherwise). */
const DAYC_ON_DARK: Record<string, string> = { '#7a5a3c': '#b98c5e', '#44506b': '#8c9bc2' };
export const dayRouteColour = (d: number, dark: boolean): string => {
  const c = dayColour(d);
  return (dark && DAYC_ON_DARK[c]) || c;
};
