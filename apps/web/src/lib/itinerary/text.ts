/** The itinerary as plain text that reads well pasted into a chat message. Google-derived content is left out (see model.ts). */
import type { Itinerary, ItRow } from './model';
import { linkLabel } from './mapsLinks';

const rowLine = (r: ItRow): string | null => {
  switch (r.kind) {
    case 'start':
      return `${r.timeText}  Leave ${r.name}`;
    case 'end':
      return `${r.timeText}  Back at ${r.name}`;
    case 'meal':
      return `${r.timeText}  ${r.label} (${r.durationMin} min)`;
    case 'leg':
      return r.back ? `        ${r.text} to ${r.toName}` : null;
    case 'stop': {
      const meta = [r.typeLabel, r.dwellText].filter(Boolean).join(', ');
      const lines = [`${r.arriveText}  ${r.name}${meta ? ` (${meta})` : ''}`];
      if (r.legText) lines.unshift(`        ${r.legText}`);
      for (const w of r.warnings) lines.push(`        ! ${w}`);
      return lines.join('\n');
    }
  }
};

export function itineraryText(it: Itinerary): string {
  const out: string[] = [it.title, it.dateRange, ''];
  for (const d of it.days) {
    out.push(`Day ${d.index + 1} · ${d.dateLabel}${d.weather ? ` · ${d.weather}` : ''}`);
    if (d.stops.length === 0) out.push('  A free day.');
    for (const r of d.rows) {
      const l = rowLine(r);
      if (l) out.push(...l.split('\n').map((x) => `  ${x}`));
    }
    for (const l of d.links) out.push(`  ${l.parts > 1 ? linkLabel(l) : 'Map'}: ${l.url}`);
    out.push('');
  }
  if (it.leftover.length > 0) out.push(`Didn't fit: ${it.leftover.map((p) => p.name).join(', ')}`, '');
  out.push('Made with Detour (no account, nothing uploaded).');
  return out.join('\n');
}
