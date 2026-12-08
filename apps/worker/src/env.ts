export interface Env {
  CACHE: KVNamespace;
  SHARES: KVNamespace;
  PLACES_PROVIDER: string;
  ORS_API_KEY?: string;
  GOOGLE_PLACES_KEY?: string;
  /** Daily cap on Google Places upstream requests (default 500). */
  GOOGLE_DAILY_CAP?: string;
  /** Extra allowed CORS origin(s), comma separated. */
  ALLOWED_ORIGIN?: string;
}
