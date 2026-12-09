import type { Mode } from '@detour/shared';

/** A leg of the current plan: the pair and the mode it is timed in. (Its own module: the store needs it, the router code not.) */
export interface PlanLeg {
  fromId: string;
  toId: string;
  mode: Mode;
}

/** Every leg shown in a plan: stops' incoming legs and each day's way back. */
export function legsOfPlan(plan: { days: Array<{ stops: Array<{ legIn: PlanLeg }>; legBack: PlanLeg }> } | null): PlanLeg[] {
  if (!plan) return [];
  return plan.days.flatMap((d) => [...d.stops.map((s) => s.legIn), d.legBack]).filter((l) => l.fromId !== l.toId);
}
