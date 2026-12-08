/** Per-day route / pin colours from the design prototype (cycled when a trip has more than 10 days). */
export const DAYC = ['#d9481f', '#2f6fd0', '#23946a', '#8b54d6', '#c98a12', '#168f96', '#cf3f78', '#5f7f26', '#7a5a3c', '#44506b'] as const;
export const dayColour = (d: number): string => DAYC[((d % DAYC.length) + DAYC.length) % DAYC.length]!;

export const MIN_DAYS = 1;
export const MAX_DAYS = 10;
/** Steps that show the trip on the map (Discover shares the border treatment). */
export const PLANNING_STEPS = ['setup', 'plan'] as const;
