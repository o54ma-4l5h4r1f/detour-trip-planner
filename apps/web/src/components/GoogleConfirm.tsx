import { useState } from 'react';
import { googleSession, useGoogle } from '../services/google/session';

/** The first billed Google request of a kind is confirmed once: a small card, no modal, focus is not taken. */
export function GoogleConfirm() {
  const { confirm } = useGoogle();
  const [dont, setDont] = useState(false);
  if (!confirm) return null;
  const s = googleSession();
  const text = confirm.kind === 'saved' ? `Look up ${confirm.n} places on Google? About ${confirm.n} requests.` : `Look up places on Google? About ${confirm.n} requests.`;
  return (
    <div className="card gconfirm" role="group" aria-label="Google lookup" data-testid="google-confirm">
      <p role="status">{text}</p>
      <p className="mute">Billed to your own Google Cloud project.</p>
      <label className="gask">
        <input type="checkbox" checked={dont} onChange={(e) => setDont(e.target.checked)} /> Don’t ask again this session
      </label>
      <div className="impacts">
        <button type="button" className="btn" onClick={() => s.answer(true, dont)}>
          Look up
        </button>
        <button type="button" className="btn ghost" onClick={() => s.answer(false, false)}>
          Not now
        </button>
      </div>
    </div>
  );
}
