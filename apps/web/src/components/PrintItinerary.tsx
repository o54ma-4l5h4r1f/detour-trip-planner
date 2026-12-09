import { Fragment } from 'react';
import { useStore } from '../state/store';
import { itineraryOf } from '../lib/itinerary/select';
import { printWeather, usePrinting } from '../lib/itinerary/print';
import { linkLabel } from '../lib/itinerary/mapsLinks';
import { safeHttpUrl } from '../lib/safeUrl';
import type { ItRow } from '../lib/itinerary/model';

const shortUrl = (u: string): string => (u.length > 64 ? `${u.replace(/^https:\/\/(www\.)?/, '').slice(0, 56)}…` : u.replace(/^https:\/\/(www\.)?/, ''));

/**
 * The printable itinerary: black on white, no map (tiles do not print reliably), one clean list per day. Mounted only while
 * printing (see lib/itinerary/print.ts); `@media print` in styles/app.css shows it and hides the app.
 */
export function PrintItinerary() {
  const printing = usePrinting();
  if (!printing) return null;
  return <PrintBody />;
}

function Row({ r }: { r: ItRow }) {
  switch (r.kind) {
    case 'start':
    case 'end':
      return (
        <li className={`pd-row pd-stay ${r.kind}`}>
          <span className="pd-t">{r.timeText}</span>
          <span className="pd-c">
            <b>{r.kind === 'start' ? 'Leave' : 'Back at'} {r.name}</b>
          </span>
        </li>
      );
    case 'meal':
      return (
        <li className="pd-row pd-meal">
          <span className="pd-t">{r.timeText}</span>
          <span className="pd-c">
            {r.label} · {r.durationMin} min
          </span>
        </li>
      );
    case 'leg':
      return (
        <li className="pd-leg">
          <span className="pd-t" />
          <span className="pd-c">{r.text}{r.back ? ` to ${r.toName}` : ''}</span>
        </li>
      );
    case 'stop':
      return (
        <>
          {r.legText && (
            <li className="pd-leg">
              <span className="pd-t" />
              <span className="pd-c">{r.legText}</span>
            </li>
          )}
          <li className="pd-row pd-stop">
            <span className="pd-t">{r.arriveText}</span>
            <span className="pd-c">
              <b dir="auto">{r.name}</b>
              <span className="pd-sub">
                {' '}
                {[r.typeLabel, r.dwellText].filter(Boolean).join(' · ')}
              </span>
              {r.address && (
                <span className="pd-adr" dir="auto">
                  {r.address}
                </span>
              )}
              {r.warnings.map((w) => (
                <span key={w} className="pd-warn">
                  ! {w}
                </span>
              ))}
            </span>
          </li>
        </>
      );
  }
}

function PrintBody() {
  const plan = useStore((s) => s.plan);
  const places = useStore((s) => s.places);
  const stays = useStore((s) => s.stays);
  const settings = useStore((s) => s.settings);
  const it = itineraryOf({ plan, places, stays, settings }, printWeather());
  if (!it) return null;
  return (
    <div className="printdoc" data-testid="print-doc" lang="en">
      <header className="pd-head">
        <h1 className="serif">{it.title}</h1>
        <p className="pd-dates">
          {it.dateRange} · {it.days.length} day{it.days.length === 1 ? '' : 's'}
        </p>
      </header>
      {it.days.map((d) => (
        <section className="pd-day" key={d.index} data-testid="print-day">
          <h2 className="serif">
            Day {d.index + 1} <span>{d.dateLabel}</span>
          </h2>
          <p className="pd-meta">
            Leave {d.leaveText} · {d.moved ? 'check in' : 'back'} {d.backText}
            {d.weather ? ` · ${d.weather}` : ''}
            {d.moved ? ` · sleeps at ${d.endStay}` : ''}
            {d.stops.length > 0 ? ` · ${d.summary}` : ''}
          </p>
          {d.stops.length === 0 ? (
            <p className="pd-free">A free day.</p>
          ) : (
            <ol className="pd-tl">
              {d.rows.map((r, i) => (
                <Fragment key={i}>
                  <Row r={r} />
                </Fragment>
              ))}
            </ol>
          )}
          {d.links.map((l) => {
            const href = safeHttpUrl(l.url);
            return href ? (
              <p className="pd-map" key={l.part}>
                {l.parts > 1 ? `${linkLabel(l)}: ` : ''}
                <a href={href}>Open in Google Maps</a> <span className="pd-url">{shortUrl(href)}</span>
              </p>
            ) : null;
          })}
        </section>
      ))}
      {it.leftover.length > 0 && (
        <section className="pd-left" data-testid="print-leftover">
          <h2 className="serif">Didn’t fit</h2>
          <p>{it.leftover.map((p) => `${p.name} (${p.typeLabel})`).join(' · ')}</p>
        </section>
      )}
      <footer className="pd-foot">
        Made with Detour, a trip planner that runs in your browser: no account, nothing uploaded. Place data from Wikipedia, Wikidata and
        OpenStreetMap contributors (ODbL); routes from OSRM / Valhalla (FOSSGIS); weather from Open-Meteo.
      </footer>
    </div>
  );
}
