import type { Category } from '@detour/shared';
import { ICON_PATH } from '../lib/icons';

export function CategoryIcon({ category, size = 16 }: { category: Category; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={ICON_PATH[category]} />
    </svg>
  );
}
