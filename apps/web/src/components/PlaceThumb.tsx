import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Place } from '@detour/shared';
import { safeHttpUrl } from '../lib/safeUrl';
import { usePlacePhoto } from '../services/photos';
import { useLookupsAllowed } from '../services/lookupGate';
import { CategoryIcon } from './CategoryIcon';
import { AerialPin, photoClass, photoImgStyle } from './PhotoBits';
import { useStore } from '../state/store';

/** Is the element near the viewport (or any scroll container of it)? Latches true: lookups happen once. */
function useSeen(ref: React.RefObject<Element | null>): boolean {
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (seen || !el) return;
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) {
          setSeen(true);
          io.disconnect();
        }
      },
      { rootMargin: '120px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [seen, ref]);
  return seen;
}

/**
 * Photo of a place in the prototype's striped `.ict.ph` box: the category icon stays as the fallback
 * (no photo, still loading, or the image failed). Children (e.g. an invisible type select) overlay it.
 */
export function PlaceThumb({ place, width = 120, title, children }: { place: Place; width?: number; title?: string; children?: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const seen = useSeen(ref);
  // saved places only get photos while online lookups are on (an <img> contacts Wikimedia too)
  const lookups = useLookupsAllowed();
  const aerialOn = useStore((s) => s.aerialViews);
  const photo = usePlacePhoto(place, width, seen && (lookups || aerialOn));
  const [failed, setFailed] = useState<string | null>(null);
  const photoSrc = safeHttpUrl(photo?.url);
  const show = (lookups || photo?.kind === 'aerial') && photo && photoSrc && failed !== photo.url ? { ...photo, url: photoSrc } : null;
  return (
    <span ref={ref} className="ict ph" {...(title ? { title } : {})} data-photo={show ? 'yes' : 'no'} {...(show?.kind ? { 'data-photo-kind': show.kind } : {})}>
      <CategoryIcon category={place.category} size={16} />
      {show && <img className={photoClass(show)} src={show.url} alt="" loading="lazy" draggable={false} style={photoImgStyle(show)} onError={() => setFailed(show.url)} />}
      {show && <AerialPin meta={show} />}
      {children}
    </span>
  );
}
