import { useSyncExternalStore } from 'react';

/** The phone layout (the "phone" section of styles/app.css): narrow screens, whatever the orientation. */
export const PHONE_QUERY = '(max-width: 600px)';

const mq = (): MediaQueryList | null => (typeof matchMedia === 'function' ? matchMedia(PHONE_QUERY) : null);

export const isPhone = (): boolean => mq()?.matches ?? false;

function subscribe(cb: () => void): () => void {
  const m = mq();
  m?.addEventListener('change', cb);
  return () => m?.removeEventListener('change', cb);
}

/** True at <= 600 px wide. Components only branch on it where the DOM itself must differ; everything else is CSS. */
export const useIsPhone = (): boolean => useSyncExternalStore(subscribe, isPhone, () => false);
