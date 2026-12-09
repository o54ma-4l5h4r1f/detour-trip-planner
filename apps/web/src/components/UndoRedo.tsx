import { useEffect } from 'react';
import { dismissToast, useHistory } from '../state/history';
import { useStore } from '../state/store';

/** Undo and Redo buttons (the prototype's `.cb`); the tooltip names the action. */
export function UndoRedo() {
  const last = useHistory((h) => h.past[h.past.length - 1]);
  const next = useHistory((h) => h.future[h.future.length - 1]);
  const undo = useStore((s) => s.undo);
  const redo = useStore((s) => s.redo);
  return (
    <span className="undoredo" role="group" aria-label="Undo and redo">
      <button type="button" className="cb" data-testid="undo" disabled={!last} title={last ? `Undo: ${last.label}` : 'Nothing to undo'} aria-label={last ? `Undo: ${last.label}` : 'Undo'} onClick={undo}>
        ↶ Undo
      </button>
      <button type="button" className="cb" data-testid="redo" disabled={!next} title={next ? `Redo: ${next.label}` : 'Nothing to redo'} aria-label={next ? `Redo: ${next.label}` : 'Redo'} onClick={redo}>
        Redo ↷
      </button>
    </span>
  );
}

const isTextTarget = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName !== 'INPUT') return false;
  return !['checkbox', 'radio', 'button', 'range', 'submit', 'reset', 'file', 'color'].includes((el as HTMLInputElement).type);
};

/**
 * App-wide: Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z and Ctrl+Y (not while typing in a text field), the polite announcement of what
 * was undone, and the brief "Moved … · Undo" line after a manual move. Nothing here takes focus.
 */
export function UndoHost() {
  const said = useHistory((h) => h.said);
  const toast = useHistory((h) => h.toast);
  const undo = useStore((s) => s.undo);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.altKey || !(e.ctrlKey || e.metaKey) || isTextTarget(e.target)) return;
      const k = e.key.toLowerCase();
      const st = useStore.getState();
      if (k === 'z' && !e.shiftKey) st.undo();
      else if ((k === 'z' && e.shiftKey) || (k === 'y' && !e.metaKey)) st.redo();
      else return;
      e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (!toast) return undefined;
    const id = setTimeout(dismissToast, 6000);
    return () => clearTimeout(id);
  }, [toast]);
  return (
    <>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="undo-live">
        {said}
      </div>
      {toast && (
        <div className="note ok undo-toast" role="status" data-testid="undo-toast" key={toast.n}>
          {toast.text} ·{' '}
          <button type="button" className="link" onClick={undo}>
            Undo
          </button>
        </div>
      )}
    </>
  );
}
