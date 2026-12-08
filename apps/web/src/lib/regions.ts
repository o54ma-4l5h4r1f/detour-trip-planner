let names: Intl.DisplayNames | null | undefined;

/** English country name for an ISO alpha-2 code. */
export function regionName(code: string): string {
  if (code === '??' || !code) return 'Unknown country';
  if (names === undefined) {
    try {
      names = new Intl.DisplayNames(['en'], { type: 'region' });
    } catch {
      names = null;
    }
  }
  try {
    return names?.of(code) ?? code;
  } catch {
    return code;
  }
}
