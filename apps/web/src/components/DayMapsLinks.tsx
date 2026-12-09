import { linkLabel } from '../lib/itinerary/mapsLinks';
import { useItineraryDay } from '../lib/itinerary/select';
import { safeHttpUrl } from '../lib/safeUrl';

/** "Open day in Google Maps": a directions link per part of the day (one link, or "Part 1 / Part 2 ..." beyond 9 stops). */
export function DayMapsLinks({ day, className = 'link' }: { day: number; className?: string }) {
  const it = useItineraryDay(day);
  if (!it || it.links.length === 0) return null;
  return (
    <span className="mapsl" data-testid="day-maps-links">
      {it.links.map((l) => {
        const href = safeHttpUrl(l.url);
        if (!href) return null;
        const label = l.parts > 1 ? `Open ${linkLabel(l)} in Google Maps` : 'Open day in Google Maps';
        return (
          <a
            key={l.part}
            className={className}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            data-mode={l.mode}
            aria-label={`${label} (Day ${day + 1}, ${l.mode === 'walking' ? 'on foot' : 'by car'}, opens in a new tab)`}
            onClick={(e) => e.stopPropagation()}
          >
            {l.parts > 1 ? `${linkLabel(l)} ↗` : 'Open day in Google Maps ↗'}
          </a>
        );
      })}
    </span>
  );
}
