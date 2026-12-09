import { CATEGORIES, CATEGORY_LABEL, type Category, type Place } from '@detour/shared';
import { regionName } from '../lib/regions';
import { safeHttpUrl } from '../lib/safeUrl';
import { listGlyph, listGroup } from '../lib/lists';

export interface PopupHandlers {
  onMustSee(id: string): void;
  onCategory(id: string, c: Category): void;
  onStay(id: string): void;
  /** Places located by name only: "Not right - remove from map". */
  onUnlocate?(id: string): void;
  /** Planning steps: the "Day N / Not planned" select. `current` is 0-based, -1 when not planned. */
  moveTo?: { days: number; current: number; onMove(id: string, day: number): void };
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Popup DOM (prototype structure). Built with textContent only, so names/addresses are never parsed as HTML. */
export function buildPopup(p: Place, isStay: boolean, h: PopupHandlers): HTMLElement {
  const root = el('div', 'pop');
  const h3 = el('h3', undefined, p.name);
  h3.dir = 'auto';
  root.appendChild(h3);
  const ps = el('div', 'ps');
  ps.dir = 'auto';
  ps.append(`${p.city ?? ''}${p.city ? ' · ' : ''}${regionName(p.countryCode ?? '')}`);
  if (p.address) {
    ps.appendChild(document.createElement('br'));
    ps.append(p.address);
  }
  root.appendChild(ps);
  const groups = [...new Set((p.lists ?? []).map(listGroup))];
  if (groups.length > 0) {
    const lb = el('div', 'ps');
    lb.dir = 'auto';
    lb.textContent = groups.map((g) => `${listGlyph(g)} ${g}`).join(' · ');
    root.appendChild(lb);
  }
  if (p.note) root.appendChild(Object.assign(el('div', 'pnote', p.note), { dir: 'auto' }));

  const acts = el('div', 'acts');
  const sel = el('select');
  sel.title = 'Type';
  sel.setAttribute('aria-label', 'Type');
  for (const c of CATEGORIES) {
    const o = el('option', undefined, CATEGORY_LABEL[c]);
    o.value = c;
    o.selected = c === p.category;
    sel.appendChild(o);
  }
  sel.addEventListener('change', () => h.onCategory(p.id, sel.value as Category));
  acts.appendChild(sel);

  const must = el('button', p.mustSee ? 'on' : '', p.mustSee ? '★ Must-see' : '☆ Must-see');
  must.type = 'button';
  must.setAttribute('aria-pressed', String(p.mustSee));
  must.addEventListener('click', () => h.onMustSee(p.id));
  acts.appendChild(must);

  const stay = el('button', isStay ? 'on' : '', 'Stay here');
  stay.type = 'button';
  stay.setAttribute('aria-pressed', String(isStay));
  stay.addEventListener('click', () => h.onStay(p.id));
  acts.appendChild(stay);

  if (h.moveTo) {
    const mv = h.moveTo;
    const sel2 = el('select');
    sel2.title = 'Move to day';
    sel2.setAttribute('aria-label', 'Move to day');
    for (let i = 0; i < mv.days; i++) {
      const o = el('option', undefined, `Day ${i + 1}`);
      o.value = String(i);
      o.selected = i === mv.current;
      sel2.appendChild(o);
    }
    const none = el('option', undefined, 'Not planned');
    none.value = '-1';
    none.selected = mv.current < 0;
    sel2.appendChild(none);
    sel2.addEventListener('change', () => mv.onMove(p.id, Number(sel2.value)));
    acts.appendChild(sel2);
  }

  const maps = safeHttpUrl(p.mapsUrl);
  if (maps) {
    const a = el('a', undefined, 'Google Maps ↗');
    a.href = maps;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    acts.appendChild(a);
  }
  root.appendChild(acts);

  if (p.coordsSource === 'lookup' && p.source !== 'discover') {
    const loc = el('div', 'loc');
    loc.appendChild(el('span', undefined, 'Located by name — check it’s the right place.'));
    if (h.onUnlocate) {
      const no = el('button', undefined, 'Not right — remove from map');
      no.type = 'button';
      no.addEventListener('click', () => h.onUnlocate?.(p.id));
      loc.appendChild(no);
    }
    root.appendChild(loc);
  }
  return root;
}
