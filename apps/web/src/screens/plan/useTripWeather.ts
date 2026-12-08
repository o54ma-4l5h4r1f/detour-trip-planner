import { useEffect, useState } from 'react';
import type { DayWeather } from '../../engine';
import { getEngine } from '../../state/engine';
import { useStore } from '../../state/store';

/** Per-day weather of the trip (index = day); empty/null entries while loading or when the provider failed. */
export function useTripWeather(): Array<DayWeather | null> {
  const stays = useStore((s) => s.stays);
  const startDate = useStore((s) => s.settings.startDate);
  const days = useStore((s) => s.settings.days);
  const [wx, setWx] = useState<Array<DayWeather | null>>([]);
  useEffect(() => {
    let live = true;
    const ctl = new AbortController();
    setWx([]);
    getEngine()
      .weather.forTrip(stays, startDate, days, ctl.signal)
      .then((r) => {
        if (live) setWx(r);
      })
      .catch(() => undefined);
    return () => {
      live = false;
      ctl.abort();
    };
  }, [stays, startDate, days]);
  return wx;
}
