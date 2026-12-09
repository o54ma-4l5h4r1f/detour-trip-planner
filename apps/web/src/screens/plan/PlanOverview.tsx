import { useMemo, useState } from 'react';
import { useIsPhone } from '../../lib/phone';
import type { Place } from '@detour/shared';
import { dayColour, dayInk } from '../../lib/constants';
import { useStore } from '../../state/store';
import { selectDayViews } from '../../state/tripSelectors';
import { DayMapsLinks } from '../../components/DayMapsLinks';
import { UndoRedo } from '../../components/UndoRedo';
import { PrintButton } from '../../components/PrintButton';
import { PlanTabs } from './PlanTabs';
import { StopRow } from './StopRow';
import { refocus, usePlan, useRoving } from './PlanContext';
import { overviewDay, overviewStats, planHeading, stopHasWarning, unfitNote } from './model';
import { useTripWeather } from './useTripWeather';
import { TravelBanner, Wx } from './shared';
import type { StopItem } from '../../engine';

function Footer() {
  const setStep = useStore((s) => s.setStep);
  const replanNow = useStore((s) => s.replanNow);
  const manual = useStore((s) => s.manualEdits);
  const [ask, setAsk] = useState(false);
  const { announce } = usePlan();
  if (ask) {
    return (
      <div className="pfoot" role="group" aria-label="Confirm re-plan" data-testid="replan-confirm">
        <span className="mute" style={{ fontSize: 12.5, flex: 1 }}>
          Re-plan will reshuffle unlocked days
        </span>
        <button
          type="button"
          className="btn"
          autoFocus
          onClick={() => {
            setAsk(false);
            replanNow();
            announce('Plan re-made automatically');
            refocus('[data-act="replan"]');
          }}
        >
          Re-plan
        </button>
        <button
          type="button"
          className="btn ghost"
          onClick={() => {
            setAsk(false);
            refocus('[data-act="replan"]');
          }}
        >
          Cancel
        </button>
      </div>
    );
  }
  return (
    <div className="pfoot">
      <button type="button" className="btn ghost" onClick={() => setStep('setup')}>
        ← Adjust setup
      </button>

      <button
        type="button"
        className="btn"
        data-act="replan"
        onClick={() => {
          if (manual) setAsk(true);
          else {
            replanNow();
            announce('Plan re-made automatically');
          }
        }}
      >
        Re-plan automatically
      </button>
    </div>
  );
}

export function PlanOverview() {
  const plan = useStore((s) => s.plan);
  const views = useStore(selectDayViews);
  const places = useStore((s) => s.places);
  const settings = useStore((s) => s.settings);
  const setPlanView = useStore((s) => s.setPlanView);
  const wx = useTripWeather();
  const { dnd } = usePlan();
  const rove = useRoving<HTMLDivElement>();
  const phone = useIsPhone();
  const byId = useMemo(() => new Map(places.map((p) => [p.id, p])), [places]);
  if (!plan) return null;
  const days = plan.days.length;
  const stats = overviewStats(plan, settings.currency, settings.transportBudget, typeof navigator === 'undefined' ? undefined : navigator.language);
  const cities = plan.assignments.flatMap((a) => a.placeIds.map((id) => byId.get(id)?.city ?? ''));
  const mustLeft = new Set(plan.unfitMustSees);
  const note = unfitNote(plan.unfitMustSees.length);
  const leftover = plan.leftover.map((id) => byId.get(id)).filter((p): p is Place => !!p);

  return (
    <section className="card" aria-label="Plan overview">
      <div className="phead">
        <h1>{planHeading(settings.days, cities)}</h1>
        <div className="stats">
          <div>
            <b>{stats.places}</b>places
          </div>
          <div>
            <b>{stats.walkKm}</b>km on foot
          </div>
          <div>
            <b>{stats.driveKm}</b>km by car
          </div>
          <div>
            <b data-testid="cost">{stats.cost}</b>
            {stats.costLabel}
          </div>
        </div>
        {stats.fill !== null && (
          <div className={`budget ${stats.over ? 'over' : ''}`}>
            <i style={{ width: `${stats.fill}%` }} />
          </div>
        )}
        <div className="dmaps">
          <PrintButton />
          <UndoRedo />
        </div>
        <PlanTabs days={days} />
      </div>
      <div className="pbody" ref={rove.ref} onKeyDown={rove.onKeyDown} onFocus={rove.onFocus}>
        <TravelBanner />
        <div className="mute" style={{ fontSize: 12, marginTop: 10 }}>
          {phone ? 'Use “Move to…” on a place to send it to another day, or ' : 'Drag a place onto another day to move it, or '}
          <button type="button" className="link" onClick={() => setPlanView('board')}>
            open the planning board
          </button>{' '}
          {phone ? 'to go through the days one by one.' : 'to rearrange everything side by side. Prefer the keyboard? Focus a place and use its “Move to…” list.'}
        </div>
        {views.map((v, d) => {
          const o = overviewDay(v);
          const stops = v.items.filter((it): it is StopItem => it.kind === 'stop');
          const ids = plan.assignments[d]?.placeIds ?? [];
          return (
            <div key={d} {...dnd.dropProps({ day: d }, 'day')} data-testid="plan-day" data-day={d}>
              <button type="button" className="dh" aria-label={`Open Day ${d + 1}, ${v.dateLabel}`} onClick={() => setPlanView(d)}>
                <span className="dn" style={{ background: dayColour(d), color: dayInk(d) }}>
                  {d + 1}
                </span>
                <span>
                  <div className="dt">{v.dateLabel}</div>
                  <div className="dm">
                    <Wx w={wx[d]} date={v.date} />
                    <span>
                      {v.stops} stop{v.stops === 1 ? '' : 's'}
                    </span>
                    {v.walkText && <span>{v.walkText} walk</span>}
                    {v.driveText && <span>{v.driveText} drive</span>}
                  </div>
                  {o.sleeps && (
                    <div className="dm">
                      <span className="tag x">Sleeps at {o.sleeps}</span>
                    </div>
                  )}
                  {o.late && (
                    <div className="dm">
                      <span className="tag w" data-testid="late-tag">
                        {o.late}
                      </span>
                    </div>
                  )}
                </span>
                <span className="times" data-testid="times">
                  {o.free ? (
                    'Free'
                  ) : (
                    <>
                      {o.leave}
                      <br />
                      {o.back}
                    </>
                  )}
                  <span>{o.free ? 'day' : 'out → back'}</span>
                </span>
              </button>
              <div className="dmaps">
                <DayMapsLinks day={d} />
              </div>
              <div className="sl" role="list" aria-label={`Day ${d + 1} stops`}>
                {ids.map((id, i) => {
                  const p = byId.get(id);
                  if (!p) return null;
                  const st = stops[i];
                  return <StopRow key={id} place={p} n={i + 1} day={d} days={days} warn={!!st && stopHasWarning(st)} />;
                })}
                {ids.length === 0 && (
                  <div className="mute" style={{ fontSize: 12, padding: '4px 6px' }}>
                    Nothing planned — drop places here.
                  </div>
                )}
              </div>
            </div>
          );
        })}
        <div {...dnd.dropProps({ day: -1 }, 'day')} style={{ borderStyle: 'dashed', background: 'none' }} data-testid="leftover">
          <div className="dh" style={{ cursor: 'default' }}>
            <span className="dn" style={{ background: 'var(--soft)', color: 'var(--mute)' }}>
              {leftover.length}
            </span>
            <span>
              <div className="dt">Didn’t fit</div>
              <div className="dm">Drag back in, add a day, or loosen the pace</div>
            </span>
            <span />
          </div>
          <div className="sl" role="list" aria-label="Places that didn’t fit">
            {leftover.map((p) => (
              <StopRow key={p.id} place={p} n="·" day={-1} days={days} mustLeft={mustLeft.has(p.id)} />
            ))}
            {note && (
              <div className="note" role="note" data-testid="unfit-note" style={{ margin: '8px 0 0' }}>
                {note}
              </div>
            )}
          </div>
        </div>
      </div>
      <Footer />
    </section>
  );
}
