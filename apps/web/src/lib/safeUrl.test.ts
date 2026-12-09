import { describe, expect, it } from 'vitest';
import { iconSvg } from './icons';
import { safeHttpUrl } from './safeUrl';

describe('safeHttpUrl', () => {
  it('keeps http(s) only', () => {
    expect(safeHttpUrl('https://example.org/a?b=1')).toBe('https://example.org/a?b=1');
    expect(safeHttpUrl('http://example.org')).toBe('http://example.org/');
  });
  it('drops everything else', () => {
    for (const u of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'data:text/html,<script>1</script>', 'blob:https://x/1', 'file:///etc/passwd', 'ftp://x', '//evil.example', 'x', '', 'https://' + 'a'.repeat(2100), null, undefined, 5, {}]) {
      expect(safeHttpUrl(u)).toBeUndefined();
    }
  });
});

describe('iconSvg', () => {
  it('only ever interpolates its own path table, whatever the category is at runtime', () => {
    for (const c of ['"><script>window.__xss=1</script>', '__proto__', 'constructor', 'toString', '', undefined, 5]) {
      const svg = iconSvg(c as never, 12);
      expect(svg).not.toContain('<script');
      expect(svg).not.toContain('undefined');
      expect(svg).not.toContain('function');
      expect(svg).toBe(iconSvg('other', 12));
    }
    expect(iconSvg('food', 12)).not.toBe(iconSvg('other', 12));
    expect(iconSvg('food', '"><b>' as never)).toContain('width="14"');
  });
});
