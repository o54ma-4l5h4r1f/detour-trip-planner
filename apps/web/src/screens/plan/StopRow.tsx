import type { KeyboardEvent } from 'react';
import type { Place } from '@detour/shared';
import { CategoryIcon } from '../../components/CategoryIcon';
import { useStore } from '../../state/store';
import { usePlan } from './PlanContext';
import { MoveSelect } from './shared';

/** One `.sr` row of the overview. `day` is the 0-based day, -1 for the "Didn't fit" bucket. */
export function StopRow({
  place,
  n,
  day,
  days,
  warn,
  mustLeft,
}: {
  place: Place;
  n: number | string;
  day: number;
  days: number;
  warn?: boolean;
  mustLeft?: boolean;
}) {
  const { dnd } = usePlan();
  const focus = useStore((s) => s.focus);
  const setHot = useStore((s) => s.setHot);
  const where = day < 0 ? 'Didn’t fit' : `Day ${day + 1}`;
  const onKey = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      focus(place.id, true);
    }
  };
  return (
    <div
      {...dnd.dragProps(place.id)}
      {...dnd.dropProps({ day, beforeId: place.id }, 'sr')}
      role="listitem"
      data-rove=""
      data-testid="stop-row"
      tabIndex={-1}
      aria-label={`${place.name}, ${where}${typeof n === 'number' ? `, stop ${n}` : ''}${place.mustSee ? ', must-see' : ''}`}
      onClick={() => focus(place.id)}
      onKeyDown={onKey}
      onMouseEnter={() => setHot(place.id)}
      onMouseLeave={() => setHot(null)}
      onFocus={() => setHot(place.id)}
      onBlur={() => setHot(null)}
    >
      <i>{n}</i>
      <b className="ic2">
        <CategoryIcon category={place.category} size={14} />
      </b>
      <span dir="auto">
        {place.mustSee ? '★ ' : ''}
        {place.name}
      </span>
      {warn && <em>hours</em>}
      {mustLeft && <span className="tag x">Must-see</span>}
      <MoveSelect id={place.id} name={place.name} current={day} days={days} className="mv" />
    </div>
  );
}
