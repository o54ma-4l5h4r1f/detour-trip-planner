/**
 * @detour/providers: runtime-agnostic upstream clients (browser, Worker, Node 20+).
 * Each factory takes `{ fetch?, cache? }`; see KeyValueCache.
 */
export {
  MemoryCache,
  ProviderError,
  randomId128,
  sha256Hex,
  type KeyValueCache,
  type ProviderDeps,
} from './core';
export { createFx } from './fx';
export {
  addDays,
  codeFromNormal,
  computeNormals,
  createWeather,
  isValidDate,
  parseForecast,
  WEATHER_MAX_DAYS,
  type WeatherProvider,
} from './weather';
export {
  BATCH_RESOLVE,
  createReverseGeocoder,
  parseNominatim,
  setGeocodeSpacing,
  type GeocodeOptions,
  type GeocodePoint,
  type ReverseBatchResult,
  type ReverseGeocoder,
} from './geocode';
export type { NearbyQuery, PlaceDetails, PlaceRef, PlacesProvider } from './places/types';
export { isIndoor, matchesFilters, opensAfter21 } from './places/types';
export {
  buildMockPlace,
  categoryFromName,
  MOCK_NAMES,
  mockPhotoDataUrl,
  mockPhotoSvg,
  MockPlacesProvider,
} from './places/mock';
export {
  CATEGORY_TYPES,
  decodePhotoRef,
  GooglePlacesProvider,
  parseGooglePlace,
  parseHours,
  typesToCategory,
  type GoogleOptions,
} from './places/google';
export { MAX_MATRIX_NODES, MAX_ROUTE_POINTS, type RouteResult, type RoutingNode, type RoutingProvider } from './routing/types';
export { ORS_BASE, OrsRouting, type OrsOptions } from './routing/ors';
export { OSRM_CAR, OSRM_FOOT, OsrmRouting, type OsrmOptions } from './routing/osrm';
