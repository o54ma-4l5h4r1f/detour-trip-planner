import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DayMapsLinks } from '../../components/DayMapsLinks';
import { UndoRedo } from '../../components/UndoRedo';
import { RatingTag } from '../../components/RatingTag';
import { CATEGORIES, CATEGORY_LABEL, type Category } from '@detour/shared';
import { CategoryIcon } from '../../components/CategoryIcon';
import { usePlaceDnd, type DropTarget, type PlaceDnd } from '../../components/dnd/usePlaceDnd';
import { getEngine } from '../../state/engine';
import { useStore } from '../../state/store';
import { planDayOf, selectDayViews, selectLookup } from '../../state/tripSelectors';
import type { DayWeather } from '../../engine/weather';
import { inkOn } from '../../lib/constants';
import { refocus } from '../plan/PlanContext';
import { applyFocusIntent, setFocusIntent } from '../../state/focusIntent';
import type { Place } from '@detour/shared';
import { useLoadedPhoto } from './cardPhoto';
import { ListBadges } from '../../components/ListsFilter';
import { AerialPin, creditTitle, photoClass, photoImgStyle, PhotoLabel } from '../../components/PhotoBits';
import { useIsPhone } from '../../lib/phone';
import { buildBoard, type BoardCard, type BoardColumn } from './model';

/** Intrinsic size hint of card images (aspect 16:10) so the layout never shifts. */
const CARD_IMG_W = 560;
const CARD_IMG_H = 350;

interface CardProps {
  card: BoardCard;
  day: number;
  days: number;
  dnd: PlaceDnd;
  onNudge(id: string, dir: 1 | -1): void;
  onMove(id: string, day: number): void;
}

function Card({ card, day, days, dnd, onNudge, onMove }: CardProps) {
  const setHot = useStore((s) => s.setHot);
  const focus = useStore((s) => s.focus);
  const setCategory = useStore((s) => s.setCategory);
  const { id, name } = card;
  const ref = useRef<HTMLDivElement>(null);
  // one DOM tree for both layouts: the photo only adds an <img> and a class, so focus and drag survive its arrival
  const photo = useLoadedPhoto(card.canPhoto ? card.place : null, ref);
  const fly = (kb = false): void => focus(id, kb);
  // after this card's own re-render (photo arrived, layout swapped) the intended control must still hold focus
  useLayoutEffect(() => {
    applyFocusIntent();
  });
  const drop = dnd.dropProps({ day, beforeId: id }, photo ? 'bc pic' : 'bc');
  return (
    <div
      ref={ref}
      {...dnd.dragProps(id)}
      {...drop}
      data-hp={id}
      data-testid="board-card"
      data-photo={photo ? 'yes' : 'no'}
      data-photo-kind={photo?.meta.kind ?? 'photo'}
      {...(photo ? { title: photo.meta.kind === 'aerial' ? 'Aerial view of the spot (Esri)' : photo.meta.kind === 'nearby' ? 'Photo taken near this place' : photo.credit ? 'Photo (see Photo credit)' : 'Photo' } : {})}
      onMouseEnter={() => setHot(id)}
      onMouseLeave={() => setHot(null)}
    >
      <span className="ict ph" title="Click to change type" data-ph="chip">
        <CategoryIcon category={card.category} size={photo ? 14 : 16} />
        <select aria-label={`Type for ${name}`} value={card.category} onChange={(e) => setCategory(id, e.target.value as Category)}>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABEL[c]}
            </option>
          ))}
        </select>
      </span>
      {photo ? <img className={`bci${photoClass(photo.meta) ? ` ${photoClass(photo.meta)}` : ''}`} src={photo.url} alt="" width={CARD_IMG_W} height={CARD_IMG_H} loading="lazy" decoding="async" draggable={false} style={photoImgStyle(photo.meta)} /> : null}
      {photo ? <AerialPin meta={photo.meta} /> : null}
      {photo ? <PhotoLabel meta={photo.meta} /> : null}
      <div className="bcs">
        <div style={{ minWidth: 0 }}>
          <div
            className="pn"
            dir="auto"
            role="button"
            tabIndex={0}
            onClick={() => fly()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fly(true);
              }
            }}
          >
            {card.mustSee ? '★ ' : ''}
            {name}
          </div>
          <ListBadges place={card.place} max={2} />
          <div className="ps" dir="auto">
            {card.arrive ? (
              <>
                <span className="mono">{card.arrive}</span> · {card.dwell} · {card.typeLabel}
              </>
            ) : (
              card.meta
            )}
            <RatingTag place={card.place} />
          </div>
          {card.warnings.map((w) => (
            <span key={w} className="tag w">
              {w}
            </span>
          ))}
        </div>
        <div className="bq">
          {day >= 0 && (
            <>
              <button type="button" data-ctl="up" title="Earlier" aria-label={`Move ${name} earlier`} disabled={!card.canUp} onClick={() => onNudge(id, -1)}>
                ↑
              </button>
              <button type="button" data-ctl="down" title="Later" aria-label={`Move ${name} later`} disabled={!card.canDown} onClick={() => onNudge(id, 1)}>
                ↓
              </button>
            </>
          )}
          <select data-ctl="move" title="Move to…" aria-label={`Move ${name} to`} value={day} onChange={(e) => onMove(id, Number(e.target.value))}>
            {Array.from({ length: days }, (_, i) => (
              <option key={i} value={i}>
                Day {i + 1}
              </option>
            ))}
            <option value={-1}>Later</option>
          </select>
        </div>
      </div>
      {photo?.credit ? (
        <a className="bcc" href={photo.credit} target="_blank" rel="noopener noreferrer" aria-label="Photo credit" title={creditTitle(photo.meta)} draggable={false}>
          ⓘ
        </a>
      ) : null}
    </div>
  );
}

/** Backdrop of a day header: the day's cover photo, blurred and tinted with the day colour (the text stays on a veil). */
function Backdrop({ place }: { place: Place }) {
  const ref = useRef<HTMLDivElement>(null);
  const photo = useLoadedPhoto(place, ref);
  return (
    <div className="hbd" ref={ref} data-testid="day-backdrop" data-ready={photo ? 'yes' : 'no'} aria-hidden="true">
      {photo ? <img src={photo.url} alt="" width={CARD_IMG_W} height={CARD_IMG_H} loading="lazy" decoding="async" draggable={false} /> : null}
    </div>
  );
}

function Column({ col, days, dnd, onNudge, onMove, onTidy, onLock }: Omit<CardProps, 'card' | 'day'> & { col: BoardColumn; onTidy(d: number): void; onLock(d: number): void }) {
  const d = col.day;
  return (
    <div className="col" style={{ ['--dc' as string]: col.colour }} data-testid="board-col" data-day={d}>
      <div className="colh">
        {col.cover && <Backdrop place={col.cover} />}
        <span className="dn" style={{ background: 'var(--dc)', color: inkOn(col.colour), width: 32, height: 32, fontSize: 19, borderRadius: 10 }}>
          {d + 1}
        </span>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="dt" tabIndex={-1} data-focus-heading>
            {col.dateLabel}
            {col.weather && (
              <>
                {' '}
                <span className="wx mute" style={{ fontWeight: 400, fontSize: 12 }}>
                  <i style={{ background: col.weather.colour }} />
                  {col.weather.text}
                </span>
              </>
            )}
          </div>
          <div className="ps mono" style={{ whiteSpace: 'normal' }}>
            {col.times}
            {col.late && (
              <>
                {' '}
                <span className="tag w">{col.late}</span>
              </>
            )}
          </div>
        </div>
        <button type="button" className="cb" title="Reorder this day by shortest path" onClick={() => onTidy(d)}>
          Tidy<span className="sr-only"> day {d + 1}</span>
        </button>
        <button
          type="button"
          className={`cb ${col.locked ? 'on' : ''}`}
          title="Locked days are kept when re-planning"
          aria-pressed={col.locked}
          onClick={() => onLock(d)}
        >
          {col.locked ? 'Locked' : 'Lock'}
          <span className="sr-only"> day {d + 1}</span>
        </button>
        <div className="cst">{col.stats}</div>
        <div className="dmaps">
          <DayMapsLinks day={d} />
        </div>
      </div>
      <div {...dnd.dropProps({ day: d }, 'colb')} data-testid="board-colb">
        <div className="bend">Leave {col.startName}</div>
        {col.rows.map((r) =>
          r.kind === 'leg' ? (
            <div key={r.key} className={`bleg ${r.mode}`}>
              {r.text}
              {r.tag && (
                <>
                  {' '}
                  <span className={r.tag.kind === 'border' ? 'tag x' : 'tag'}>{r.tag.text}</span>
                </>
              )}
            </div>
          ) : r.kind === 'meal' ? (
            <div key={r.key} className="bleg meal">
              {r.text}
            </div>
          ) : (
            <Card key={r.key} card={r.card} day={d} days={days} dnd={dnd} onNudge={onNudge} onMove={onMove} />
          ),
        )}
        <div className="bend">
          {col.endLabel} {col.endName} · <span className="mono">{col.endTime}</span>
        </div>
      </div>
    </div>
  );
}

export default function BoardView() {
  const plan = useStore((s) => s.plan);
  const views = useStore(selectDayViews);
  const lookup = useStore(selectLookup);
  const stays = useStore((s) => s.stays);
  const settings = useStore((s) => s.settings);
  const { movePlaceTo, nudgePlace, tidyDay, toggleLock, replanNow, setPlanView } = useStore.getState();
  /** Leave the board; focus returns to the "Board" tab that opened it. */
  const closeBoard = useCallback(() => {
    setPlanView('all');
    refocus('[data-tab="board"]');
  }, [setPlanView]);
  const [wx, setWx] = useState<ReadonlyArray<DayWeather | null>>([]);
  const [said, setSaid] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const phone = useIsPhone();
  const colsRef = useRef<HTMLDivElement>(null);
  const [activeCol, setActiveCol] = useState(0);
  const onColsScroll = (): void => {
    const el = colsRef.current;
    if (el && el.clientWidth > 0) setActiveCol(Math.round(el.scrollLeft / el.clientWidth));
  };
  const goToCol = (i: number): void => {
    const el = colsRef.current;
    el?.scrollTo({ left: i * el.clientWidth, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };

  // weather per day (cached by the engine; nothing is shown when it is unavailable)
  useEffect(() => {
    const ac = new AbortController();
    getEngine()
      .weather.forTrip(stays, settings.startDate, settings.days, ac.signal)
      .then((w) => !ac.signal.aborted && setWx(w))
      .catch(() => undefined);
    return () => ac.abort();
  }, [stays, settings.startDate, settings.days]);

  const board = useMemo(
    () => (plan && lookup ? buildBoard({ views, plan, lookup, currency: settings.currency, locale: typeof navigator === 'undefined' ? undefined : navigator.language, weather: wx }) : null),
    [plan, views, lookup, settings.currency, wx],
  );

  const where = useCallback((id: string): string => {
    const st = useStore.getState();
    const d = planDayOf(st.plan, id);
    const name = st.places.find((p) => p.id === id)?.name ?? 'Place';
    if (d === null) return name;
    if (d < 0) return `${name} moved to Later`;
    const list = st.plan?.assignments[d]?.placeIds ?? [];
    return `${name} is now on day ${d + 1}, stop ${list.indexOf(id) + 1} of ${list.length}`;
  }, []);

  const doNudge = useCallback(
    (id: string, dir: 1 | -1) => {
      setFocusIntent('#board', id, dir < 0 ? ['up', 'down', 'move'] : ['down', 'up', 'move']);
      nudgePlace(id, dir);
      setSaid(where(id));
    },
    [nudgePlace, where],
  );
  const doMove = useCallback(
    (id: string, day: number) => {
      setFocusIntent('#board', id, ['move']);
      movePlaceTo(id, day);
      setSaid(where(id));
    },
    [movePlaceTo, where],
  );
  const dnd = usePlaceDnd({
    onDrop: (id: string, t: DropTarget) => {
      movePlaceTo(id, t.day, t.beforeId);
      setSaid(where(id));
    },
  });

  // the moved card re-mounts (often in another column): after every commit the recorded intent gives its control the focus
  useLayoutEffect(() => {
    applyFocusIntent();
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented || useStore.getState().pick) return;
      if ((e.target as HTMLElement | null)?.tagName === 'SELECT') return;
      closeBoard();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [closeBoard]);

  if (!board || !plan) return null;
  const days = board.columns.length;
  const tidy = (d: number): void => {
    tidyDay(d);
    setSaid(`Day ${d + 1} reordered by shortest path`);
  };
  const lock = (d: number): void => {
    toggleLock(d);
    setSaid(useStore.getState().plan?.days[d]?.locked ? `Day ${d + 1} locked` : `Day ${d + 1} unlocked`);
  };
  return (
    <div id="board" ref={root} style={{ display: 'block' }} role="region" aria-label="Planning board">
      <div className="card" style={{ height: '100%' }}>
        <div className="bhead">
          <span className="serif" style={{ fontSize: 26 }}>
            Planning board
          </span>
          <span className="mute">Drag cards between days, or onto a card to slot in before it. Times and the map update as you go.</span>
          <UndoRedo />
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              replanNow();
              setSaid('Re-planned the unlocked days');
            }}
          >
            Re-plan unlocked days
          </button>
          <button type="button" className="btn ghost" onClick={closeBoard}>
            Close board
          </button>
        </div>
        {phone && (
          <div className="bdots" role="group" aria-label="Go to a day" data-testid="board-dots">
            {board.columns.map((c) => (
              <button key={c.day} type="button" aria-label={`Day ${c.day + 1}`} aria-current={activeCol === c.day} data-dot={c.day} onClick={() => goToCol(c.day)}>
                <i style={{ background: c.colour, color: inkOn(c.colour) }}>{c.day + 1}</i>
              </button>
            ))}
            <button type="button" aria-label="Later, didn’t fit" aria-current={activeCol === board.columns.length} data-dot="later" onClick={() => goToCol(board.columns.length)}>
              <i style={{ background: 'var(--soft)', color: 'var(--mute)' }}>{board.later.length}</i>
            </button>
          </div>
        )}
        <div className="cols" ref={colsRef} onScroll={onColsScroll} tabIndex={0} role="group" aria-label="Days, scroll sideways with the arrow keys" data-testid="board-cols">
          {board.columns.map((c) => (
            <Column key={c.day} col={c} days={days} dnd={dnd} onNudge={doNudge} onMove={doMove} onTidy={tidy} onLock={lock} />
          ))}
          <div className="col" style={{ borderStyle: 'dashed', background: 'none' }} data-testid="board-later">
            <div className="colh">
              <span className="dn" style={{ background: 'var(--soft)', color: 'var(--mute)', width: 32, height: 32, fontSize: 19, borderRadius: 10 }}>
                {board.later.length}
              </span>
              <div>
                <div className="dt" tabIndex={-1} data-focus-heading>Later / didn’t fit</div>
                <div className="ps">Park places here</div>
              </div>
            </div>
            <div {...dnd.dropProps({ day: -1 }, 'colb')} data-testid="board-colb">
              {board.later.map((c) => (
                <Card key={c.id} card={c} day={-1} days={days} dnd={dnd} onNudge={doNudge} onMove={doMove} />
              ))}
              {board.later.length === 0 && <div className="bend">Everything is planned.</div>}
            </div>
          </div>
        </div>
        <div className="sr-only" role="status" aria-live="polite" data-testid="board-live">
          {said}
        </div>
      </div>
    </div>
  );
}
