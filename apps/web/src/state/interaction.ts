/**
 * "The user is in the middle of something": a control inside the plan panel or the board has focus and a key or
 * pointer was used in the last couple of seconds. Background updates (real road times, weather) must not reorder
 * what the person is acting on in that moment; they wait until it is quiet and are then applied once.
 */
export const BUSY_WINDOW_MS = 2000;

let last = 0;
let count = 0;
let installed = false;

/** Record a user input now (also called by tests). */
export function noteInteraction(at: number = Date.now()): void {
  last = at;
  count++;
}

/** Listen for keys, pointer presses and form input anywhere in the page. Idempotent. */
export function trackInteraction(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  const mark = (): void => noteInteraction();
  for (const ev of ['keydown', 'pointerdown', 'input', 'change'] as const) document.addEventListener(ev, mark, { capture: true, passive: true });
}

/** A focused control of the plan panel / board was used within `windowMs`. */
export function userBusy(now: number = Date.now(), windowMs: number = BUSY_WINDOW_MS): boolean {
  if (typeof document === 'undefined') return false;
  const a = document.activeElement;
  if (!a || a === document.body) return false;
  return !!a.closest?.('#panel, #board') && now - last < windowMs;
}

/** Tests. */
export function resetInteraction(): void {
  last = 0;
}

/** Changes with every user input: a background job compares it before and after to know the person acted in between. */
export const interactionStamp = (): number => count;
