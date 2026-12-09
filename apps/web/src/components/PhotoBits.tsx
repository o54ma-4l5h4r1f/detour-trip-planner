import type { CSSProperties } from 'react';
import { creditLine, type PlacePhoto } from '../services/photos';

type Meta = Pick<PlacePhoto, 'kind' | 'source' | 'author' | 'license' | 'focus'>;

/** Aerial views are centred on the spot (CSS object-position); real and nearby photos use the default. */
export const photoImgStyle = (m: Meta | null | undefined): CSSProperties | undefined =>
  m?.kind === 'aerial' && m.focus ? { objectPosition: `${m.focus.x}% ${m.focus.y}%` } : undefined;

export const photoClass = (m: Meta | null | undefined): string | undefined => (m?.kind === 'aerial' ? 'aer' : m?.kind === 'nearby' ? 'nby' : undefined);

/** Corner label that stops a fallback picture from passing as a photo of the place. */
export function PhotoLabel({ meta }: { meta: Meta | null | undefined }) {
  if (meta?.kind === 'nearby') return <span className="plab" data-testid="photo-label" title="A photo taken near this place, not of it">Nearby</span>;
  if (meta?.kind === 'aerial') return <span className="plab" data-testid="photo-label" title="Satellite view of the spot">Aerial view</span>;
  return null;
}

/** Subtle pin on the spot of an aerial view (the parent is the positioned image box). */
export function AerialPin({ meta }: { meta: Meta | null | undefined }) {
  if (meta?.kind !== 'aerial' || !meta.focus) return null;
  return <span className="apin" aria-hidden="true" style={{ left: `${meta.focus.x}%`, top: `${meta.focus.y}%` }} />;
}

/** Tooltip of the (i) credit link: "Author · Licence · Source". */
export const creditTitle = (m: Meta | null | undefined): string => `Photo: ${creditLine(m ?? {})}`;
