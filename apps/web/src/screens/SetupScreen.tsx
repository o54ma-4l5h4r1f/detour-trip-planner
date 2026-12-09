import { useMemo, useState } from 'react';
import { fmtTime, type Settings } from '@detour/shared';
import { formatMoney, taxiCountries } from '../engine';
import { MAX_DAYS, MIN_DAYS } from '../lib/constants';
import { currencySymbol, fitWindow, parseTime, type WindowNote } from '../lib/format';
import { selectScope } from '../state/selectors';
import { useStore } from '../state/store';
import { EnrichStatus } from '../components/EnrichStatus';
import { stayCity } from '../state/tripSlice';

const PACES: Array<[Settings['pace'], string]> = [
  ['relaxed', 'Relaxed'],
  ['balanced', 'Balanced'],
  ['packed', 'Packed'],
];

/** Min days for a second stay to make sense (the last day returns to where it started). */
const MIN_DAYS_FOR_EXTRA_STAY = 3;

function Live() {
  const plan = useStore((s) => s.plan);
  const days = useStore((s) => s.settings.days);
  const currency = useStore((s) => s.settings.currency);
  const travelReal = useStore((s) => s.travelReal);
  const travelPartial = useStore((s) => s.travelPartial);
  if (!plan) return null;
  const n = plan.totals.stops;
  const left = plan.leftover.length;
  const mustLeft = plan.unfitMustSees.length;
  return (
    <>
      <div className="live" id="live">
        <div className="big serif">
          {n} of {n + left} places fit in {days} day{days > 1 ? 's' : ''}
        </div>
        <p>
          {plan.totals.walkLegs} legs on foot · {plan.totals.driveLegs} by car · about {formatMoney(plan.totals.cost, currency)} transport
          {left ? ` · ${left} left over${mustLeft ? ` (${mustLeft} must-see!)` : ''}` : ''}
        </p>
      </div>
      <div className="mute travel-note" id="travel-note" data-real={travelReal}>
        {travelReal ? 'Travel times: real road times' : travelPartial ? 'Travel times: partly estimated' : 'Travel times: estimated'}
      </div>
    </>
  );
}

export function SetupScreen() {
  const s = useStore();
  const { settings, stays, pick, places, countries, cities, cats, lists } = s;
  const [note, setNote] = useState<WindowNote>(null);
  const scope = useMemo(() => selectScope({ places, countries, cities, cats, lists }), [places, countries, cities, cats, lists]);
  const cityNames = useMemo(() => [...new Set(scope.map((p) => p.city).filter((c): c is string => !!c))], [scope]);
  const taxiCc = useMemo(() => taxiCountries(stays, settings.days, places), [stays, settings.days, places]);
  const stayCities = useMemo(() => stays.map((st) => stayCity(st, places)), [stays, places]);
  const symbol = currencySymbol(settings.currency);
  const canAddStay = settings.days >= MIN_DAYS_FOR_EXTRA_STAY;
  const lastNight = settings.days - 2; // 0-based

  return (
    <div id="panel">
      <section className="card" aria-label="Trip setup">
        <div className="phead">
          <h1>Shape the trip</h1>
          <p>
            {cityNames.slice(0, 3).join(', ')}
            {cityNames.length > 3 ? ` +${cityNames.length - 3}` : ''} · {scope.length} places ·{' '}
            <button type="button" className="link" onClick={() => s.setStep('explore')}>
              change
            </button>
          </p>
          <EnrichStatus />
        </div>
        <div className="pbody">
          <div className="field">
            <div>
              <div className="lbl" id="lbl-days">
                Days
              </div>
              <div className="stepper" role="group" aria-labelledby="lbl-days">
                <button type="button" aria-label="Fewer days" disabled={settings.days <= MIN_DAYS} onClick={() => s.setDays(settings.days - 1)}>
                  −
                </button>
                <b aria-live="polite" data-testid="days">
                  {settings.days}
                </b>
                <button type="button" aria-label="More days" disabled={settings.days >= MAX_DAYS} onClick={() => s.setDays(settings.days + 1)}>
                  +
                </button>
              </div>
            </div>
            <div>
              <label className="lbl" htmlFor="set-date">
                Starting
              </label>
              <input
                id="set-date"
                type="date"
                value={settings.startDate}
                onChange={(e) => e.target.value && s.setStartDate(e.target.value)}
              />
            </div>
          </div>
          <div className="field">
            <div>
              <label className="lbl" htmlFor="set-start">
                Leave the stay at
              </label>
              <input
                id="set-start"
                type="time"
                value={fmtTime(settings.leaveTime)}
                onChange={(e) => {
                  const m = parseTime(e.target.value);
                  if (m === null) return;
                  setNote(fitWindow(m, settings.backBy).note);
                  s.setLeaveTime(m);
                }}
              />
            </div>
            <div>
              <label className="lbl" htmlFor="set-end">
                Be back by
              </label>
              <input
                id="set-end"
                type="time"
                value={fmtTime(settings.backBy)}
                onChange={(e) => {
                  const m = parseTime(e.target.value);
                  if (m === null) return;
                  setNote(fitWindow(settings.leaveTime, m).note);
                  s.setBackBy(m);
                }}
              />
              <div className="mute" style={{ fontSize: 12, minHeight: 18 }} data-testid="backby-note" aria-live="polite">
                {settings.backBy >= 1440 && <span className="tag">next day</span>}{' '}
                {note === 'min' && 'The day is at least 1 hour long.'}
                {note === 'next-day' && 'Earlier than leaving, so this is the next day.'}
              </div>
            </div>
          </div>
          <label className="lbl" htmlFor="set-walk">
            Walking limit
          </label>
          <div className="rowb">
            <span>
              Walk up to <span className="big serif" data-testid="walk-out">{settings.walkLimitMin}</span> min, drive beyond
            </span>
          </div>
          <input
            id="set-walk"
            type="range"
            min={5}
            max={60}
            step={5}
            value={settings.walkLimitMin}
            aria-valuetext={`${settings.walkLimitMin} minutes`}
            onChange={(e) => s.setWalkLimit(Number(e.target.value))}
          />
          <div className="mute" style={{ fontSize: 12 }}>
            The dotted ring on the map is this distance from your stay.
          </div>
          <div className="lbl" id="lbl-pace">
            Pace
          </div>
          <div className="seg" role="group" aria-labelledby="lbl-pace">
            {PACES.map(([k, label]) => (
              <button key={k} type="button" className={settings.pace === k ? 'on' : ''} aria-pressed={settings.pace === k} onClick={() => s.setPace(k)}>
                {label}
              </button>
            ))}
          </div>
          <div className="lbl">
            <span id="lbl-stays">Where you sleep</span>
            <button
              type="button"
              id="add-stay"
              disabled={!canAddStay}
              aria-pressed={pick?.index === null}
              title={canAddStay ? undefined : 'Extra stays need a trip of at least 3 days'}
              onClick={() => (pick?.index === null ? s.cancelPick() : s.startPick(null))}
            >
              + Add a stay
            </button>
          </div>
          <div role="list" aria-labelledby="lbl-stays">
            {stays.map((st, i) => (
              <div className="stayc" role="listitem" key={st.id} data-testid="stay-row">
                <div className="pin stay">{stays.length > 1 ? i + 1 : 'H'}</div>
                <div style={{ minWidth: 0 }}>
                  <div className="pn" dir="auto">{st.name}</div>
                  <div className="ps">
                    {i === 0 ? (
                      'From day 1'
                    ) : (
                      <span className="mini">
                        From night
                        <button
                          type="button"
                          aria-label={`Start stay ${i + 1} one night earlier`}
                          disabled={st.fromNight <= 1}
                          onClick={() => s.setStayFromNight(i, st.fromNight - 1)}
                        >
                          −
                        </button>
                        <b data-testid="from-night">{st.fromNight + 1}</b>
                        <button
                          type="button"
                          aria-label={`Start stay ${i + 1} one night later`}
                          disabled={st.fromNight >= lastNight}
                          onClick={() => s.setStayFromNight(i, st.fromNight + 1)}
                        >
                          +
                        </button>
                      </span>
                    )}{' '}
                    · {stayCities[i] ?? ''}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="link"
                    aria-pressed={pick?.index === i}
                    aria-label={`Move stay ${i + 1}: ${st.name}`}
                    onClick={() => (pick?.index === i ? s.confirmPick() : s.startPick(i))}
                  >
                    Move
                  </button>
                  {i > 0 && (
                    <button type="button" className="link" aria-label={`Remove stay ${i + 1}: ${st.name}`} onClick={() => {
                        s.removeStay(i);
                        // the row is gone: focus the previous stay's Move button
                        requestAnimationFrame(() => (document.querySelectorAll('[data-testid=stay-row]')[i - 1]?.querySelector<HTMLElement>('.link') ?? document.getElementById('add-stay'))?.focus());
                      }}>
                      Remove
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
          <select
            id="stay-at-place"
            className="sel"
            aria-label="Use a saved place as your stay"
            value=""
            onChange={(e) => {
              if (e.target.value) s.stayHere(e.target.value);
            }}
          >
            <option value="">Use a saved place as your stay…</option>
            {scope
              .filter((p) => p.coords)
              .slice(0, 400)
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
          <div className="mute" style={{ fontSize: 12 }}>
            Drag the dark square on the map, pick any pin and choose “Stay here”, or use the list above.
            {!canAddStay && ' Extra stays need a trip of at least 3 days.'}
          </div>
          <div className="sr-only" role="status" aria-live="polite" data-testid="stay-announce">
            {s.announce}
          </div>
          <div className="lbl">Extras</div>
          <div className="rowb" style={{ padding: '6px 0' }}>
            <span id="lbl-meals">
              <b style={{ fontWeight: 600 }}>Meal breaks</b>
              <div className="ps">Hold time for lunch and dinner</div>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.mealBreaks}
              aria-labelledby="lbl-meals"
              className={`tog ${settings.mealBreaks ? 'on' : ''}`}
              onClick={() => s.setMealBreaks(!settings.mealBreaks)}
            />
          </div>
          <div className="rowb" style={{ padding: '6px 0' }}>
            <span>
              <label htmlFor="set-budget" style={{ fontWeight: 600 }}>
                Transport budget
              </label>
              <div className="ps">Taxis and rides for the whole trip</div>
            </span>
            <span style={{ width: 110, display: 'flex', alignItems: 'center', gap: 6 }}>
              {symbol}
              <input
                id="set-budget"
                type="number"
                min={0}
                step={10}
                value={settings.transportBudget ?? ''}
                onChange={(e) => s.setBudget(e.target.value === '' ? null : Math.max(0, Number(e.target.value)))}
              />
            </span>
          </div>
          {taxiCc.length > 1 && (
            <div className="mute" style={{ fontSize: 12 }} data-testid="taxi-countries">
              Taxi estimates use local rates per country ({taxiCc.join(', ')})
            </div>
          )}
          <Live />
        </div>
        <div className="pfoot">
          <button type="button" className="btn" onClick={() => s.setStep('plan')}>
            See the day-by-day plan →
          </button>
        </div>
      </section>
    </div>
  );
}
