import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { RatingTag } from './RatingTag';
import { CATEGORY_LABEL, type Place } from '@detour/shared';
import { useStore } from '../state/store';
import { anyCountry, filterPlaces } from '../state/selectors';
import { regionName } from '../lib/regions';
import { CategoryIcon } from './CategoryIcon';
import { ListBadges, PlaceNote } from './ListsFilter';

export const ROW_H = 54;
const WINDOW_AFTER = 60;
const OVERSCAN = 8;

function Row({ p }: { p: Place }) {
  const { toggleMustSee, setHot, focus } = useStore();
  return (
    <div
      className="prow"
      role="button"
      tabIndex={0}
      onClick={() => focus(p.id)}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          focus(p.id, true);
        }
      }}
      onMouseEnter={() => setHot(p.id)}
      onMouseLeave={() => setHot(null)}
      onFocus={() => setHot(p.id)}
      onBlur={() => setHot(null)}
    >
      <span className="ict">
        <CategoryIcon category={p.category} size={16} />
      </span>
      <div style={{ minWidth: 0 }}>
        <div className="pn" dir="auto">{p.name}</div>
        <div className="ps" dir="auto">
          {CATEGORY_LABEL[p.category]} · {p.city ?? '—'} · {regionName(p.countryCode ?? '')}
          <RatingTag place={p} />
          <ListBadges place={p} />
          {p.coordsSource === 'lookup' && (
            <>
              {' '}
              <span className="tag w" title="Found by name: check it is the right place">
                found by name
              </span>
            </>
          )}
        </div>
        <PlaceNote note={p.note} />
      </div>
      <button
        type="button"
        className={`star ${p.mustSee ? 'on' : ''}`}
        aria-pressed={p.mustSee}
        aria-label={`Must-see: ${p.name}`}
        title="Must-see"
        onClick={(e) => {
          e.stopPropagation();
          toggleMustSee(p.id);
        }}
      >
        {p.mustSee ? '★' : '☆'}
      </button>
    </div>
  );
}

export function PlaceList() {
  const { places, countries, cities, cats, lists, q, setQuery } = useStore();
  const list = useMemo(
    () => filterPlaces({ places, countries, cities, cats, lists }, q, regionName),
    [places, countries, cities, cats, lists, q],
  );
  const any = anyCountry({ countries });
  const box = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState<[number, number]>([0, 40]);
  const windowed = list.length > WINDOW_AFTER;

  // windowing against the panel's scroll container
  useLayoutEffect(() => {
    const host = box.current;
    const scroller = host?.closest<HTMLElement>('.pbody');
    if (!host || !scroller || !windowed) return;
    const calc = (): void => {
      const top = scroller.scrollTop - host.offsetTop;
      const start = Math.max(0, Math.floor(top / ROW_H) - OVERSCAN);
      const end = Math.min(list.length, Math.ceil((top + scroller.clientHeight) / ROW_H) + OVERSCAN);
      setRange((r) => (r[0] === start && r[1] === end ? r : [start, end]));
    };
    calc();
    scroller.addEventListener('scroll', calc, { passive: true });
    addEventListener('resize', calc);
    return () => {
      scroller.removeEventListener('scroll', calc);
      removeEventListener('resize', calc);
    };
  }, [windowed, list.length]);

  useEffect(() => {
    if (windowed) setRange([0, 40]);
  }, [q, windowed]);

  const [start, end] = windowed ? range : [0, list.length];
  return (
    <>
      <div className="lbl">
        {any ? 'In this trip' : 'All places'} · {list.length}
      </div>
      <input
        type="text"
        id="q"
        placeholder="Search places"
        aria-label="Search places"
        value={q}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div ref={box} style={{ marginTop: 6 }} role="list" aria-label="Places">
        {windowed && <div style={{ height: start * ROW_H }} aria-hidden="true" />}
        {list.slice(start, end).map((p) => (
          <div role="listitem" key={p.id}>
            <Row p={p} />
          </div>
        ))}
        {windowed && <div style={{ height: (list.length - end) * ROW_H }} aria-hidden="true" />}
        {list.length === 0 && <p className="mute">No places match.</p>}
      </div>
    </>
  );
}
