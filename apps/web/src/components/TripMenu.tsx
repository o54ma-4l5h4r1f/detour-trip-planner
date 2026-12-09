import { useEffect, useId, useRef, useState } from 'react';
import { encodeShare, MAX_URL_CHARS } from '../lib/shareLink';
import { downloadTrip, exportTrip, importTrip, tripFileName, TripFileError } from '../lib/tripFile';
import { getEnricher } from '../services/enrichRuntime';
import { useStore } from '../state/store';
import { GoogleSection } from './GoogleSection';
import { buildIcs, downloadText, icsFileName } from '../lib/itinerary/ics';
import { itineraryOf } from '../lib/itinerary/select';
import { itineraryText } from '../lib/itinerary/text';
import { requestPrint } from '../lib/itinerary/print';
import { PRIVACY_URL } from './LookupsNotice';

type Item = { key: string; label: string; run: () => void; disabled?: boolean; hint?: string };

/** "Trip ▾" in the top bar: save to a file, copy a share link, open a trip file, start over. Nothing is uploaded. */
export function TripMenu() {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [msg, setMsg] = useState('');
  const [manual, setManual] = useState<string | null>(null);
  const [manualText, setManualText] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  const lookups = useStore((s) => s.lookups);
  const setLookups = useStore((s) => s.setLookups);
  const aerialViews = useStore((s) => s.aerialViews);
  const setAerialViews = useStore((s) => s.setAerialViews);
  const hasPlan = useStore((s) => s.assignments.length > 0 && s.stays.length > 0 && s.leftover.length + s.assignments.reduce((n, a) => n + a.placeIds.length, 0) > 0);

  const hasItinerary = useStore((s) => !!s.plan && s.plan.days.some((d) => d.stops.length > 0));

  const close = (focus = false): void => {
    setOpen(false);
    setConfirm(false);
    setManual(null);
    setManualText(null);
    if (focus) btn.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent): void => {
      if (!wrap.current?.contains(e.target as Node)) close();
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  useEffect(() => {
    if (open) wrap.current?.querySelector<HTMLElement>('[role=menuitem]:not([aria-disabled=true]), .tconfirm button')?.focus();
  }, [open, confirm]);

  useEffect(() => {
    if (manual !== null) field.current?.select();
  }, [manual]);

  const saveFile = (): void => {
    const s = useStore.getState();
    downloadTrip(exportTrip(s), tripFileName(s));
    setMsg('Trip saved to a file');
    close(true);
  };

  const copyLink = async (): Promise<void> => {
    const s = useStore.getState();
    const base = `${location.origin}${location.pathname}${location.search}`;
    const enc = await encodeShare(s, base);
    if (!enc) {
      setMsg('Make a plan first, then share it');
      return;
    }
    if (enc.urlChars > MAX_URL_CHARS) {
      setMsg(`This trip is too big for a link (about ${Math.round(enc.urlChars / 1000)} kB). Use “Save trip to file” instead.`);
      return;
    }
    const url = base + enc.fragment;
    try {
      await navigator.clipboard.writeText(url);
      setMsg('Link copied');
      setManual(null);
    } catch {
      setMsg('Copy the link below');
      setManual(url);
    }
  };

  const printPlan = (): void => {
    close(true);
    void requestPrint();
    setMsg('Print dialog opened. Choose “Save as PDF” to keep a file.');
  };

  const addToCalendar = (): void => {
    const it = itineraryOf(useStore.getState());
    if (!it) return;
    downloadText(buildIcs(it), icsFileName(it), 'text/calendar');
    setMsg(`Calendar file saved: ${it.days.reduce((n, d) => n + d.stops.length, 0)} stops`);
    close(true);
  };

  const copyText = async (): Promise<void> => {
    const it = itineraryOf(useStore.getState());
    if (!it) return;
    const text = itineraryText(it);
    try {
      await navigator.clipboard.writeText(text);
      setMsg('Itinerary copied as text');
      setManualText(null);
    } catch {
      setMsg('Copy the text below');
      setManualText(text);
    }
  };

  const openFile = async (f: File | undefined): Promise<void> => {
    if (!f) return;
    try {
      if (f.size > 30_000_000) throw new TripFileError('too-large', 'That file is too large to be a trip.');
      useStore.getState().loadTrip(importTrip(await f.text()));
      setMsg('Trip opened');
      close();
    } catch (e) {
      setMsg(e instanceof TripFileError ? e.message : 'That file could not be opened.');
    }
  };

  const items: Item[] = [
    { key: 'save', label: 'Save trip to file', run: saveFile },
    { key: 'share', label: 'Copy share link', run: () => void copyLink(), disabled: !hasPlan, hint: 'Make a plan first' },
    { key: 'open', label: 'Open trip file…', run: () => file.current?.click() },
    { key: 'print', label: 'Print / save as PDF', run: printPlan, disabled: !hasItinerary, hint: 'Make a plan first' },
    { key: 'ics', label: 'Add to calendar (.ics)', run: addToCalendar, disabled: !hasItinerary, hint: 'Make a plan first' },
    { key: 'text', label: 'Copy itinerary as text', run: () => void copyText(), disabled: !hasItinerary, hint: 'Make a plan first' },
    { key: 'over', label: 'Start over', run: () => setConfirm(true) },
  ];

  const onKey = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close(true);
      return;
    }
    if (e.key === 'Tab') return; // the lookup switch and the privacy link follow the menu in the tab order; leaving the card closes it
    // arrow keys / Home / End walk the menu items only ("Start over" is the last one)
    const els = [...(wrap.current?.querySelectorAll<HTMLElement>('[role=menu] [role=menuitem]:not([aria-disabled=true])') ?? [])];
    const at = els.indexOf(document.activeElement as HTMLElement);
    const go = (i: number): void => {
      e.preventDefault();
      els[(i + els.length) % els.length]?.focus();
    };
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at < 0 ? -1 : at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(-1);
  };

  return (
    <div className="tmenu-wrap" ref={wrap}>
      <button
        ref={btn}
        type="button"
        className="tbtn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        Trip ▾
      </button>
      <span className="sr-only" role="status" aria-live="polite">
        {msg}
      </span>
      <input
        ref={file}
        type="file"
        className="sr-only"
        tabIndex={-1}
        aria-label="Open a Detour trip file"
        accept=".json,application/json"
        onChange={(e) => {
          void openFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      {open && (
        <div
          className="card tmenu"
          id={id}
          onKeyDown={onKey}
          onBlur={(e) => {
            const to = e.relatedTarget as Node | null;
            if (to && !wrap.current?.contains(to)) close();
          }}
        >
          {confirm ? (
            <div className="tconfirm" role="alertdialog" aria-label="Start over?">
              <p>
                <b>Clear this session?</b> Your places, selection and plan are removed from this browser. A saved trip file is not
                affected.
              </p>
              <div className="impacts">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    getEnricher().stop();
                    useStore.getState().startOver();
                    try {
                      sessionStorage.clear();
                    } catch {
                      /* storage blocked */
                    }
                    setMsg('Session cleared');
                    close();
                  }}
                >
                  Yes, start over
                </button>
                <button type="button" className="btn ghost" onClick={() => close(true)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <>
              <div role="menu" aria-label="Trip">
                {items.map((it) => (
                  <button
                    key={it.key}
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    aria-disabled={it.disabled || undefined}
                    title={it.disabled ? it.hint : undefined}
                    onClick={() => !it.disabled && it.run()}
                  >
                    {it.label}
                  </button>
                ))}
              </div>
              <div className="tprivacy">
                <div className="rowb">
                  <span id={`${id}-lk`}>
                    <b style={{ fontWeight: 600 }}>Look up place details online</b>
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={lookups.on && !lookups.forcedOff}
                    aria-labelledby={`${id}-lk`}
                    aria-describedby={`${id}-lkd`}
                    className={`tog ${lookups.on && !lookups.forcedOff ? 'on' : ''}`}
                    disabled={lookups.forcedOff}
                    onClick={() => setLookups(!lookups.on)}
                  />
                </div>
                <p className="mute" id={`${id}-lkd`}>
                  {lookups.forcedOff ? 'Switched off by the link (?enrich=off). ' : 'Sends the names and coordinates of the places you select to OpenStreetMap and Wikipedia. '}
                  <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer">
                    What is sent?
                  </a>
                </p>
              </div>
              <div className="tprivacy">
                <div className="rowb">
                  <span id={`${id}-av`}>
                    <b style={{ fontWeight: 600 }}>Use aerial views when no photo is found</b>
                  </span>
                  <button type="button" role="switch" aria-checked={aerialViews} aria-labelledby={`${id}-av`} aria-describedby={`${id}-avd`} className={`tog ${aerialViews ? 'on' : ''}`} onClick={() => setAerialViews(!aerialViews)} />
                </div>
                <p className="mute" id={`${id}-avd`}>
                  A satellite picture of the spot from Esri, loaded like a map tile (the tile containing the place is requested).
                </p>
              </div>
              <GoogleSection onSay={setMsg} />
              {manualText !== null && (
                <textarea className="tlink ttext" readOnly rows={5} value={manualText} aria-label="Itinerary as text" onFocus={(e) => e.currentTarget.select()} />
              )}
              {manual !== null && (
                <input ref={field} className="tlink" readOnly value={manual} aria-label="Share link" onFocus={(e) => e.currentTarget.select()} />
              )}
              <p className="mute tnote">{msg || 'Nothing is uploaded: files and links hold your trip.'}</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
