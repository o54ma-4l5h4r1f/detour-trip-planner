import { getEngine } from '../../state/engine';
import type { LegSource } from './legs';

/** Real road times when the engine already holds them for both points, else the straight-line estimate. */
export const engineLeg: LegSource = (a, b) => {
  const t = getEngine().travel;
  const m = t.best([
    { id: 'disc:a', coords: a },
    { id: 'disc:b', coords: b },
  ]);
  return {
    walkSec: m.walkSec[0]![1]!,
    driveSec: m.driveSec[0]![1]!,
    walkM: m.walkM[0]![1]!,
    driveM: m.driveM[0]![1]!,
    real: t.isReal('disc:a', 'disc:b'),
  };
};
