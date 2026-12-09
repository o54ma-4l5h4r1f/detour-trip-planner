import { googleConfigured } from '../services/google/config';
import { googleSession, PROBLEM_TEXT, useGoogle, type GoogleProblem } from '../services/google/session';
import type { AuthIssue } from '../services/google/auth';

/** README section that explains the feature and how the owner sets it up. */
export const GOOGLE_DOCS_URL = 'https://github.com/o54ma-4l5h4r1f/detour-trip-planner#google-ratings-optional';

const AUTH_TEXT: Record<AuthIssue, string> = {
  dismissed: 'The Google window was closed. Sign in again when you are ready.',
  blocked: 'Your browser blocked the Google window. Allow pop-ups for this site and try again.',
  denied: PROBLEM_TEXT['not-tester'],
  'load-failed': 'Google sign-in could not be loaded. Check your connection and try again.',
  expired: PROBLEM_TEXT['not-signed-in'],
};

/** "Google ratings" block of the Trip menu. Invisible unless the build has a client id and a project id. */
export function GoogleSection({ onSay }: { onSay(msg: string): void }) {
  const g = useGoogle();
  if (!googleConfigured()) return null;
  const s = googleSession();
  const problem: GoogleProblem | null = g.problem;
  const text = problem ? PROBLEM_TEXT[problem] : g.auth.issue && !g.signedIn ? AUTH_TEXT[g.auth.issue] : '';
  return (
    <div className="tprivacy tgoogle" data-testid="google-section">
      <div className="rowb">
        <b style={{ fontWeight: 600 }}>Google ratings</b>
      </div>
      {g.signedIn ? (
        <>
          <p className="mute" role="status" data-testid="google-status">
            {problem ? 'Ratings paused' : 'Ratings on'} · {g.used} of {g.limit} requests used this session
          </p>
          {text && (
            <p className="mute gerr" role="alert" data-testid="google-error">
              {text}
            </p>
          )}
          <div className="impacts">
            {problem && problem !== 'session-cap' && (
              <button type="button" className="btn ghost" onClick={() => (problem === 'not-signed-in' ? void s.signIn() : s.retry())}>
                {problem === 'not-signed-in' ? 'Sign in again' : 'Try again'}
              </button>
            )}
            {g.savedDeclined && !problem && (
              <button type="button" className="btn ghost" onClick={() => s.allowSaved()}>
                Rate saved places
              </button>
            )}
            <button
              type="button"
              className="btn ghost"
              data-testid="google-signout"
              onClick={() => {
                void s.signOut().then(() => onSay('Signed out of Google. Ratings removed.'));
              }}
            >
              Sign out
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="mute">
            Adds star ratings, prices and opening hours from Google Maps. Uses your own Google Cloud project; requests are billed to it.{' '}
            <a href={GOOGLE_DOCS_URL} target="_blank" rel="noopener noreferrer">
              How it works
            </a>
          </p>
          {text && (
            <p className="mute gerr" role="alert" data-testid="google-error">
              {text}
            </p>
          )}
          <div className="impacts">
            <button
              type="button"
              className="btn"
              data-testid="google-signin"
              disabled={g.auth.status === 'signing-in'}
              onClick={() => void s.signIn().then((ok) => ok && onSay('Signed in with Google. Ratings are on.'))}
            >
              {g.auth.status === 'signing-in' ? 'Signing in…' : 'Sign in with Google'}
            </button>
          </div>
          <p className="mute">Stays signed in until you reload this page; nothing is stored.</p>
        </>
      )}
    </div>
  );
}
