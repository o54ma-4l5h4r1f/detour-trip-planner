/**
 * Keyboard focus follows the thing the person acted on. At the moment of a keyboard action (move up/down, "Move to…")
 * the intended target is recorded: which place, which control kind, in which region. After every render of the lists a
 * layout effect calls `applyFocusIntent`, which puts focus on that place's control as it is *now* (the card may have
 * been re-mounted in another column, the control may have become disabled, the layout may have changed because a photo
 * arrived). It keeps applying after every render until the person does something themselves (pointer press, Tab/Escape,
 * focusing another element): store updates, enrichment batches or re-plans never retire it, so none can leave focus
 * on <body>. No timers and no frame callbacks are involved.
 */
export type IntentRegion = '#board' | '#panel';

export interface FocusIntent {
  region: IntentRegion;
  /** The place whose control gets focus. */
  pid: string;
  /** Control kinds in order of preference (`data-ctl` values); the first enabled one wins. */
  ctls: readonly string[];
  /** Neighbouring places (same list) that take focus when the place is no longer shown. */
  near: readonly string[];
  /** Last resort inside the region (a column heading, the active tab). */
  rescue: string;
}

interface El {
  focus(): void;
  disabled?: boolean;
  dataset?: Record<string, string | undefined>;
  parentElement?: El | null;
  querySelector(sel: string): El | null;
  querySelectorAll?(sel: string): ArrayLike<El & { dataset: Record<string, string | undefined> }>;
}
interface Doc {
  activeElement: unknown;
  querySelector(sel: string): El | null;
}

let intent: FocusIntent | null = null;
let applying = false;
let installed = false;

const esc = (s: string): string => s.replace(/["\\]/g, '\\$&');

export const currentFocusIntent = (): FocusIntent | null => intent;
export function clearFocusIntent(): void {
  intent = null;
}

/** Retire the intent when the person acts on their own: a pointer press, Tab/Escape, or focus put somewhere else. */
function install(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  document.addEventListener('pointerdown', clearFocusIntent, { capture: true, passive: true });
  document.addEventListener('keydown', (e) => (e.key === 'Tab' || e.key === 'Escape') && clearFocusIntent(), { capture: true, passive: true });
  document.addEventListener('focusin', () => !applying && clearFocusIntent(), { capture: true, passive: true });
}

/** The neighbouring places of `pid` in its list, nearest first (read from the DOM before the action changes it). */
export function neighboursOf(region: IntentRegion, pid: string, doc: Doc | undefined = typeof document === 'undefined' ? undefined : document): string[] {
  const card = doc?.querySelector(`${region} [data-pid="${esc(pid)}"]`);
  const list = card?.parentElement ?? null;
  const ids = Array.from(list?.querySelectorAll?.('[data-pid]') ?? []).map((e) => e.dataset.pid ?? '');
  const i = ids.indexOf(pid);
  if (i < 0) return [];
  const out: string[] = [];
  for (let k = 1; k < ids.length; k++) for (const j of [i + k, i - k]) if (ids[j]) out.push(ids[j]!);
  return out;
}

/** Record where focus must end up. Call it in the event handler, before the store update that moves the place. */
export function setFocusIntent(region: IntentRegion, pid: string, ctls: readonly string[], rescue = '[data-focus-heading]'): void {
  install();
  intent = { region, pid, ctls, near: neighboursOf(region, pid).slice(0, 4), rescue };
}

const ALL = ['move', 'down', 'up'] as const;

/** The element that should hold focus right now, or null when the region is gone. */
export function resolveIntentTarget(it: FocusIntent, doc: Doc): El | null {
  const region = doc.querySelector(it.region);
  if (!region) return null;
  for (const pid of [it.pid, ...it.near]) {
    const card = region.querySelector(`[data-pid="${esc(pid)}"]`);
    if (!card) continue;
    for (const c of pid === it.pid ? it.ctls : ALL) {
      const el = card.querySelector(`[data-ctl="${c}"]`);
      if (el && !el.disabled) return el;
    }
  }
  return region.querySelector(it.rescue);
}

/**
 * Give focus to the intended control when it does not have it. Safe to call after every render. Returns true when a
 * target was found. A region that no longer exists (the board was closed) retires the intent.
 */
export function applyFocusIntent(doc: Doc | undefined = typeof document === 'undefined' ? undefined : document): boolean {
  if (!intent || !doc) return false;
  const target = resolveIntentTarget(intent, doc);
  if (!target) {
    if (!doc.querySelector(intent.region)) intent = null;
    return false;
  }
  if (doc.activeElement !== target) {
    applying = true;
    try {
      target.focus();
    } finally {
      applying = false;
    }
  }
  return true;
}
