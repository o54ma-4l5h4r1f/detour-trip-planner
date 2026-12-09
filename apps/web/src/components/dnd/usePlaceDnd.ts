import { isPhone } from '../../lib/phone';
import { useCallback, useReducer, useRef, type DragEvent, type HTMLAttributes } from 'react';

/** Where a dragged place can land: a day (0-based) or the "Later" bucket (-1), optionally before a place. */
export interface DropTarget {
  day: number;
  beforeId?: string;
}

/** Stable key of a drop target (also the highlight identity). */
export const targetKey = (t: DropTarget): string => `${t.day}${t.beforeId === undefined ? '' : `>${t.beforeId}`}`;

export interface DndState {
  dragId: string | null;
  /** Key of the highlighted target. */
  over: string | null;
}

export type DndEvent =
  | { type: 'start'; id: string }
  | { type: 'over'; key: string }
  | { type: 'leave'; key: string }
  | { type: 'end' };

export const DND_IDLE: DndState = { dragId: null, over: null };

/** Pure state machine behind the hook: drag start, hover highlight, cleanup on leave/end/drop. */
export function dndReducer(s: DndState, e: DndEvent): DndState {
  switch (e.type) {
    case 'start':
      return { dragId: e.id, over: null };
    case 'over':
      return s.over === e.key ? s : { ...s, over: e.key };
    case 'leave':
      return s.over === e.key ? { ...s, over: null } : s;
    case 'end':
      return s.dragId === null && s.over === null ? s : DND_IDLE;
  }
}

/** Highlight class for a target: `ins` (insertion line) when it sits before a place, else `over`. */
export const highlightClass = (t: DropTarget): 'ins' | 'over' => (t.beforeId === undefined ? 'over' : 'ins');

/** A drop onto the dragged place itself is a no-op. */
export const isSelfDrop = (id: string, t: DropTarget): boolean => t.beforeId === id;

type Handlers = Pick<
  HTMLAttributes<HTMLElement>,
  'className' | 'onDragOver' | 'onDragLeave' | 'onDrop'
> & { 'data-drop': number; 'data-before'?: string };
type DragHandlers = Pick<HTMLAttributes<HTMLElement>, 'onDragStart' | 'onDragEnd'> & { draggable: boolean; 'data-pid': string };

export interface PlaceDnd {
  /** Id of the place being dragged, or null. */
  dragId: string | null;
  /** Spread on the draggable element of place `id`. */
  dragProps(id: string): DragHandlers;
  /** Spread on a drop zone. `baseClass` is merged with the `.over` / `.ins` highlight class. */
  dropProps(target: DropTarget, baseClass?: string): Handlers;
}

/**
 * Native HTML5 drag and drop, same model as the prototype: `[data-pid]` is draggable, a day card,
 * day tab or "Didn't fit" bucket takes the place at the end of its list, a stop takes it before
 * itself. Innermost zone wins (propagation stops), highlights are cleaned up on leave/end/drop.
 * This only reports drops; the caller performs the move (store actions) and announces it.
 */
export function usePlaceDnd(opts: { onDrop(id: string, target: DropTarget): void }): PlaceDnd {
  const [state, dispatch] = useReducer(dndReducer, DND_IDLE);
  const idRef = useRef<string | null>(null);
  const onDrop = useRef(opts.onDrop);
  onDrop.current = opts.onDrop;

  const dragProps = useCallback(
    (id: string): DragHandlers => ({
      // on a phone the page scrolls under the finger: native drag would take that over (the ↑ ↓ / "Move to…" controls move places)
      draggable: !isPhone(),
      'data-pid': id,
      onDragStart: (e: DragEvent<HTMLElement>) => {
        // a nested draggable must not start its parent's drag
        e.stopPropagation();
        idRef.current = id;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', id);
        dispatch({ type: 'start', id });
      },
      onDragEnd: () => {
        idRef.current = null;
        dispatch({ type: 'end' });
      },
    }),
    [],
  );

  const dropProps = useCallback(
    (target: DropTarget, baseClass = ''): Handlers => {
      const key = targetKey(target);
      const on = state.over === key;
      const cls = [baseClass, on ? highlightClass(target) : ''].filter(Boolean).join(' ');
      return {
        className: cls,
        'data-drop': target.day,
        ...(target.beforeId !== undefined ? { 'data-before': target.beforeId } : {}),
        onDragOver: (e) => {
          if (!idRef.current) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'move';
          dispatch({ type: 'over', key });
        },
        onDragLeave: (e) => {
          // moving onto a child fires dragleave on the parent: keep the highlight
          if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
          dispatch({ type: 'leave', key });
        },
        onDrop: (e) => {
          const id = idRef.current ?? e.dataTransfer.getData('text/plain');
          if (!id) return;
          e.preventDefault();
          e.stopPropagation();
          idRef.current = null;
          dispatch({ type: 'end' });
          if (!isSelfDrop(id, target)) onDrop.current(id, target);
        },
      };
    },
    [state.over],
  );

  return { dragId: state.dragId, dragProps, dropProps };
}
