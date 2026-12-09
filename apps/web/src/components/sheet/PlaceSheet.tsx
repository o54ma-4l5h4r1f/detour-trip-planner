import { useEffect, useRef, useState } from 'react';
import type { PlacesCapabilities } from '@detour/providers';
import { fmtDur } from '../../engine';
import { CategoryIcon } from '../CategoryIcon';
import { dayColour } from '../../lib/constants';
import { safeHttpUrl } from '../../lib/safeUrl';
import { useLookupsAllowed } from '../../services/lookupGate';
import { creditLine } from '../../services/photos';
import { useStore } from '../../state/store';
import { ListBadges, PlaceNote } from '../ListsFilter';
import { AerialPin, photoClass, photoImgStyle } from '../PhotoBits';
import { resolvePhotos, type PhotoInfo } from '../../services/places';
import type { Fits } from '../../screens/discover/fits';
import { legText, type LegInfo } from '../../screens/discover/legs';
import { hoursTable, hoursTag, popularityBand, POPULARITY_NOTE } from '../../screens/discover/model';
import { priceLabel, safeUrl, typeLabel, wikipediaUrl, type SheetData } from './sheetModel';

export interface SheetProps {
  data: SheetData;
  caps: PlacesCapabilities;
  fits: Fits;
  /** Weekday (0 = Sunday) the hours tag is for: the trip's first day. */
  weekday: number;
  /** Days in the plan, and the place's current one (-1 = not scheduled, null = no plan). */
  days: number;
  day: number | null;
  onClose(): void;
  onAdd(): void;
  onRemove(): void;
  onMust(): void;
  onMove(day: number): void;
}

const LegFact = ({ l }: { l: LegInfo }) => (
  <b title={l.real ? 'Road time from the routing service' : 'Estimated from the straight-line distance'}>{legText(l)}</b>
);

function Gallery({ data }: { data: SheetData }) {
  const [photos, setPhotos] = useState<PhotoInfo[]>([]);
  const [active, setActive] = useState(0);
  const [failed, setFailed] = useState<Set<string>>(new Set());
  // a saved place's photos are a lookup too: not while lookups are off
  const lookups = useLookupsAllowed();
  const aerialOn = useStore((st) => st.aerialViews);
  const blocked = data.saved && !lookups && !aerialOn;
  useEffect(() => {
    let live = true;
    setPhotos([]);
    if (blocked) return undefined;
    setActive(0);
    setFailed(new Set());
    void resolvePhotos(data.photo, 800, { all: true, byDetails: data.photoByDetails, saved: data.saved, google: true }).then((p) => live && setPhotos(p));
    return () => {
      live = false;
    };
  }, [data.id, blocked, aerialOn]);
  const ok = photos.filter((p) => !failed.has(p.url) && safeHttpUrl(p.url));
  const hero = ok[Math.min(active, ok.length - 1)];
  const others = ok.map((p, i) => ({ p, i })).filter((x) => x.p !== hero);
  // real photos first; photos taken near the place are listed apart, under their own subheading (never mixed silently)
  const realOthers = others.filter((x) => !x.p.kind);
  const nearOthers = others.filter((x) => x.p.kind === 'nearby');
  const tiles = realOthers.slice(0, 3);
  const nearTiles = nearOthers.slice(0, 3);
  const more = realOthers.length - tiles.length;
  const bad = (url: string): void => setFailed((s) => new Set(s).add(url));
  return (
    <>
      <div className="ph hero" data-testid="sheet-hero" data-photo={hero ? 'yes' : 'no'}>
        {hero ? <img className={photoClass(hero)} src={safeHttpUrl(hero.url)} alt="" draggable={false} style={photoImgStyle(hero)} onError={() => bad(hero.url)} /> : <CategoryIcon category={data.category} size={26} />}
        {hero && <AerialPin meta={hero} />}
        {hero?.kind === 'nearby' && <span className="plab" data-testid="photo-label">Photo taken near this place</span>}
        {hero?.kind === 'aerial' && <span className="plab" data-testid="photo-label">Aerial view</span>}
        {hero?.google && (
          <span className="credit" data-testid="google-photo-credit">
            Photo:{' '}
            {(hero.authors ?? []).slice(0, 2).map((a, i) => {
              const href = safeHttpUrl(a.uri);
              return (
                <span key={i}>
                  {i > 0 && ', '}
                  {href ? (
                    <a href={href} target="_blank" rel="noopener noreferrer">
                      {a.name || 'author'}
                    </a>
                  ) : (
                    a.name || 'author'
                  )}
                </span>
              );
            })}{' '}
            · Google
          </span>
        )}
        {!hero?.google && hero && (safeHttpUrl(hero.credit) || hero.author || hero.kind) && (
          <a className="credit" href={safeHttpUrl(hero.credit) ?? undefined} target="_blank" rel="noopener noreferrer">
            {hero.kind === 'aerial' ? 'Imagery' : 'Photo'}: {hero.source || hero.author ? creditLine(hero) : 'Wikimedia Commons'}
          </a>
        )}
      </div>
      <div style={{ padding: '14px 22px 0' }}>
        {tiles.length > 0 && (
          <div className="gal" style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
            {tiles.map(({ p, i }, n) => (
              <button type="button" key={p.url} className="ph th" style={{ flex: 1, height: 54 }} aria-label={`Show photo ${i + 1}`} onClick={() => setActive(ok.indexOf(p))}>
                <img src={safeHttpUrl(p.url)} alt="" draggable={false} onError={() => bad(p.url)} />
                {n === tiles.length - 1 && more > 0 && <span className="more">+{more}</span>}
              </button>
            ))}
          </div>
        )}
        {nearTiles.length > 0 && (
          <>
            <div className="nbyh" data-testid="nearby-heading">Nearby</div>
            <div className="gal" style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
              {nearTiles.map(({ p, i }) => (
                <button type="button" key={p.url} className="ph th" style={{ flex: 1, height: 54 }} aria-label={`Show nearby photo ${i + 1}`} title="Photo taken near this place" onClick={() => setActive(ok.indexOf(p))}>
                  <img src={safeHttpUrl(p.url)} alt="" draggable={false} onError={() => bad(p.url)} />
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </>
  );
}

function PopularTimes({ times, weekday }: { times: number[][]; weekday: number }) {
  const row = times[weekday] ?? times[0] ?? [];
  const hrs = Array.from({ length: 14 }, (_, i) => 8 + i);
  const vals = hrs.map((h) => row[h] ?? 0);
  const max = Math.max(...vals, 1);
  const pk = hrs[vals.indexOf(max)] ?? 12;
  return (
    <>
      <div className="lbl">
        Popular times <span style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 500 }}>busiest around {pk}:00</span>
      </div>
      <div className="pt">
        {hrs.map((h, i) => (
          <i key={h} className={h === pk ? 'pk' : ''} style={{ height: `${Math.max(8, ((vals[i] ?? 0) / max) * 100)}%` }} />
        ))}
      </div>
      <div className="rowb mono mute" style={{ fontSize: 10, marginTop: 3 }}>
        <span>08</span>
        <span>12</span>
        <span>16</span>
        <span>21</span>
      </div>
    </>
  );
}

function ratingLine(d: SheetData, caps: PlacesCapabilities) {
  const band = popularityBand(d.popularity ?? undefined);
  return (
    <div className="ps" style={{ whiteSpace: 'normal', fontSize: 13 }} data-testid="sheet-meta">
      {caps.ratings && d.rating !== null ? (
        <>
          <b className="rate">{d.rating.toFixed(1)} ★</b>
          {d.ratingCount !== null && <> ({d.ratingCount.toLocaleString()} ratings)</>}{' '}
          <span className="mute" title="Rating, price and hours: Google Maps">
            · Google
          </span>{' '}
          ·{' '}
        </>
      ) : (
        d.popularity !== null &&
        band && (
          <>
            <b className="rate" title={POPULARITY_NOTE}>
              {band}
            </b>{' '}
            <span title={POPULARITY_NOTE}>(popularity {d.popularity}/100)</span> ·{' '}
          </>
        )
      )}
      {typeLabel(d.category)}
      {caps.price && d.priceLevel !== null ? ` · ${priceLabel(d.priceLevel)}` : ''}
      {d.fromList ? ' · from your saved list' : ''}
    </div>
  );
}

export function PlaceSheet(p: SheetProps) {
  const { data: d, caps, fits } = p;
  const root = useRef<HTMLDivElement>(null);
  const [allHours, setAllHours] = useState(false);
  // focus moves into the sheet when it opens or shows another place
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
    setAllHours(false);
  }, [d.id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented) p.onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [p.onClose]);

  const site = safeUrl(d.website);
  const wiki = safeHttpUrl(wikipediaUrl(d.wikipedia)) ?? null;
  const mapsHref = safeHttpUrl(d.mapsUrl);
  const ph = d.popularTimes && caps.popularTimes;
  return (
    <div id="sheet" style={{ display: 'flex' }} role="dialog" aria-modal="false" aria-labelledby="sheet-title" ref={root} tabIndex={-1}>
      <div className="card" style={{ maxHeight: '100%', position: 'relative' }}>
        <button type="button" className="x" style={{ zIndex: 2 }} aria-label="Close" onClick={p.onClose}>
          ×
        </button>
        <div className="pbody" style={{ padding: '0 0 18px' }}>
          <Gallery data={d} />
          <div style={{ padding: '0 22px' }}>
            <h2 className="serif" id="sheet-title" dir="auto" style={{ fontSize: 30, lineHeight: 1.05, margin: '0 0 6px', fontWeight: 400 }}>
              {d.name}
            </h2>
            {ratingLine(d, caps)}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '10px 0 4px' }}>
              <span className="tag">{hoursTag(d.hours, p.weekday)}</span>
              <span className="tag">Typical visit {fmtDur(d.visitMinutes)}</span>
              {d.indoor && <span className="tag">Indoor</span>}
              {d.mustSee && <span className="tag x">Must-see</span>}
            </div>
            <ListBadges place={d} max={6} />
            <PlaceNote note={d.note} />
            {d.saved && (
              <div className="chips" style={{ padding: '6px 0 0' }}>
                <button type="button" className={`chip ${d.mustSee ? 'on' : ''}`} aria-pressed={d.mustSee} onClick={p.onMust}>
                  ★ Must-see
                </button>
                {d.added && (
                  <button type="button" className="chip" onClick={p.onRemove}>
                    Remove from trip
                  </button>
                )}
              </div>
            )}
            <div className="lbl">How it fits your trip</div>
            {fits.fromStay && (
              <div className="fact">
                <span>From your stay</span>
                <LegFact l={fits.fromStay} />
              </div>
            )}
            {fits.nearest && (
              <div className="fact">
                <span>Nearest saved place</span>
                <b>
                  <span dir="auto">{fits.nearest.place.name}</span> · <span className="nowrap">{legText(fits.nearest.leg)}</span>
                </b>
              </div>
            )}
            {fits.closestDay && (
              <div className="fact">
                <span>Closest to</span>
                <b>
                  <i className="dd" style={{ background: dayColour(fits.closestDay.day) }} />
                  Day {fits.closestDay.day + 1} route
                </b>
              </div>
            )}
            {ph && <PopularTimes times={d.popularTimes!} weekday={p.weekday} />}
            {d.hours && (
              <>
                <div className="lbl">
                  Opening hours
                  <button type="button" className="link" aria-expanded={allHours} onClick={() => setAllHours((v) => !v)}>
                    {allHours ? 'Hide ↑' : 'Weekly hours ↓'}
                  </button>
                </div>
                {allHours &&
                  hoursTable(d.hours).map((r) => (
                    <div className="fact" key={r.day}>
                      <span>{r.day}</span>
                      <b>{r.text}</b>
                    </div>
                  ))}
              </>
            )}
            {d.address && (
              <>
                <div className="lbl">Address</div>
                <div className="ps" dir="auto" style={{ whiteSpace: 'normal' }}>
                  {d.address}
                </div>
              </>
            )}
            {(site || wiki) && (
              <>
                <div className="lbl">Links</div>
                <div className="ps" style={{ whiteSpace: 'normal', display: 'flex', gap: 14 }}>
                  {site && (
                    <a className="link" href={site} target="_blank" rel="noopener noreferrer">
                      Website ↗
                    </a>
                  )}
                  {wiki && (
                    <a className="link" href={wiki} target="_blank" rel="noopener noreferrer">
                      Wikipedia ↗
                    </a>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
        <div className="pfoot">
          {!d.saved ? (
            <button type="button" className="btn" onClick={p.onAdd}>
              + Add to trip
            </button>
          ) : (
            p.day !== null && (
              <select className="sel" aria-label="Schedule on" value={p.day} onChange={(e) => p.onMove(Number(e.target.value))}>
                {Array.from({ length: p.days }, (_, i) => (
                  <option key={i} value={i}>
                    Day {i + 1}
                  </option>
                ))}
                <option value={-1}>Not scheduled</option>
              </select>
            )
          )}
          {mapsHref && (
            <a className="btn ghost" href={mapsHref} target="_blank" rel="noopener noreferrer">
              Google Maps ↗
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
