/**
 * Build-time configuration of the optional "Sign in with Google" ratings feature. Both values are PUBLIC identifiers
 * (an OAuth client id and a Cloud project id), never secrets. When either is missing the feature does not exist: no
 * UI, no Google script, no request.
 */
export interface GoogleConfig {
  clientId: string;
  projectId: string;
}

const env = (): Record<string, string | undefined> => ((import.meta as { env?: Record<string, string | undefined> }).env ?? {});

export function readGoogleConfig(e: Record<string, string | undefined> = env()): GoogleConfig | null {
  const clientId = (e.VITE_GOOGLE_CLIENT_ID ?? '').trim();
  const projectId = (e.VITE_GOOGLE_PROJECT_ID ?? '').trim();
  // shape checks keep a typo (or a stray secret) from ever reaching a header or a script URL
  if (!/^[\w.-]{8,200}$/.test(clientId) || !/^[a-z][a-z0-9-]{3,62}$/.test(projectId)) return null;
  return { clientId, projectId };
}

let cached: GoogleConfig | null | undefined;
export const googleConfig = (): GoogleConfig | null => (cached === undefined ? (cached = readGoogleConfig()) : cached);
export const googleConfigured = (): boolean => googleConfig() !== null;
/** Tests. */
export const resetGoogleConfig = (): void => {
  cached = undefined;
};
