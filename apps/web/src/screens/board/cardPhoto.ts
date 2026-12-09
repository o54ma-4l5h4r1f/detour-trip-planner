import { useEffect, useRef, useState, type RefObject } from 'react';
import type { Place } from '@detour/shared';
import { safeHttpUrl } from '../../lib/safeUrl';
import { useLookupsAllowed } from '../../services/lookupGate';
import { useStore } from '../../state/store';
import { creditFromUrl } from '../../services/places';
import { usePlacePhoto, type PlacePhoto } from '../../services/photos';

/** Photo width requested for cards: about 2x the 276 px a card is wide (sharp on dense screens, never the original). */
export const CARD_PHOTO_W = 560;

export interface LoadedPhoto {
  url: string;
  /** Attribution page (Commons file page) of the photo, when known. */
  credit: string | null;
  /** Provenance for the label, the (i) link and the aerial treatment. */
  meta: Pick<PlacePhoto, 'kind' | 'source' | 'author' | 'license' | 'focus'>;
}

/** Is the element near the viewport (or any scroll container of it)? Latches true: only visible cards load images. */
export function useNearViewport(ref: RefObject<Element | null>): boolean {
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
      { rootMargin: '160px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [seen, ref]);
  return seen;
}

/**
 * The photo of a place once it can be shown: the place's own `photos[0]` (resized to `width`), only while online
 * lookups are allowed, only after the element is near the viewport, and only after the image has actually loaded
 * (so a card never shows an empty frame and a broken image falls back to the placeholder: null).
 */
export function useLoadedPhoto(place: Place | null, ref: RefObject<Element | null>, width: number = CARD_PHOTO_W): LoadedPhoto | null {
  const seen = useNearViewport(ref);
  const lookups = useLookupsAllowed();
  const aerialOn = useStore((s) => s.aerialViews);
  const photo = usePlacePhoto((place ?? NONE) as Place, width, !!place && seen && (lookups || aerialOn));
  const url = place && (lookups || photo?.kind === 'aerial') ? (safeHttpUrl(photo?.url) ?? null) : null;
  const [ready, setReady] = useState<string | null>(null);
  const bad = useRef(new Set<string>());
  useEffect(() => {
    if (!url || bad.current.has(url)) return;
    let live = true;
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => live && setReady(url);
    img.onerror = () => {
      bad.current.add(url);
      if (live) setReady(null);
    };
    img.src = url;
    return () => {
      live = false;
      img.onload = null;
      img.onerror = null;
    };
  }, [url]);
  if (!place || !url || ready !== url) return null;
  const credit = safeHttpUrl(photo?.credit ?? (photo?.kind ? undefined : creditFromUrl(place.photos?.[0] ?? ''))) ?? null;
  return { url, credit, meta: { ...(photo?.kind ? { kind: photo.kind } : {}), ...(photo?.source ? { source: photo.source } : {}), ...(photo?.author ? { author: photo.author } : {}), ...(photo?.license ? { license: photo.license } : {}), ...(photo?.focus ? { focus: photo.focus } : {}) } };
}

const NONE = { id: '', name: '', coords: null } as unknown as Place;
