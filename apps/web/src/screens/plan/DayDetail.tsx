import { CATEGORY_LABEL, type Day, type Place } from '@detour/shared';
import { RatingTag } from '../../components/RatingTag';
import { CategoryIcon } from '../../components/CategoryIcon';
import { fmtDur, formatMoney, type DayView, type LegItem, type StopItem, type TimelineItem } from '../../engine';
import { dayColour, inkOn } from '../../lib/constants';
import { safeHttpUrl } from '../../lib/safeUrl';
import { regionName } from '../../lib/regions';
import { useStore } from '../../state/store';
import { stayCity } from '../../state/tripSlice';
import { selectDayViews } from '../../state/tripSelectors';
import { DayMapsLinks } from '../../components/DayMapsLinks';
import { UndoRedo } from '../../components/UndoRedo';
import { useItineraryDay } from '../../lib/itinerary/select';
import { PlanTabs } from './PlanTabs';
import { usePlan, useRoving } from './PlanContext';
import { dayFootnote, dayStats, hoursLabel, visitStart } from './model';
import { useTripWeather } from './useTripWeather';
import { MoveSelect, TravelBanner, Wx } from './shared';

const STAY_NODE = { width: 26, height: 26, fontSize: 16, borderRadius: 8, border: 0 } as const;

function Leg({ it, currency, nav }: { it: LegItem; currency: string; nav: string | null }) {
  const href = safeHttpUrl(nav);
  return (
    <div className={`tl leg ${it.mode}`}>
      <div className="t" />
      <div className="rail" />
      <div className="c">
        <span>
          {it.text}
          {it.cost ? ` · ${formatMoney(it.cost, currency)}` : ''}
        </span>
        {it.cross === 'border' ? (
          <span className="tag x">Crosses into {regionName(it.toCountryCode ?? '')}</span>
        ) : it.cross === 'city' ? (
          <span className="tag">→ {it.toCity}</span>
        ) : null}
        {href && (
          <a
            className="navi"
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            title={`Navigate to ${it.toName || 'the stay'} in Google Maps`}
            aria-label={`Navigate: ${it.mode === 'walk' ? 'walk' : 'drive'} to ${it.toName || 'the stay'} in Google Maps (opens in a new tab)`}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 11l18-8-8 18-2-8-8-2z" />
            </svg>
          </a>
        )}
      </div>
    </div>
  );
}

function Stop({
  it,
  raw,
  place,
  day,
  date,
  days,
  total,
  col,
}: {
  it: StopItem;
  raw: Day['stops'][number] | undefined;
  place: Place | undefined;
  day: number;
  date: string;
  days: number;
  total: number;
  col: string;
}) {
  const { dnd, nudge } = usePlan();
  const pinMode = useStore((s) => s.pinMode);
  const focus = useStore((s) => s.focus);
  const toggleMustSee = useStore((s) => s.toggleMustSee);
  const setDwell = useStore((s) => s.setDwell);
  const setHot = useStore((s) => s.setHot);
  const must = !!place?.mustSee;
  const hours = hoursLabel(place?.hours, date);
  const starts = raw ? visitStart(raw) : null;
  const id = it.placeId;
  return (
    <div className="tl gap">
      <div className="t">{it.arriveText}</div>
      <div className="rail">
        <div className={`pin num node ${must ? 'must' : ''}`} style={{ background: col, color: col, border: 0 }}>
          <span style={{ color: inkOn(col), display: 'grid' }}>
            {pinMode === 'icons' && place ? <CategoryIcon category={place.category} size={14} /> : it.index + 1}
          </span>
        </div>
      </div>
      <div
        {...dnd.dragProps(id)}
        {...dnd.dropProps({ day, beforeId: id }, 'c stop')}
        role="group"
        data-rove=""
        data-testid="stop"
        tabIndex={-1}
        aria-label={`${it.name}, stop ${it.index + 1} of ${total}`}
        onMouseEnter={() => setHot(id)}
        onMouseLeave={() => setHot(null)}
        onFocus={() => setHot(id)}
        onBlur={() => setHot(null)}
        onKeyDown={(e) => {
          if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.target === e.currentTarget) {
            e.preventDefault();
            nudge(id, e.key === 'ArrowDown' ? 1 : -1);
          }
        }}
      >
        <div className="rowb">
          <div
            className="pn"
            dir="auto"
            role="button"
            tabIndex={0}
            style={{ cursor: 'pointer' }}
            onClick={() => focus(id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                focus(id, true);
              }
            }}
          >
            {it.name}
          </div>
          <button
            type="button"
            className={`star ${must ? 'on' : ''}`}
            aria-pressed={must}
            aria-label={`Must-see: ${it.name}`}
            title="Must-see"
            onClick={() => toggleMustSee(id)}
          >
            {must ? '★' : '☆'}
          </button>
        </div>
        <div className="ps" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span>
            {place ? CATEGORY_LABEL[place.category] : ''}
            {place && <RatingTag place={place} />}
          </span>
          <span className="mini">
            Stay
            <button type="button" aria-label={`Shorten the stay at ${it.name} by 15 minutes`} disabled={it.dwellMin <= 15} onClick={() => setDwell(id, it.dwellMin - 15)}>
              −
            </button>
            <b style={{ color: 'var(--ink)' }} data-testid="dwell">
              {it.dwellText}
            </b>
            <button type="button" aria-label={`Extend the stay at ${it.name} by 15 minutes`} onClick={() => setDwell(id, it.dwellMin + 15)}>
              +
            </button>
          </span>
          {hours && <span data-testid="hours">{hours}</span>}
          {starts && <span data-testid="visit-start">Visit starts {starts}</span>}
        </div>
        {it.warnings.length > 0 && (
          <div style={{ marginTop: 5, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {it.warnings.map((w) => (
              <span key={w} className="tag w">
                {w}
              </span>
            ))}
          </div>
        )}
        <div className="mvg" role="group" aria-label={`Move ${it.name}`}>
          <button type="button" data-ctl="up" aria-label={`Move ${it.name} up`} title="Move up" disabled={it.index === 0} onClick={() => nudge(id, -1)}>
            ↑
          </button>
          <button type="button" data-ctl="down" aria-label={`Move ${it.name} down`} title="Move down" disabled={it.index === total - 1} onClick={() => nudge(id, 1)}>
            ↓
          </button>
          <MoveSelect id={id} name={it.name} current={day} days={days} />
        </div>
      </div>
    </div>
  );
}

function row(
  it: TimelineItem,
  i: number,
  ctx: { v: DayView; day: Day; nav(it: LegItem): string | null; stayCityOf(stayId: string): string; places: Map<string, Place>; days: number; col: string; currency: string },
) {
  const { v, day, stayCityOf, places, col, currency } = ctx;
  switch (it.kind) {
    case 'start':
      return (
        <div className="tl gap" key={`s${i}`}>
          <div className="t">{it.timeText}</div>
          <div className="rail">
            <div className="pin stay node" style={STAY_NODE}>
              H
            </div>
          </div>
          <div className="c">
            <div className="pn" dir="auto" style={{ whiteSpace: 'normal' }}>
              Leave {it.name}
            </div>
            <div className="ps" dir="auto">{stayCityOf(it.stayId)}</div>
          </div>
        </div>
      );
    case 'leg':
      return <Leg key={`l${i}`} it={it} currency={currency} nav={ctx.nav(it)} />;
    case 'meal':
      return (
        <div className="tl gap" key={`m${i}`}>
          <div className="t">{it.timeText}</div>
          <div className="rail" />
          <div className="c">
            <div className="meal" dir="auto">
              {it.name} · {it.durationMin} min held
            </div>
          </div>
        </div>
      );
    case 'end':
      return (
        <div className="tl" key="end" style={{ ['--dc' as string]: 'transparent' }}>
          <div className="t">{it.timeText}</div>
          <div className="rail">
            <div className="pin stay node" style={STAY_NODE}>
              H
            </div>
          </div>
          <div className="c">
            <div className="pn" dir="auto" style={{ whiteSpace: 'normal' }}>
              {it.moved ? 'Check in at' : 'Back at'} {it.name}
            </div>
            {it.moved && <span className="tag x">New stay tonight</span>}
            {it.lateMin > 0 && (
              <span className="tag w" data-testid="late-tag">
                {fmtDur(it.lateMin)} past your limit
              </span>
            )}
          </div>
        </div>
      );
    case 'stop':
      return (
        <Stop
          key={it.placeId}
          it={it}
          raw={day.stops[it.index]}
          place={places.get(it.placeId)}
          day={v.index}
          date={v.date}
          days={ctx.days}
          total={v.stops}
          col={col}
        />
      );
  }
}

export function DayDetail({ d }: { d: number }) {
  const plan = useStore((s) => s.plan);
  const views = useStore(selectDayViews);
  const stays = useStore((s) => s.stays);
  const places = useStore((s) => s.places);
  const settings = useStore((s) => s.settings);
  const travelReal = useStore((s) => s.travelReal);
  const travelPartial = useStore((s) => s.travelPartial);
  const setPlanView = useStore((s) => s.setPlanView);
  const setStep = useStore((s) => s.setStep);
  const wx = useTripWeather();
  const { dnd } = usePlan();
  const rove = useRoving<HTMLDivElement>();
  const itDay = useItineraryDay(d);
  const v = views[d];
  const day = plan?.days[d];
  if (!plan || !v || !day) return null;
  const col = dayColour(d);
  const stayCityOf = (id: string): string => {
    const st = stays.find((x) => x.id === id);
    return (st && stayCity(st, places)) ?? '';
  };
  const stats = dayStats(day, v, settings.currency, typeof navigator === 'undefined' ? undefined : navigator.language);
  const byId = new Map(places.map((p) => [p.id, p]));
  const free = v.stops === 0 && !v.moved;
  const mono = { font: "600 17px/1.5 'JetBrains Mono'" } as const;
  return (
    <section className="card" aria-label={`Day ${d + 1}`}>
      <div className="phead">
        <div className="rowb">
          <h1>
            Day {d + 1}{' '}
            <span className="mute" style={{ fontSize: 22 }}>
              {v.dateLabel}
            </span>
          </h1>
          <Wx w={wx[d]} date={v.date} className="wx mute" />
        </div>
        <div className="stats">
          <div>
            <b className="mono" style={mono} data-testid="leave">
              {stats.leave}
            </b>
            leave
          </div>
          <div>
            <b className="mono" style={mono} data-testid="back">
              {stats.back}
            </b>
            {stats.backLabel}
          </div>
          <div>
            <b>{stats.onFoot}</b>on foot
          </div>
          <div>
            <b>{stats.cost}</b>
            {stats.byCar}
          </div>
        </div>
        <div className="dmaps">
          <DayMapsLinks day={d} />
          <UndoRedo />
        </div>
        <PlanTabs days={plan.days.length} />
      </div>
      <div className="pbody" style={{ ['--dc' as string]: col, paddingTop: 16 }} ref={rove.ref} onKeyDown={rove.onKeyDown} onFocus={rove.onFocus}>
        <TravelBanner />
        {free ? (
          <p className="mute" {...dnd.dropProps({ day: d }, 'mute')}>
            A free day. Drag places onto the Day {d + 1} tab from another day, or use “Move to…” on any place.
          </p>
        ) : (
          v.items.map((it, i) =>
            row(it, i, {
              v,
              day,
              nav: (l) => (l.back ? (itDay?.rows.find((r) => r.kind === 'leg' && r.back) as { navigateUrl: string | null } | undefined)?.navigateUrl : itDay?.stops.find((x) => x.placeId === l.toId)?.navigateUrl) ?? null,
              stayCityOf, places: byId, days: plan.days.length, col, currency: settings.currency }),
          )
        )}
        <div className="mute" style={{ fontSize: 12, marginTop: 6 }}>
          {dayFootnote(travelReal, travelPartial)}
        </div>
      </div>
      <div className="pfoot">
        <button type="button" className="btn ghost" onClick={() => setPlanView('all')}>
          ← All days
        </button>
        <button type="button" className="btn" onClick={() => setStep('setup')}>
          Adjust setup
        </button>
      </div>
    </section>
  );
}

