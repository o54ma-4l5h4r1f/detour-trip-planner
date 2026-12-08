import { CATEGORIES, CATEGORY_LABEL, type Category, type Place } from '@detour/shared';
import { regionName } from '../lib/regions';

export interface PopupHandlers {
  onMustSee(id: string): void;
  onCategory(id: string, c: Category): void;
  onStay(id: string): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Popup DOM (prototype structure). Built with textContent only, so names/addresses are never parsed as HTML. */
export function buildPopup(p: Place, isStayCandidate: boolean, h: PopupHandlers): HTMLElement {
  const root = el('div', 'pop');
  root.appendChild(el('h3', undefined, p.name));
  const ps = el('div', 'ps');
  ps.append(`${p.city ?? ''}${p.city ? ' · ' : ''}${regionName(p.countryCode ?? '')}`);
  if (p.address) {
    ps.appendChild(document.createElement('br'));
    ps.append(p.address);
  }
  root.appendChild(ps);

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

  const stay = el('button', isStayCandidate ? 'on' : '', 'Stay here');
  stay.type = 'button';
  stay.setAttribute('aria-pressed', String(isStayCandidate));
  stay.addEventListener('click', () => h.onStay(p.id));
  acts.appendChild(stay);

  const a = el('a', undefined, 'Google Maps ↗');
  a.href = p.mapsUrl;
  a.target = '_blank';
  a.rel = 'noopener';
  acts.appendChild(a);
  root.appendChild(acts);
  return root;
}
