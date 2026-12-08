import { STEPS, useStore } from '../state/store';
import { anyCountry, selectScope } from '../state/selectors';
import { useMemo } from 'react';
import { TripMenu } from './TripMenu';

export function TopBar() {
  const { step, places, countries, cities, cats, pinMode, theme, setStep, setPinMode, setTheme } = useStore();
  const has = places.length > 0;
  const ready = useMemo(
    () => anyCountry({ countries }) && selectScope({ places, countries, cities, cats }).length > 0,
    [places, countries, cities, cats],
  );
  const enabled = (k: string): boolean => k === 'import' || (k === 'explore' ? has : ready);
  return (
    <div id="top">
      <div className="brand">
        Detour<small>your starred places, planned</small>
      </div>
      <nav className="steps" aria-label="Steps">
        {STEPS.map(({ key, label }, i) => (
          <button
            key={key}
            type="button"
            className={step === key ? 'on' : ''}
            disabled={!enabled(key)}
            aria-current={step === key ? 'step' : undefined}
            onClick={() => setStep(key)}
          >
            <i>{`0${i + 1}`}</i>
            {label}
          </button>
        ))}
      </nav>
      {has && <TripMenu />}
      {has && (
        <button
          type="button"
          className="tbtn"
          title="Show type icons or numbers on map pins"
          onClick={() => setPinMode(pinMode === 'icons' ? 'numbers' : 'icons')}
        >
          Pins: {pinMode === 'icons' ? 'icons' : 'numbers'}
        </button>
      )}
      <button type="button" className="tbtn" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
        {theme === 'dark' ? 'Light' : 'Dark'} mode
      </button>
    </div>
  );
}
