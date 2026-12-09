import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { STEPS, useStore } from '../state/store';
import { anyCountry, selectScope } from '../state/selectors';
import { useIsPhone } from '../lib/phone';

const TripMenu = lazy(() => import('./TripMenu').then((m) => ({ default: m.TripMenu })));

const tripMenu = (
  <Suspense fallback={<span className="tbtn" aria-hidden="true">Trip ▾</span>}>
    <TripMenu />
  </Suspense>
);

export function TopBar() {
  const { step, places, countries, cities, cats, lists, pinMode, theme, setStep, setPinMode, setTheme } = useStore();
  const phone = useIsPhone();
  const has = places.length > 0;
  const ready = useMemo(
    () => anyCountry({ countries }) && selectScope({ places, countries, cities, cats, lists }).length > 0,
    [places, countries, cities, cats, lists],
  );
  const enabled = (k: string): boolean => k === 'import' || (k === 'explore' ? has : ready);
  if (phone) return <PhoneTop enabled={enabled} />;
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
      {has && tripMenu}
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

/**
 * Phone: brand, a compact step switcher (previous / current / next) and one overflow menu that holds the Trip menu, the
 * pin style and the theme. Same store actions as the wide bar.
 */
function PhoneTop({ enabled }: { enabled: (k: string) => boolean }) {
  const { step, places, pinMode, theme, setStep, setPinMode, setTheme } = useStore();
  const has = places.length > 0;
  const i = STEPS.findIndex((s) => s.key === step);
  const prev = [...STEPS.slice(0, i)].reverse().find((s) => enabled(s.key));
  const next = STEPS.slice(i + 1).find((s) => enabled(s.key));
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !document.querySelector('.tmenu')) {
        setOpen(false);
        btn.current?.focus();
      }
    };
    const onDown = (e: Event): void => {
      if (!menu.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [open]);
  const cur = STEPS[i] ?? STEPS[0]!;
  return (
    <div id="top" className="phone-top">
      <div className="brand">Detour</div>
      <nav className="steps phone" aria-label="Steps">
        <button type="button" aria-label={prev ? `Previous step: ${prev.label}` : 'Previous step'} disabled={!prev} onClick={() => prev && setStep(prev.key)}>
          ‹
        </button>
        <span className="cur" aria-current="step" data-testid="step-current">
          <i>{`0${i + 1}`}</i>
          {cur.label}
        </span>
        <button type="button" aria-label={next ? `Next step: ${next.label}` : 'Next step'} disabled={!next} onClick={() => next && setStep(next.key)}>
          ›
        </button>
      </nav>
      <button ref={btn} type="button" className="tbtn more" aria-label="More" aria-haspopup="true" aria-expanded={open} onClick={() => setOpen(!open)}>
        ⋯
      </button>
      {open && (
        <div ref={menu} id="more" className="card" role="group" aria-label="More">
          {has && tripMenu}
          {has && (
            <button type="button" className="tbtn" onClick={() => setPinMode(pinMode === 'icons' ? 'numbers' : 'icons')}>
              Pins: {pinMode === 'icons' ? 'icons' : 'numbers'}
            </button>
          )}
          <button type="button" className="tbtn" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
            {theme === 'dark' ? 'Light' : 'Dark'} mode
          </button>
        </div>
      )}
    </div>
  );
}
