import { useIsPhone } from '../../lib/phone';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CATEGORY_LABEL, type LatLng } from '@detour/shared';
import { CategoryIcon } from '../../components/CategoryIcon';
import { PlaceSheet } from '../../components/sheet/PlaceSheet';
import { sheetFromCandidate, sheetFromSaved, priceLabel, wikipediaUrl } from '../../components/sheet/sheetModel';
import { safeHttpUrl } from '../../lib/safeUrl';
import { DiscoverLayer } from '../../map/discoverLayer';
import { onMap } from '../../map/mapRegistry';
import { lookupsAllowedFor } from '../../services/lookupGate';
import { AerialPin, photoClass, photoImgStyle } from '../../components/PhotoBits';
import { getPlaces, resolvePhotos, type PhotoInfo, seedOfCandidate, usePlacesCaps } from '../../services/places';
import { selectScope } from '../../state/selectors';
import { useStore } from '../../state/store';
import { stayCity } from '../../state/tripSlice';
import { planDayOf } from '../../state/tripSelectors';
import { engineLeg } from './engineLeg';
import { fitsYourTrip } from './fits';
import { DEFAULT_FILTERS, DIST_MAX, DIST_MIN, DISCOVER_TYPES } from './filters';
import { googleSession, useGoogle } from '../../services/google/session';
import { NEARBY_GROUPS } from '@detour/providers';
import { appFetcher, useElapsed, useSeen } from './hooks';
import { legInfo, legText } from './legs';
import {
  annotate,
  applyFilters,
  cleanCandidates,
  effectiveSort,
  MAX_QUERY_KM,
  placeFromCandidate,
  popularityBand,
  POPULARITY_NOTE,
  radiusBucket,
  resultsHeading,
  sortOptions,
  sourceLine,
  stayContext,
  weekdayOf,
  type Row,
} from './model';

function Thumb({ row }: { row: Row }) {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useSeen(ref);
  const [info, setInfo] = useState<PhotoInfo | null>(null);
  const url = info?.url ?? null;
  const [bad, setBad] = useState(false);
  // a saved place shown in Discover is a saved-place lookup: gated
  const blocked = useStore((s) => !!row.saved && !lookupsAllowedFor(s.lookups) && !s.aerialViews);
  const aerialOn = useStore((s) => s.aerialViews);
  useEffect(() => {
    if (!seen || blocked) return;
    let live = true;
    void resolvePhotos(seedOfCandidate(row.d), 120, { saved: !!row.saved }).then((p) => live && setInfo(p[0] ?? null));
    return () => {
      live = false;
    };
  }, [seen, row.id, blocked, aerialOn]);
  return (
    <div className="ph th" ref={ref} data-photo={url && !bad ? 'yes' : 'no'}>
      <CategoryIcon category={row.d.category} size={20} />
      {!blocked && safeHttpUrl(url) && !bad && <img className={photoClass(info)} src={safeHttpUrl(url)} alt="" loading="lazy" draggable={false} style={photoImgStyle(info)} {...(info?.kind ? { title: info.kind === 'aerial' ? 'Aerial view of the spot' : 'Photo taken near this place' } : {})} onError={() => setBad(true)} />}
      {!blocked && safeHttpUrl(url) && !bad && <AerialPin meta={info} />}
    </div>
  );
}

const Skeleton = () => (
  <div aria-hidden="true" data-testid="discover-skeleton">
    {[0, 1, 2, 3, 4].map((i) => (
      <div className="rc sk" key={i}>
        <div className="ph th" />
        <div style={{ minWidth: 0 }}>
          <div className="bar" style={{ width: `${70 - i * 6}%` }} />
          <div className="bar s" style={{ width: '45%' }} />
          <div className="bar s" style={{ width: '60%' }} />
        </div>
        <span />
      </div>
    ))}
  </div>
);

export function DiscoverScreen() {
  const caps = usePlacesCaps();
  const g = useGoogle();
  const f = useStore((s) => s.discover);
  const setDiscover = useStore((s) => s.setDiscover);
  const places = useStore((s) => s.places);
  const stays = useStore((s) => s.stays);
  const countries = useStore((s) => s.countries);
  const cities = useStore((s) => s.cities);
  const cats = useStore((s) => s.cats);
  const plan = useStore((s) => s.plan);
  const assignments = useStore((s) => s.assignments);
  const walkLimit = useStore((s) => s.settings.walkLimitMin);
  const startDate = useStore((s) => s.settings.startDate);
  const sel = useStore((s) => s.discoverSel);
  const hotId = useStore((s) => s.hotId);
  const theme = useStore((s) => s.theme);
  const setStep = useStore((s) => s.setStep);
  const phone = useIsPhone();
  const [fOpen, setFOpen] = useState(false);

  const stay = stays[0];
  const center: LatLng | null = stay?.coords ?? null;
  const scope = useMemo(() => selectScope({ places, countries, cities, cats }), [places, countries, cities, cats]);
  const city = stay ? stayCity(stay, places) : undefined;

  // ───── data ─────
  const fetcher = appFetcher();
  const snap = useSyncExternalStore(fetcher.subscribe, fetcher.getSnapshot);
  const bucket = radiusBucket(f.dist);
  const seenEpoch = useRef(g.epoch);
  useEffect(() => {
    if (!center) return undefined;
    let live = true;
    if (seenEpoch.current !== g.epoch) {
      seenEpoch.current = g.epoch;
      fetcher.reset(); // Google came or went: the cached lists are from the other provider
    }
    void (async () => {
      // the first Google search of the session is confirmed once ("Not now" = the usual public sources only)
      if (g.signedIn && !g.consent.search) await googleSession().ask('search', NEARBY_GROUPS.length);
      if (live) fetcher.request(center, bucket);
    })();
    return () => {
      live = false;
    };
  }, [center?.lat, center?.lng, bucket, g.epoch, g.signedIn]);
  const elapsed = useElapsed(snap.status === 'loading' ? snap.startedAt : null);
  // leaving Discover stops the sources that are still answering (what they already returned stays cached)
  useEffect(() => () => fetcher.cancel(), [fetcher]);

  const base = useMemo(() => cleanCandidates(snap.items), [snap.items]);
  const streaming = typeof (getPlaces() as { nearbyStream?: unknown }).nearbyStream === 'function';
  const line =
    snap.sources.length > 0
      ? sourceLine(snap.sources, snap.status !== 'loading', base.length, { everydayCoverage: snap.everydayCoverage })
      : streaming && snap.status === 'loading'
        ? ({ tone: 'loading', text: 'Searching Wikipedia, Wikidata and OpenStreetMap…', retry: false } as const)
        : null;
  const allRows = useMemo(() => (center ? annotate(base, places, center) : []), [base, places, center?.lat, center?.lng]);
  const rows = useMemo(
    () => (center ? applyFilters(allRows, f, { caps, center, scope }) : []),
    [allRows, f, caps, center?.lat, center?.lng, scope],
  );

  // places in range with the default filters: what "Clear filters" brings back
  const inRange = useMemo(
    () => (center ? applyFilters(allRows, { ...DEFAULT_FILTERS, dist: f.dist, sort: f.sort }, { caps, center, scope }).length : 0),
    [allRows, f.dist, f.sort, caps, center?.lat, center?.lng, scope],
  );
  const clearFilters = (): void => setDiscover({ ...DEFAULT_FILTERS, dist: f.dist, sort: f.sort, more: f.more });

  // ───── selection and sheet ─────
  const invoker = useRef<HTMLElement | null>(null);
  const select = useCallback((id: string) => {
    const a = document.activeElement as HTMLElement | null;
    // only a list row counts as the invoker (a map pin click leaves focus on whatever was focused before)
    invoker.current = a && a.closest('#panel .rc') ? a : null;
    useStore.getState().selectDiscover(id);
  }, []);
  const selRow = sel ? allRows.find((r) => r.id === sel) : undefined;
  const selPlace = sel ? (places.find((p) => p.id === sel) ?? selRow?.saved ?? null) : null;
  const data = useMemo(() => {
    if (selPlace?.coords) return sheetFromSaved({ ...selPlace, coords: selPlace.coords }, selRow?.d);
    if (selRow) return sheetFromCandidate({ ...selRow.d, coords: selRow.coords });
    return null;
  }, [selPlace, selRow]);
  const close = useCallback(() => {
    // where focus goes back to: the element that opened the sheet, else the place's row in the list
    const row = document.querySelector<HTMLElement>('#panel .rc .pn[data-sel="true"]');
    const el = invoker.current;
    invoker.current = null;
    useStore.getState().selectDiscover(null);
    requestAnimationFrame(() => {
      const target = el?.isConnected ? el : row?.isConnected ? row : document.getElementById('dq');
      target?.focus();
    });
  }, []);

  // ───── map ─────
  const layer = useRef<DiscoverLayer | null>(null);
  const [mapEpoch, setMapEpoch] = useState(0);
  useEffect(() => {
    const off = onMap((m) => {
      layer.current?.destroy();
      layer.current = m ? new DiscoverLayer(m, { onSelect: (id) => select(id) }) : null;
      setMapEpoch((n) => n + 1);
    });
    return () => {
      off();
      layer.current?.destroy();
      layer.current = null;
    };
  }, [select]);
  const dots = useMemo(() => places.filter((p) => p.coords && (p.source === 'discover' || scope.some((x) => x.id === p.id))), [places, scope]);
  const pills = useMemo(() => rows.filter((r) => !r.saved), [rows]);
  useEffect(() => {
    if (!center || !layer.current) return;
    layer.current.update({ stay: center, radiusKm: f.dist, saved: dots, rows: pills, ratings: caps.ratings, selId: sel, hotId });
  }, [mapEpoch, center?.lat, center?.lng, f.dist, dots, pills, caps.ratings, sel, hotId, theme]);
  const refit = useCallback(() => {
    if (center) layer.current?.fit(center, Math.min(f.dist, MAX_QUERY_KM + 2));
  }, [center?.lat, center?.lng, f.dist]);
  useEffect(() => {
    const t = setTimeout(refit, 80);
    return () => clearTimeout(t);
  }, [mapEpoch, center?.lat, center?.lng]);
  // pan so the chosen pin sits between the panel and the sheet
  useEffect(() => {
    const at = selPlace?.coords ?? selRow?.coords;
    if (!sel || !at) return;
    const id = requestAnimationFrame(() => layer.current?.panToCentre(at));
    return () => cancelAnimationFrame(id);
  }, [sel]);
  useEffect(
    () => () => {
      useStore.getState().setHot(null);
      useStore.getState().selectDiscover(null);
    },
    [],
  );

  // ───── actions ─────
  const add = (r: Row): void => {
    if (!stay) return;
    useStore.getState().addDiscovered(placeFromCandidate(r.d, stayContext(stay, places)));
  };
  const remove = (id: string): void => useStore.getState().removeDiscovered(id);

  const sheetFits = useMemo(
    () =>
      data && sel
        ? fitsYourTrip({ id: data.id, at: data.coords, stays, scope, places, assignments, walkLimitMin: walkLimit, leg: engineLeg })
        : null,
    [data, sel, stays, scope, places, assignments, walkLimit],
  );
  const sheetDay = data ? (plan ? (planDayOf(plan, data.id) ?? -1) : null) : null;

  const seg = (opts: Array<[string | number, string]>, cur: string | number, onPick: (v: string | number) => void, label: string) => (
    <div className="seg" role="group" aria-label={label}>
      {opts.map(([v, l]) => (
        <button type="button" key={v} className={String(cur) === String(v) ? 'on' : ''} aria-pressed={String(cur) === String(v)} onClick={() => onPick(v)}>
          {l}
        </button>
      ))}
    </div>
  );
  const tog = (k: 'near' | 'late' | 'indoor' | 'hideAdded', label: string, title?: string) => (
    <button type="button" className={`chip ${f[k] ? 'on' : ''}`} aria-pressed={f[k]} title={title} onClick={() => setDiscover({ [k]: !f[k] })}>
      {label}
    </button>
  );
  const sort = effectiveSort(caps, f.sort);
  const loading = snap.status === 'loading';
  const idle = snap.status === 'idle';
  const n = rows.length;
  const heading = resultsHeading(n, inRange, loading);
  const moreLabel = ['ratings count', 'price', 'planning', 'sort'].filter((x) => (x === 'ratings count' ? caps.ratings : x === 'price' ? caps.price : true)).join(', ');

  return (
    <>
      <div id="panel">
        <section className="card" aria-label="Discover">
          <div className="phead">
            <h1>Find more to add</h1>
            <p dir="auto">
              Around {stay?.name ?? 'your stay'}
              {city ? ` · ${city}` : ''}. {phone ? 'Tap' : 'Click'} a place for details.
            </p>
            <p className="mute" style={{ fontSize: 12, margin: '6px 0 0' }} data-testid="discover-disclosure">
              Searching sends your stay’s coordinates to public map services (OpenStreetMap, Wikipedia, Wikimedia).{' '}
              <a href={'https://github.com/o54ma-4l5h4r1f/detour-trip-planner#privacy'} target="_blank" rel="noopener noreferrer">
                What is sent?
              </a>
            </p>
          </div>
          <div className="pbody">
            <div style={{ marginTop: 12 }}>
              <input
                type="text"
                id="dq"
                aria-label="Search by name or type"
                placeholder="Search by name or type"
                value={f.q}
                onChange={(e) => setDiscover({ q: e.target.value })}
              />
            </div>
            {phone && (
              <button type="button" className="filters-btn" aria-expanded={fOpen} aria-controls="dfilters" onClick={() => setFOpen(!fOpen)}>
                Filters
                <span aria-hidden="true">{fOpen ? '▴' : '▾'}</span>
              </button>
            )}
            <div id="dfilters" className="dfilters" hidden={phone && !fOpen}>
            <div className="lbl" id="lbl-type">
              Type
            </div>
            <div className="chips" style={{ paddingLeft: 0 }} role="group" aria-labelledby="lbl-type">
              {DISCOVER_TYPES.map((c) => (
                <button
                  type="button"
                  key={c}
                  className={`chip ${f.types[c] ? 'on' : ''}`}
                  aria-pressed={!!f.types[c]}
                  onClick={() => setDiscover({ types: { ...f.types, [c]: !f.types[c] } })}
                >
                  <CategoryIcon category={c} size={13} />
                  {CATEGORY_LABEL[c]}
                </button>
              ))}
            </div>
            <div className="field aligned">
              {caps.ratings ? (
                <div>
                  <div className="lbl" id="lbl-min">
                    Rating at least
                  </div>
                  <div>
                    <span className="big serif" data-out="minR">
                      {f.minR}
                    </span>{' '}
                    <span className="rate">★</span>
                  </div>
                  <input type="range" aria-labelledby="lbl-min" min={3} max={4.9} step={0.1} value={f.minR} onChange={(e) => setDiscover({ minR: Number(e.target.value) })} />
                </div>
              ) : (
                <div title={POPULARITY_NOTE}>
                  <div className="lbl" id="lbl-min">
                    Popularity at least
                  </div>
                  <div>
                    <span className="big serif" data-out="minPop">
                      {f.minPop}
                    </span>{' '}
                    <span className="rate">/ 100</span>
                  </div>
                  <input
                    type="range"
                    aria-labelledby="lbl-min"
                    aria-describedby="pop-note"
                    min={0}
                    max={90}
                    step={10}
                    value={f.minPop}
                    onChange={(e) => setDiscover({ minPop: Number(e.target.value) })}
                  />
                </div>
              )}
              <div>
                <div className="lbl" id="lbl-dist">
                  From your stay
                </div>
                <div>
                  <span className="big serif" data-out="dist">
                    {f.dist}
                  </span>{' '}
                  km or less
                </div>
                <input
                  type="range"
                  aria-labelledby="lbl-dist"
                  min={DIST_MIN}
                  max={DIST_MAX}
                  step={0.5}
                  value={f.dist}
                  onChange={(e) => setDiscover({ dist: Number(e.target.value) })}
                  onPointerUp={refit}
                  onKeyUp={refit}
                />
              </div>
            </div>
            {!caps.ratings && (
              <div className="ps" id="pop-note" style={{ whiteSpace: 'normal', marginTop: 6 }}>
                {POPULARITY_NOTE}
              </div>
            )}
            <div style={{ marginTop: 10 }}>
              <button type="button" className="link" aria-expanded={f.more} onClick={() => setDiscover({ more: !f.more })}>
                {f.more ? 'Fewer filters ↑' : `More filters — ${moreLabel} ↓`}
              </button>
            </div>
            <div style={{ display: f.more ? 'block' : 'none' }}>
              {caps.ratings && (
                <>
                  <div className="lbl">Number of ratings</div>
                  {seg([[0, 'Any'], [100, '100+'], [500, '500+'], [2000, '2,000+']], f.minN, (v) => setDiscover({ minN: Number(v) }), 'Number of ratings')}
                </>
              )}
              {caps.price && (
                <>
                  <div className="lbl">Price</div>
                  <div className="chips" style={{ paddingLeft: 0 }}>
                    {[0, 1, 2, 3, 4].map((p) => (
                      <button
                        type="button"
                        key={p}
                        className={`chip ${f.price[p] ? 'on' : ''}`}
                        aria-pressed={!!f.price[p]}
                        onClick={() => setDiscover({ price: { ...f.price, [p]: !f.price[p] } })}
                      >
                        {priceLabel(p)}
                      </button>
                    ))}
                  </div>
                </>
              )}
              <div className="lbl">Helpful for planning</div>
              <div className="chips" style={{ paddingLeft: 0 }}>
                {tog('near', '≤ 10 min walk from a saved place')}
                {tog('late', 'Open after 21:00', 'Open after 21:00 (known hours only)')}
                {tog('indoor', 'Indoor · rainy day')}
                {tog('hideAdded', 'Hide added')}
              </div>
              <div className="lbl">Sort by</div>
              {seg(sortOptions(caps), sort, (v) => setDiscover({ sort: v as typeof f.sort }), 'Sort by')}
            </div>

            </div>
            <div id="dres" aria-live="polite" aria-busy={loading}>
              <div className="lbl" data-testid="discover-count">
                {heading.text}
                {heading.filtered && (
                  <>
                    {' '}
                    <button type="button" className="link" onClick={clearFilters}>
                      Clear filters
                    </button>
                  </>
                )}
              </div>
              {loading && line && (
                <div className="dnote quiet" role="status" data-testid="discover-loading">
                  {line.text}
                  <span className="mono"> · {elapsed ?? 0} s</span>
                </div>
              )}
              {loading && !line && (
                <div className="dnote quiet" role="status" data-testid="discover-loading">
                  Searching public map data… this can take up to a minute
                  <span className="mono"> · {elapsed ?? 0} s</span>
                  {snap.total > 1 && snap.done > 0 && <span> · {snap.done} of {snap.total} categories</span>}
                  {snap.attempt > 0 && <span> · retry {snap.attempt} of 2</span>}
                  {(elapsed ?? 0) >= 60 && <span> · still trying, the service is slower than usual</span>}
                  {snap.partial && n > 0 && <span> · showing places found so far</span>}
                </div>
              )}
              {snap.status === 'ready' && line && line.tone === 'warn' && (
                <div className="dnote warn" role="status" data-testid="discover-missing">
                  <span className="dtxt">{line.text}</span>
                  <button type="button" className="add" onClick={() => fetcher.retry()}>
                    Retry
                  </button>
                </div>
              )}
              {snap.status === 'ready' && line && line.tone !== 'warn' && (
                <div className="dnote quiet mute" role="status" data-testid="discover-sources">
                  {line.text}
                </div>
              )}
              {snap.status === 'error' && (
                <div className="dnote warn" role="alert" data-testid="discover-error">
                  <span className="dtxt">{line ? `${line.text} Try again` : 'The public map data service is busy. Try again'}</span>
                  <button type="button" className="add" onClick={() => fetcher.retry()}>
                    Retry
                  </button>
                </div>
              )}
              {snap.status === 'ready' && snap.missing.length > 0 && (
                <div className="dnote warn" role="status" data-testid="discover-missing">
                  <span className="dtxt">
                    Some places could not be loaded ({[...new Set(snap.missing)].map((c) => CATEGORY_LABEL[c]).join(', ')}): the public map data service is busy.
                  </span>
                  <button type="button" className="add" onClick={() => fetcher.retry()}>
                    Retry
                  </button>
                </div>
              )}
              {(loading || idle) && n === 0 && <Skeleton />}
              {rows.map((r) => {
                const band = popularityBand(r.d.popularity);
                const savedHere = r.saved;
                const hot = savedHere?.id ?? r.id;
                const wikiHref = safeHttpUrl(wikipediaUrl(r.d.wikipedia));
                const stayLeg = center ? legInfo(engineLeg, center, r.coords, walkLimit) : null;
                return (
                  <div
                    className="rc"
                    key={r.id}
                    data-id={r.id}
                    onClick={() => select(savedHere?.id ?? r.id)}
                    onMouseEnter={() => useStore.getState().setHot(hot)}
                    onMouseLeave={() => useStore.getState().setHot(null)}
                  >
                    <Thumb row={r} />
                    <div style={{ minWidth: 0 }}>
                      <div
                        className="pn"
                        dir="auto"
                        role="button"
                        tabIndex={0}
                        data-sel={sel === (savedHere?.id ?? r.id)}
                        onFocus={() => useStore.getState().setHot(hot)}
                        onBlur={() => useStore.getState().setHot(null)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            select(savedHere?.id ?? r.id);
                          }
                        }}
                      >
                        {r.d.name}
                      </div>
                      <div className="ps">
                        {caps.ratings && r.d.rating !== null ? (
                          <>
                            <b className="rate">{r.d.rating.toFixed(1)} ★</b>
                            {r.d.ratingCount !== null && <> ({r.d.ratingCount.toLocaleString()})</>} ·{' '}
                          </>
                        ) : band ? (
                          <>
                            <b className="rate" title={POPULARITY_NOTE}>
                              {band}
                            </b>{' '}
                            ·{' '}
                          </>
                        ) : null}
                        {CATEGORY_LABEL[r.d.category]}
                        {caps.price && r.d.priceLevel !== null ? ` · ${priceLabel(r.d.priceLevel)}` : ''}
                      </div>
                      {stayLeg && (
                        <div className="ps" title={stayLeg.real ? 'Road time' : 'Estimated from the straight-line distance'}>
                          {legText(stayLeg)} from your stay
                          {wikiHref && (
                            <>
                              {' · '}
                              <a className="credit" href={wikiHref} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>
                                Wikipedia ↗
                              </a>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                    {!savedHere ? (
                      <button type="button" className="add" aria-label={`Add ${r.d.name}`} onClick={(e) => (e.stopPropagation(), add(r))}>
                        + Add
                      </button>
                    ) : savedHere.source === 'discover' ? (
                      <button type="button" className="add on" aria-label={`Remove ${r.d.name}`} onClick={(e) => (e.stopPropagation(), remove(savedHere.id))}>
                        Added ✓
                      </button>
                    ) : (
                      <button type="button" className="add on" disabled title="Already in your saved places">
                        Saved ✓
                      </button>
                    )}
                  </div>
                );
              })}
              {n === 0 && snap.status === 'ready' && (
                <p className="mute">
                  Nothing matches. Loosen the {caps.ratings ? 'rating, reviews' : 'popularity'} or distance.
                </p>
              )}
              {f.dist > MAX_QUERY_KM && (
                <p className="mute" style={{ fontSize: 12 }}>
                  The map data service answers up to {MAX_QUERY_KM} km around your stay.
                </p>
              )}
            </div>
            <div className="note">
              {caps.ratings ? (
                <>
                  <b>Ratings, prices, hours and photos from Google Maps.</b> Other places from Wikipedia, Wikidata and OpenStreetMap; photos also from Wikimedia Commons.
                </>
              ) : (
                <>
                  <b>Places from Wikipedia, Wikidata and OpenStreetMap.</b> Photos from Wikimedia Commons.
                </>
              )}
            </div>
          </div>
          <div className="pfoot">
            <button type="button" className="btn" onClick={() => setStep('setup')}>
              Continue to trip setup →
            </button>
          </div>
        </section>
      </div>
      {data && sheetFits && (
        <PlaceSheet
          data={data}
          caps={caps}
          fits={sheetFits}
          weekday={weekdayOf(startDate)}
          days={plan?.days.length ?? 0}
          day={sheetDay}
          onClose={close}
          onAdd={() => selRow && add(selRow)}
          onRemove={() => remove(data.id)}
          onMust={() => useStore.getState().toggleMustSee(data.id)}
          onMove={(d) => useStore.getState().movePlaceTo(data.id, d)}
        />
      )}
    </>
  );
}
