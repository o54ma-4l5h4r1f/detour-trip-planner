/**
 * @detour/providers: runtime-agnostic upstream clients (browser, Worker, Node 20+).
 * Each factory takes `{ fetch?, cache? }`; see KeyValueCache.
 */
export {
  fnv1a,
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
  throttled,
  type GeocodeOptions,
  type GeocodePoint,
  type ReverseBatchResult,
  type ReverseGeocoder,
} from './geocode';
export type { NearbyQuery, PlaceDetails, PlaceRef, PlacesProvider, ResolvedPhoto } from './places/types';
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
  DEFAULT_SESSION_BUDGET,
  decodePhotoRef,
  DETAIL_MASK,
  GOOGLE_FATAL_CODES,
  GOOGLE_SESSION_TTL,
  GooglePlacesProvider,
  isGooglePhotoName,
  LIST_MASK,
  NEARBY_GROUPS,
  NEARBY_TYPES,
  parseGooglePlace,
  parseHours,
  redact as redactSecrets,
  typesToCategory,
  type GoogleAuth,
  type GoogleOptions,
} from './places/google';
export { pickGoogleMatch, type GoogleMatchWanted } from './places/googleMatch';
export {
  GOOGLE_CAPABILITIES,
  GoogleRatingsOverlay,
  mergeGoogleInto,
  mergeNearby,
  type GoogleState,
  type OverlayStreamResult,
} from './places/googleOverlay';
export {
  MAX_MATRIX_NODES,
  MAX_ROUTE_POINTS,
  type PairQuery,
  type PairResult,
  type RouteResult,
  type RoutingNode,
  type RoutingProvider,
} from './routing/types';
export { ORS_BASE, OrsRouting, type OrsOptions } from './routing/ors';
export { OSRM_CAR, OSRM_FOOT, OsrmRouting, type OsrmOptions } from './routing/osrm';
export {
  decodePolyline,
  VALHALLA_BASE,
  VALHALLA_MAX_KM,
  VALHALLA_MAX_PAIRS,
  ValhallaRouting,
  type ValhallaOptions,
} from './routing/valhalla';
export { FallbackRouting, type FallbackOptions } from './routing/fallbackRouting';
export { OsmPlacesProvider, OSM_CAPABILITIES, popularityFromTags, type BatchOptions, type OsmOptions } from './osm/OsmPlacesProvider';
export {
  isIndoor as osmIsIndoor,
  overpassFilters,
  priceLevelFromTags,
  tagsToCategory,
  typicalVisitMinutes,
  CATEGORY_SELECTORS,
} from './osm/tags';
export { parseOpeningHours } from './osm/openingHours';
export { OverpassClient, OVERPASS_MIRRORS, type OverpassOptions } from './osm/overpass';
export { bestNameScore, foldText, MATCH_MIN_NAME, nameSimilarity, pickBest, significantTokens } from './osm/match';
export { commonsFileUrl, resizePhotoUrl } from './osm/photos';
export type { PlacesCapabilities } from './places/types';
export {
  BONUS_SOURCES,
  CompositePlacesProvider,
  DEFAULT_BUDGET_MS,
  everydayCoverageOf,
  expectedEveryday,
  OVERPASS_COOLDOWN_MS,
  OVERPASS_RECENT_MS,
  mergePlaces,
  OVERPASS_GROUPS,
  SOURCE_IDS,
  type CompositeOptions,
  type DetailsBatchOptions,
  type DetailsBatchReport,
  type EverydayCoverage,
  type SourceContext,
  type SourceId,
  type SourceInput,
  type SourceRunner,
  type SourceState,
  type SourceStatus,
  type StreamHandlers,
  type StreamResult,
  type StreamView,
} from './places/composite';
export { pickClass, pickFromDescription, tagsFromClassLabel, CLASS_TABLE } from './wiki/classes';
export { popularityFromSitelinks } from './wiki/popularity';
export { buildSparql, parseSparql, tiersFor, wikidataNearby, type WikidataResult } from './wiki/wikidataNearby';
export { geoSearchUrl, parseGeoSearch, wikipediaNearby } from './wiki/wikipediaNearby';
export { DEFAULT_NOMINATIM_REQUESTS, KEYWORDS as NOMINATIM_KEYWORDS, MAX_NOMINATIM_REQUESTS, MAX_PAGES as NOMINATIM_MAX_PAGES, nominatimNearby, tilesFor, placeFromHit, popularityFromImportance, viewbox } from './wiki/nominatimNearby';
export {
  acceptReverse,
  clusterPoints,
  DEFAULT_MAX_NOMINATIM,
  languagesFor,
  pickWikiMatch,
  wikiDetailsBatch,
  wikiNameScore,
  type DetailsPath,
  type DetailsReport,
  type DetailsUpdate,
  type WikiDetailsDeps,
  type WikiDetailsOptions,
  type WikiDetailsResult,
  type WikiRef,
} from './wiki/wikiDetails';
export * from './photos';
