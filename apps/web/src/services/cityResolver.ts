import { localCityResolver, type CityResolver } from '../lib/cities';

/**
 * The resolver the app uses. Swap for a reverse-geocoding implementation (worker API) later;
 * it only needs to return `city`/`region` per place id.
 */
export let cityResolver: CityResolver = localCityResolver;
export function setCityResolver(r: CityResolver): void {
  cityResolver = r;
}
