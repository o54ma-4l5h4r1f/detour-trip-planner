import { useMemo } from 'react';
import { CATEGORY_LABEL } from '@detour/shared';
import { useStore } from '../state/store';
import { anyCategory, countByCategory } from '../state/selectors';
import { CategoryIcon } from './CategoryIcon';

export function TypeFilter() {
  const { places, countries, cities, cats, lists, toggleCategory, clearCategories } = useStore();
  const counts = useMemo(() => countByCategory({ places, countries, cities, cats, lists }), [places, countries, cities, cats, lists]);
  return (
    <>
      <div className="lbl">
        Type{' '}
        {anyCategory({ cats }) && (
          <button type="button" onClick={clearCategories}>
            All types
          </button>
        )}
      </div>
      <div className="chips" style={{ paddingLeft: 0 }} role="group" aria-label="Type">
        {counts.map(([c, n]) => (
          <button
            type="button"
            key={c}
            className={`chip ${cats[c] ? 'on' : ''}`}
            aria-pressed={!!cats[c]}
            onClick={() => toggleCategory(c)}
          >
            <CategoryIcon category={c} size={13} />
            {CATEGORY_LABEL[c]}
            <span>{n}</span>
          </button>
        ))}
      </div>
    </>
  );
}
