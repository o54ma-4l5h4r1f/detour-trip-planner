import { useMemo } from 'react';
import type { Place } from '@detour/shared';
import { useStore } from '../state/store';
import { anyList, listCounts, listGlyph, listGroup, listShape, SHAPE_ORDER } from '../lib/lists';

const SHAPE_LABEL: Record<string, string> = { '': 'Starred', lw: 'Want to go', lf: 'Favourites', lt: 'Travel plans', ll: 'Labelled', lo: 'Other lists' };

/** "Lists" block above Countries: multi-select chips with counts, combined with the country / city / type filters. */
export function ListsFilter() {
  const places = useStore((s) => s.places);
  const unresolved = useStore((s) => s.unresolved);
  const lists = useStore((s) => s.lists);
  const toggleList = useStore((s) => s.toggleList);
  const clearLists = useStore((s) => s.clearLists);
  const counts = useMemo(() => listCounts([...places, ...unresolved]), [places, unresolved]);
  if (counts.length === 0) return null;
  const used = new Set(counts.map((c) => listShape(c.name)));
  return (
    <>
      <div className="lbl">
        Lists{' '}
        {anyList(lists) && (
          <button type="button" onClick={clearLists}>
            All lists
          </button>
        )}
      </div>
      <div className="chips" style={{ paddingLeft: 0 }} role="group" aria-label="Lists">
        {counts.map((c) => (
          <button type="button" key={c.name} className={`chip ${lists[c.name] ? 'on' : ''}`} aria-pressed={!!lists[c.name]} onClick={() => toggleList(c.name)}>
            <span aria-hidden="true">{listGlyph(c.name)}</span>
            <bdi dir="auto">{c.name}</bdi>
            <span>{c.count}</span>
          </button>
        ))}
      </div>
      <div className="lgd" aria-label="Pin shapes on the map">
        {SHAPE_ORDER.filter((s) => used.has(s)).map((s) => (
          <span key={s || 'star'}>
            <i className={`lsh ${s}`} aria-hidden="true" /> {SHAPE_LABEL[s]}
          </span>
        ))}
      </div>
    </>
  );
}

/** Small list badges for rows, cards and the sheet (each list once, Labelled labels grouped). */
export function ListBadges({ place, max = 3 }: { place: Pick<Place, 'lists'>; max?: number }) {
  const names = [...new Set((place.lists ?? []).map(listGroup))];
  if (names.length === 0) return null;
  return (
    <span className="lbadges" data-testid="list-badges">
      {names.slice(0, max).map((n) => (
        <span className="lbadge" key={n} title={`On your list: ${n}`} dir="auto">
          {listGlyph(n)} {n}
        </span>
      ))}
      {names.length > max && <span className="lbadge">+{names.length - max}</span>}
    </span>
  );
}

/** The user's own note on a place: untrusted text, shown as plain text. */
export function PlaceNote({ note }: { note?: string | undefined }) {
  return note ? (
    <div className="pnote" dir="auto" data-testid="place-note">
      {note}
    </div>
  ) : null;
}
