import { afterEach, describe, expect, it } from 'vitest';
import { applyFocusIntent, clearFocusIntent, currentFocusIntent, resolveIntentTarget, setFocusIntent, type FocusIntent } from './focusIntent';

/** A tiny DOM: regions hold cards (data-pid) that hold controls (data-ctl). `focus()` records itself as active. */
interface FakeEl {
  dataset: Record<string, string | undefined>;
  disabled?: boolean;
  parentElement: FakeEl | null;
  children: FakeEl[];
  focus(): void;
  querySelector(sel: string): FakeEl | null;
  querySelectorAll(sel: string): FakeEl[];
}
const attr = (sel: string, name: string): string | null => sel.match(new RegExp(`\\[${name}="?([^\\]"]*)"?\\]`))?.[1] ?? null;
function el(doc: FakeDoc, dataset: Record<string, string>, disabled = false): FakeEl {
  const e: FakeEl = {
    dataset,
    disabled,
    parentElement: null,
    children: [],
    focus: () => {
      doc.activeElement = e;
      doc.focuses++;
    },
    querySelectorAll: (sel) => all(e).filter((c) => match(c, sel)),
    querySelector: (sel) => all(e).find((c) => match(c, sel)) ?? null,
  };
  return e;
}
const all = (e: FakeEl): FakeEl[] => e.children.flatMap((c) => [c, ...all(c)]);
const match = (e: FakeEl, sel: string): boolean => {
  const pid = attr(sel, 'data-pid');
  const ctl = attr(sel, 'data-ctl');
  if (sel.includes('data-focus-heading')) return 'focusHeading' in e.dataset;
  return pid !== null ? e.dataset.pid === pid : ctl !== null ? e.dataset.ctl === ctl : false;
};
class FakeDoc {
  activeElement: unknown = null;
  focuses = 0;
  regions = new Map<string, FakeEl>();
  querySelector(sel: string): FakeEl | null {
    const [region, ...rest] = sel.split(' ');
    const r = this.regions.get(region!) ?? null;
    return !r || rest.length === 0 ? r : r.querySelector(rest.join(' '));
  }
}
/** A board region with a column of cards; each card has up/down/move controls. */
function board(doc: FakeDoc, ids: string[], disabled: Record<string, string[]> = {}): FakeEl {
  const region = el(doc, {});
  const heading = el(doc, { focusHeading: '' });
  const col = el(doc, {});
  heading.parentElement = region;
  col.parentElement = region;
  region.children = [heading, col];
  for (const id of ids) {
    const card = el(doc, { pid: id });
    card.parentElement = col;
    card.children = ['up', 'down', 'move'].map((c) => {
      const b = el(doc, { ctl: c }, disabled[id]?.includes(c));
      b.parentElement = card;
      return b;
    });
    col.children.push(card);
  }
  doc.regions.set('#board', region);
  return region;
}
const target = (d: FakeDoc, i: FocusIntent): FakeEl | null => resolveIntentTarget(i, d) as unknown as FakeEl | null;
const intent = (over: Partial<FocusIntent> = {}): FocusIntent => ({ region: '#board', pid: 'b', ctls: ['down', 'up', 'move'], near: ['a', 'c'], rescue: '[data-focus-heading]', ...over });
const on = (doc: FakeDoc): string => `${(doc.activeElement as FakeEl).parentElement?.dataset.pid}:${(doc.activeElement as FakeEl).dataset.ctl}`;

afterEach(clearFocusIntent);

describe('resolveIntentTarget', () => {
  it('prefers the first enabled control kind of the place', () => {
    const d = new FakeDoc();
    board(d, ['a', 'b', 'c'], { b: ['down'] });
    expect(target(d, intent())?.dataset.ctl).toBe('up');
  });
  it('falls back to the nearest neighbour when the place is not shown, then the region heading', () => {
    const d = new FakeDoc();
    board(d, ['a', 'c']);
    const t = target(d, intent())!;
    expect(t.parentElement?.dataset.pid).toBe('a');
    board(d, []);
    expect('focusHeading' in target(d, intent())!.dataset).toBe(true);
  });
  it('is null when the region does not exist', () => {
    expect(resolveIntentTarget(intent(), new FakeDoc())).toBeNull();
  });
});

describe('applyFocusIntent', () => {
  it('without an intent it never touches focus', () => {
    const d = new FakeDoc();
    board(d, ['a', 'b']);
    expect(applyFocusIntent(d)).toBe(false);
    expect(d.focuses).toBe(0);
  });
  it('follows the place across re-mounts, disabled controls and unrelated updates, until cleared', () => {
    const d = new FakeDoc();
    board(d, ['a', 'b', 'c']);
    // recorded in the event handler (node has no document: the neighbour list is empty here)
    setFocusIntent('#board', 'b', ['up', 'down', 'move']);
    expect(currentFocusIntent()?.pid).toBe('b');
    expect(applyFocusIntent(d)).toBe(true);
    expect(on(d)).toBe('b:up');
    // an unrelated update re-renders: already there, nothing is re-focused
    const n = d.focuses;
    applyFocusIntent(d);
    expect(d.focuses).toBe(n);
    // the card is re-mounted (new nodes) and focus fell to <body>
    d.activeElement = null;
    board(d, ['b', 'a', 'c']);
    applyFocusIntent(d);
    expect(on(d)).toBe('b:up');
    // "up" is now disabled (top of the list), though it still holds focus: it moves to "down"
    board(d, ['b', 'a', 'c'], { b: ['up'] });
    d.activeElement = d.querySelector('#board [data-pid="b"] [data-ctl="up"]');
    applyFocusIntent(d);
    expect(on(d)).toBe('b:down');
    // the person acts: the intent is retired and later renders leave focus alone
    clearFocusIntent();
    d.activeElement = null;
    expect(applyFocusIntent(d)).toBe(false);
    expect(d.activeElement).toBeNull();
  });
  it('a region that is gone (board closed) retires the intent', () => {
    const d = new FakeDoc();
    board(d, ['b']);
    setFocusIntent('#board', 'b', ['move']);
    d.regions.clear();
    expect(applyFocusIntent(d)).toBe(false);
    expect(currentFocusIntent()).toBeNull();
  });
});
