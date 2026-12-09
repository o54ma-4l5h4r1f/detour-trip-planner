import { useStore } from '../state/store';
import { requestPrint } from '../lib/itinerary/print';

/** "Print / save as PDF" on the Plan overview. */
export function PrintButton() {
  const has = useStore((s) => !!s.plan && s.plan.days.length > 0);
  if (!has) return null;
  return (
    <button type="button" className="link" data-testid="print-plan" onClick={() => void requestPrint()}>
      Print / save as PDF
    </button>
  );
}
