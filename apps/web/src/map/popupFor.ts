import type { Place } from '@detour/shared';
import { useStore } from '../state/store';
import { planDayOf } from '../state/tripSelectors';
import { buildPopup } from './popup';

/** What the popup of a place shows depends on these: when the key changes the popup is rebuilt. */
export function popupState(pl: Place): { isStay: boolean; day: number | null; days: number } {
  const st = useStore.getState();
  return {
    isStay: st.stays.some((x) => x.placeId === pl.id),
    day: st.step === 'setup' || st.step === 'plan' ? planDayOf(st.plan, pl.id) : null,
    days: st.plan?.days.length ?? 0,
  };
}

/** The popup DOM of a place with the store's actions wired (shared by the map popup and the phone's detail card). */
export function buildPlacePopup(pl: Place): HTMLElement {
  const st = useStore.getState();
  const { isStay, day, days } = popupState(pl);
  return buildPopup(pl, isStay, {
    onMustSee: st.toggleMustSee,
    onCategory: st.setCategory,
    onStay: st.stayHere,
    onUnlocate: st.unlocate,
    ...(day !== null ? { moveTo: { days, current: day, onMove: (id: string, d: number) => useStore.getState().movePlaceTo(id, d) } } : {}),
  });
}
