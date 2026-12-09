import { useMemo } from 'react';
import { useStore } from '../state/store';
import { anyCountry, cityKey, countByCity, countByCountry } from '../state/selectors';
import { regionName } from '../lib/regions';

export function CountryList() {
  const { places, countries, cities, toggleCountry, clearCountries, toggleCity, setCountryCities, setHoverCC, setHoverCity } =
    useStore();
  const by = useMemo(() => countByCountry(places), [places]);
  const max = by[0]?.[1] ?? 1;
  return (
    <>
      <div className="lbl">
        Countries{' '}
        {anyCountry({ countries }) && (
          <button type="button" onClick={clearCountries}>
            Clear
          </button>
        )}
      </div>
      <div role="group" aria-label="Countries">
        {by.map(([cc, n]) => {
          const on = !!countries[cc];
          const cityCounts = on ? countByCity(places, cc) : [];
          const allOn = cityCounts.every(([c]) => cities[cityKey(cc, c)]);
          return (
            <div key={cc}>
              <button
                type="button"
                className={`crow ${on ? 'on' : ''}`}
                aria-pressed={on}
                onClick={() => toggleCountry(cc)}
                onMouseEnter={() => setHoverCC(cc)}
                onMouseLeave={() => setHoverCC(null)}
                onFocus={() => setHoverCC(cc)}
                onBlur={() => setHoverCC(null)}
              >
                <span className="cc">{cc === '??' ? '—' : cc}</span>
                <span>
                  <b>{regionName(cc)}</b>
                  <div className="bar">
                    <i style={{ width: `${(n / max) * 100}%` }} />
                  </div>
                </span>
                <span className="mono mute">{n}</span>
              </button>
              {on && (
                <div className="chips" role="group" aria-label={`Cities in ${regionName(cc)}`}>
                  {cityCounts.map(([city, m]) => {
                    const k = cityKey(cc, city);
                    return (
                      <button
                        type="button"
                        key={k}
                        className={`chip ${cities[k] ? 'on' : ''}`}
                        aria-pressed={!!cities[k]}
                        onClick={() => toggleCity(k)}
                        onMouseEnter={() => setHoverCity({ cc, city })}
                        onMouseLeave={() => setHoverCity(null)}
                        onFocus={() => setHoverCity({ cc, city })}
                        onBlur={() => setHoverCity(null)}
                      >
                        <bdi dir="auto">{city}</bdi>
                        <span>{m}</span>
                      </button>
                    );
                  })}
                  {cityCounts.length > 1 && (
                    <button type="button" className="link" onClick={() => setCountryCities(cc, !allOn)}>
                      {allOn ? 'None' : 'All'}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
