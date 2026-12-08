import { prepareWorld, type PreparedCountry, type WorldCollection, type WorldFeature } from '../lib/geo';

let worldPromise: Promise<WorldCollection> | undefined;
const hires = new Map<string, Promise<WorldFeature | null>>();
let prepared: PreparedCountry[] | undefined;

/** world.json is ~1.4 MB: fetched lazily, once. */
export function loadWorld(): Promise<WorldCollection> {
  worldPromise ??= fetch(`${import.meta.env.BASE_URL}borders/world.json`).then((r) => {
    if (!r.ok) throw new Error(`world.json: ${r.status}`);
    return r.json() as Promise<WorldCollection>;
  });
  worldPromise.catch(() => {
    worldPromise = undefined;
  });
  return worldPromise;
}

export async function loadPreparedWorld(): Promise<PreparedCountry[]> {
  const w = await loadWorld();
  prepared ??= prepareWorld(w);
  return prepared;
}

/** Higher-resolution border for one country, cached in memory. */
export function loadBorder(code: string): Promise<WorldFeature | null> {
  let p = hires.get(code);
  if (!p) {
    p = fetch(`${import.meta.env.BASE_URL}borders/${code}.json`)
      .then((r) => (r.ok ? (r.json() as Promise<WorldFeature>) : null))
      .catch(() => null);
    hires.set(code, p);
  }
  return p;
}
