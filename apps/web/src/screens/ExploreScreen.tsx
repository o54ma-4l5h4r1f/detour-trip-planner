import { useMemo, useState } from 'react';
import { useStore } from '../state/store';
import { useIsPhone } from '../lib/phone';
import { anyCountry, countByCountry, selectScope } from '../state/selectors';
import { CountryList } from '../components/CountryList';
import { TypeFilter } from '../components/TypeFilter';
import { PlaceList } from '../components/PlaceList';
import { UnresolvedNotice } from '../components/UnresolvedNotice';
import { EnrichStatus } from '../components/EnrichStatus';
import { LookupsNotice } from '../components/LookupsNotice';

export function ExploreScreen() {
  const { places, countries, cities, cats, setStep } = useStore();
  const [open, setOpen] = useState(true);
  const phone = useIsPhone();
  const nCountries = useMemo(() => countByCountry(places).length, [places]);
  const scope = useMemo(() => selectScope({ places, countries, cities, cats }), [places, countries, cities, cats]);
  const any = anyCountry({ countries });
  const ready = any && scope.length > 0;
  if (!open) {
    return (
      <button type="button" className="tbtn ptoggle" aria-expanded="false" onClick={() => setOpen(true)}>
        Show panel
      </button>
    );
  }
  return (
    <div id="panel">
      <section className="card" aria-label="Explore">
        <div className="phead">
          <h1>
            {places.length} places across {nCountries} {nCountries === 1 ? 'country' : 'countries'}
          </h1>
          <p>
            Pick where this trip goes. {phone ? 'Tap' : 'Hover'} a city to see it on the map.{' '}
            <button type="button" className="link hide" aria-expanded="true" onClick={() => setOpen(false)}>
              Hide panel
            </button>
          </p>
          <EnrichStatus />
        </div>
        <div className="pbody">
          <LookupsNotice />
          <CountryList />
          <TypeFilter />
          <PlaceList />
          <UnresolvedNotice />
        </div>
        <div className="pfoot">
          <button type="button" className="btn" disabled={!ready} onClick={() => setStep('discover')}>
            {ready ? `Plan a trip with ${scope.length} places →` : 'Select a country to start'}
          </button>
        </div>
        <div className="sr-only" role="status">
          {scope.length} places selected
        </div>
      </section>
    </div>
  );
}
