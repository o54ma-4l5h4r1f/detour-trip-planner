import type { Place } from '@detour/shared';

/** "4.6 ★" from Google (only present while signed in; session content). Renders nothing without a rating. */
export function RatingTag({ place, lead = false }: { place: Pick<Place, 'rating' | 'ratingCount'>; lead?: boolean }) {
  if (typeof place.rating !== 'number') return null;
  return (
    <>
      {lead ? '' : ' · '}
      <b className="rate" data-testid="place-rating" title={place.ratingCount ? `${place.ratingCount.toLocaleString()} ratings on Google Maps` : 'Rating on Google Maps'}>
        {place.rating.toFixed(1)} ★
      </b>
    </>
  );
}
