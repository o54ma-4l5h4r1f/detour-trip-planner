/**
 * Wikidata classes (P31 values) -> Detour categories.
 *
 * Why a static table: asking SPARQL for `P31/P279*` membership of root classes took 15-40 s for a 5 km radius in
 * a dense city (measured 2026-12), the direct `P31` query 1-6 s. The table was generated once from the ~260 most
 * frequent P31 classes of notable (>= 3 sitelinks) items within 4 km of twelve city centres on six continents and
 * curated by hand: anything not listed (and not rescued by `LABEL_RULES`) is dropped, which is the junk filter for
 * empires, events, people, organisations, administrative areas, streets, stations of a metro, schools ...
 *
 * Every value is an OSM-style tag string (`key=value+key=value`, optional `@N` = minimum sitelinks for generic
 * classes like skyscraper), so `tagsToCategory`, `typicalVisitMinutes` and `isIndoor` of the OSM provider drive
 * category, visit time and indoor/outdoor and the two sources cannot drift apart.
 * ORDER MATTERS: when an item has several classes the earliest entry wins.
 */
import type { Category } from '@detour/shared';
import { isIndoor, tagsToCategory, typicalVisitMinutes, type Tags } from '../osm/tags';

export interface ClassInfo {
  tags: Tags;
  minLinks: number;
  /** Position in the table (lower wins). */
  rank: number;
}

const MUSEUM = 'tourism=museum';
const WORSHIP = 'amenity=place_of_worship';
const SIGHT = 'tourism=attraction';

/** QID -> tags. The comment after each entry is the English label of the class. */
const TABLE: ReadonlyArray<readonly [qid: string, tags: string]> = [
  // museums and galleries
  ['Q33506', MUSEUM], // museum
  ['Q207694', MUSEUM], // art museum
  ['Q17431399', MUSEUM], // national museum
  ['Q3329412', MUSEUM], // archaeological museum
  ['Q16735822', MUSEUM], // history museum
  ['Q97662266', MUSEUM], // museum of modern art
  ['Q614316', MUSEUM], // private museum
  ['Q2087181', MUSEUM], // historic house museum
  ['Q2772772', MUSEUM], // military museum
  ['Q866133', MUSEUM], // university museum
  ['Q118987801', MUSEUM], // specialized museum
  ['Q115154402', MUSEUM], // independent museum
  ['Q112132548', MUSEUM], // archaeological artifact museum
  ['Q3867560', MUSEUM], // Italian national museum
  ['Q124830411', MUSEUM], // museum of the Italian Ministry of Culture
  ['Q124830213', MUSEUM], // museum of a public entity
  ['Q24699794', MUSEUM], // museum building
  ['Q575727', MUSEUM], // museum ship
  ['Q1007870', 'tourism=gallery'], // art gallery
  // places of worship
  ['Q32815', WORSHIP], // mosque
  ['Q1454820', WORSHIP], // congregational mosque
  ['Q16970', WORSHIP], // church building
  ['Q2977', WORSHIP], // cathedral
  ['Q56242215', WORSHIP], // Catholic cathedral
  ['Q120560', WORSHIP], // minor basilica
  ['Q1649443', WORSHIP], // national church
  ['Q1088552', WORSHIP], // Catholic church building
  ['Q2031836', WORSHIP], // Eastern Orthodox church building
  ['Q317557', WORSHIP], // parish church
  ['Q108325', WORSHIP], // chapel
  ['Q44539', WORSHIP], // temple
  ['Q5393308', WORSHIP], // Buddhist temple
  ['Q427287', WORSHIP], // wat
  ['Q845945', WORSHIP], // Shinto shrine
  ['Q34627', WORSHIP], // synagogue
  ['Q44613', WORSHIP], // monastery
  ['Q580499', WORSHIP], // oratory
  ['Q19899465', WORSHIP], // former church building
  // heritage
  ['Q4989906', 'historic=monument'], // monument
  ['Q839954', 'historic=archaeological_site'], // archaeological site
  ['Q14752696', 'historic=archaeological_site'], // ancient Roman structure
  ['Q867143', 'historic=archaeological_site'], // Roman temple
  ['Q782970', 'historic=archaeological_site'], // domus
  ['Q109607', 'historic=ruins'], // ruins
  ['Q16560', 'historic=palace'], // palace
  ['Q53536964', 'historic=palace'], // royal palace
  ['Q15848826', 'historic=palace'], // city palace
  ['Q2651004', 'historic=yes'], // Palazzo
  ['Q23413', 'historic=castle'], // castle
  ['Q57831', 'historic=castle'], // fortress
  ['Q1081138', 'historic=yes'], // historic site
  ['Q35112127', 'historic=yes'], // historic building
  ['Q2319498', 'historic=yes'], // architectural landmark
  ['Q1497375', 'historic=yes'], // architectural ensemble
  ['Q15243209', 'historic=yes@6'], // historic district
  ['Q143912', 'historic=monument'], // triumphal arch
  ['Q170980', 'historic=monument'], // obelisk
  ['Q1930585', 'historic=monument'], // victory column
  ['Q575759', 'historic=memorial'], // war memorial
  ['Q5003624', 'historic=memorial'], // memorial
  ['Q82117', 'historic=city_gate'], // city gate
  ['Q53060', 'historic=city_gate@6'], // gate
  ['Q838159', 'historic=tomb'], // turbe
  ['Q381885', 'historic=tomb'], // tomb
  ['Q162875', 'historic=tomb'], // mausoleum
  ['Q172896', 'historic=tomb'], // catacombs
  ['Q71974', 'historic=yes'], // kulliye
  ['Q132834', 'historic=yes'], // madrasa
  ['Q186347', 'historic=yes'], // caravanserai
  ['Q28077', 'historic=yes'], // hammam
  ['Q1802963', 'historic=yes@6'], // mansion
  ['Q3950', 'historic=yes@6'], // villa
  ['Q483453', 'historic=yes'], // fountain
  ['Q179700', 'tourism=artwork'], // statue
  ['Q860861', 'tourism=artwork'], // sculpture
  ['Q22669139', 'tourism=artwork'], // fresco
  // bridges and landmarks
  ['Q12280', 'historic=bridge@6'], // bridge
  ['Q537127', 'historic=bridge@6'], // road bridge
  ['Q158438', 'historic=bridge@6'], // arch bridge
  ['Q12042110', 'historic=bridge@6'], // steel bridge
  ['Q1210334', 'historic=bridge@6'], // railway bridge
  ['Q863454', `${SIGHT}@8`], // pier
  ['Q11303', `${SIGHT}@15`], // skyscraper
  ['Q40357', `${SIGHT}@8`], // prison
  ['Q174782', SIGHT], // square
  ['Q2026833', 'leisure=garden'], // garden square
  // viewpoints
  ['Q6017969', 'tourism=viewpoint'], // viewpoint
  ['Q12518', 'man_made=tower+tourism=attraction'], // tower
  ['Q39715', 'man_made=tower+tourism=attraction'], // lighthouse
  // performing arts and libraries
  ['Q24354', 'amenity=theatre'], // theatre building
  ['Q235065', 'amenity=theatre'], // Broadway theatre
  ['Q153562', 'amenity=theatre'], // opera house
  ['Q1060829', 'amenity=theatre'], // concert hall
  ['Q64654999', 'amenity=theatre'], // former theater
  ['Q41253', 'amenity=cinema'], // movie theater
  ['Q3469910', 'amenity=arts_centre'], // performing arts center
  ['Q1329623', 'amenity=arts_centre'], // cultural center
  ['Q8719053', 'amenity=arts_centre@6'], // music venue
  ['Q7075', 'amenity=library'], // library
  ['Q28564', 'amenity=library'], // public library
  ['Q22806', 'amenity=library'], // national library
  ['Q856584', 'amenity=library'], // library building
  // nature
  ['Q22698', 'leisure=park'], // park
  ['Q22746', 'leisure=park'], // urban park
  ['Q95977092', 'leisure=park'], // Tokyo metropolitan park
  ['Q1107656', 'leisure=garden'], // garden
  ['Q167346', 'leisure=garden'], // botanical garden
  ['Q46169', 'boundary=national_park'], // national park
  ['Q473972', 'leisure=nature_reserve'], // protected area
  ['Q8502', 'natural=peak'], // mountain
  ['Q54050', 'natural=peak@6'], // hill
  ['Q8072', 'natural=volcano'], // volcano
  ['Q40080', 'natural=beach'], // beach
  ['Q39594', 'natural=bay@6'], // bay
  ['Q23397', 'natural=bay@8'], // lake
  ['Q34038', 'natural=waterfall'], // waterfall
  // activities
  ['Q43501', 'tourism=zoo'], // zoo
  ['Q2281788', 'tourism=aquarium'], // aquarium
  ['Q194195', 'tourism=theme_park'], // amusement park
  ['Q483110', 'sport=yes'], // stadium
  ['Q1076486', 'sport=yes'], // sports venue
  ['Q1154710', 'sport=yes'], // association football venue
  ['Q682943', 'sport=yes@6'], // cricket field
  // shopping
  ['Q11315', 'shop=mall'], // shopping center
  ['Q216107', 'shop=department_store'], // department store
  ['Q330284', 'amenity=marketplace'], // marketplace
  ['Q37654', 'amenity=marketplace'], // market
  ['Q11835431', 'amenity=marketplace'], // bazaar
  ['Q21000333', 'shop=yes@6'], // shopping street
  ['Q213441', 'shop=yes@8'], // shop
  // food and drink
  ['Q11707', 'amenity=restaurant'], // restaurant
  ['Q30022', 'amenity=cafe'], // cafe
  ['Q212198', 'amenity=pub'], // pub
  ['Q187456', 'amenity=bar'], // bar
  ['Q622425', 'amenity=bar@6'], // nightclub
  ['Q1684522', 'amenity=bar@6'], // jazz club
  // transport and stay
  ['Q55488', 'railway=station'], // railway station
  ['Q55485', 'railway=station'], // dead-end railway station
  ['Q1248784', 'aeroway=aerodrome'], // airport
  ['Q27686', 'tourism=hotel@8'], // hotel
  ['Q63099748', 'tourism=hotel@8'], // hotel building
];

const parse = (v: string): { tags: Tags; minLinks: number } => {
  const [body = '', min] = v.split('@');
  const tags: Tags = {};
  for (const kv of body.split('+')) {
    const [k = '', val = ''] = kv.split('=');
    tags[k] = val;
  }
  return { tags, minLinks: min ? Number(min) : 0 };
};

export const CLASS_TABLE: ReadonlyMap<string, ClassInfo> = new Map(
  TABLE.map(([qid, v], rank) => [qid, { ...parse(v), rank }] as const),
);

/** Class labels that are never a visitable place (checked before the keyword fallback). */
const LABEL_EXCLUDE =
  /\b(station|stop|road|street|avenue|boulevard|neighbou?rhood|district|municipality|city|town|village|organi[sz]ation|company|business|university|school|college|institute|event|battle|siege|election|ceremony|season|award|festival|attack|massacre|accident|murder|assassination|country|state|empire|dynasty|kingdom|human|publisher|agency|destroyed|demolished|former|fictional|ward|quarter|settlement|island|river|canal)\b/i;

/** Keyword fallback for classes missing from the table: label regex -> tags. First match wins. */
const LABEL_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(museum|gallery)\b/i, MUSEUM],
  [/\b(church|cathedral|basilica|chapel|mosque|synagogue|temple|shrine|monastery|abbey|pagoda)\b/i, WORSHIP],
  [/\b(palace)\b/i, 'historic=palace'],
  [/\b(castle|fortress|citadel)\b/i, 'historic=castle'],
  [/\b(ruins|archaeological)\b/i, 'historic=archaeological_site'],
  [/\b(monument|memorial|mausoleum|tomb|obelisk|triumphal arch)\b/i, 'historic=monument'],
  [/\b(park|garden)\b/i, 'leisure=park'],
  [/\b(beach)\b/i, 'natural=beach'],
  [/\b(waterfall)\b/i, 'natural=waterfall'],
  [/\b(mountain|peak|volcano)\b/i, 'natural=peak'],
  [/\b(zoo|aquarium)\b/i, 'tourism=zoo'],
  [/\b(amusement park|theme park)\b/i, 'tourism=theme_park'],
  [/\b(theatre|theater|opera house|concert hall)\b/i, 'amenity=theatre'],
  [/\b(market|bazaar)\b/i, 'amenity=marketplace'],
  [/\b(shopping (center|centre|mall))\b/i, 'shop=mall'],
  [/\b(restaurant)\b/i, 'amenity=restaurant'],
  [/\b(caf[eé]|coffeehouse)\b/i, 'amenity=cafe'],
  [/\b(lighthouse|observation tower)\b/i, 'man_made=tower+tourism=attraction'],
];

/** Tags for a label that is not in the table, or null. Only used with the item's own class labels. */
export function tagsFromClassLabel(label: string): Tags | null {
  if (!label || LABEL_EXCLUDE.test(label)) return null;
  for (const [re, v] of LABEL_RULES) if (re.test(label)) return parse(v).tags;
  return null;
}

export interface ClassPick {
  tags: Tags;
  category: Category;
  providerTypes: string[];
  visitMinutes: number;
  indoor: boolean;
}

/**
 * Best class of an item. `classes` = [qid, english label?] pairs, `links` = its sitelink count (generic classes need
 * a minimum). Returns null when no class is a visitable place: the item is junk and must be dropped.
 */
export function pickClass(classes: ReadonlyArray<readonly [qid: string, label?: string]>, links: number): ClassPick | null {
  let best: ClassInfo | null = null;
  for (const [qid] of classes) {
    const c = CLASS_TABLE.get(qid);
    if (c && links >= c.minLinks && (!best || c.rank < best.rank)) best = c;
  }
  let tags = best?.tags ?? null;
  if (!tags && !classes.some(([q]) => CLASS_TABLE.has(q))) {
    for (const [, label] of classes) {
      const t = label ? tagsFromClassLabel(label) : null;
      if (t) {
        tags = t;
        break;
      }
    }
  }
  if (!tags) return null;
  const category = tagsToCategory(tags);
  if (category === 'other') return null;
  return {
    tags,
    category,
    providerTypes: Object.entries(tags).map(([k, v]) => `${k}=${v}`),
    visitMinutes: typicalVisitMinutes(tags, category),
    indoor: isIndoor(tags),
  };
}

// ───────────── Wikipedia short descriptions ─────────────

/** Descriptions of pages that are not places (events, people, organisations, former states, areas ...). */
const DESC_EXCLUDE =
  /\b(event|election|contest|competition|championship|tournament|battle|siege|empire|former (country|state|city)|historical (state|region|country)|dynasty|kingdom|district|neighbou?rhood|municipality|quarter|city in|town in|village in|company|corporation|organi[sz]ation|born|footballer|politician|singer|actor|actress|writer|poet|painter|architect|film|album|song|novel|television|series|disaster|attack|massacre|earthquake|treaty|riot|uprising|revolution|season|newspaper|species|language)\b/i;

const DESC_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(museum|art gallery)\b/i, MUSEUM],
  [/\b(mosque|church|cathedral|basilica|chapel|synagogue|temple|shrine|monastery|abbey)\b/i, WORSHIP],
  [/\b(palace)\b/i, 'historic=palace'],
  [/\b(castle|fortress|fort|citadel)\b/i, 'historic=castle'],
  [/\b(ruins|archaeological)\b/i, 'historic=archaeological_site'],
  [/\b(monument|memorial|mausoleum|tomb|obelisk|statue|column|fountain|gate|historic (building|site|house|structure|landmark))\b/i, 'historic=monument'],
  [/\b(tower|lighthouse)\b/i, 'man_made=tower+tourism=attraction'],
  [/\b(viewpoint|lookout|observation)\b/i, 'tourism=viewpoint'],
  [/\b(bridge)\b/i, 'historic=bridge'],
  [/\b(park|garden|gardens)\b/i, 'leisure=park'],
  [/\b(beach|bay)\b/i, 'natural=beach'],
  [/\b(waterfall)\b/i, 'natural=waterfall'],
  [/\b(mountain|hill|peak|volcano)\b/i, 'natural=peak'],
  [/\b(square|plaza)\b/i, SIGHT],
  [/\b(bazaar|market|marketplace)\b/i, 'amenity=marketplace'],
  [/\b(shopping (mall|centre|center)|department store)\b/i, 'shop=mall'],
  [/\b(theatre|theater|opera house|concert hall)\b/i, 'amenity=theatre'],
  [/\b(zoo|aquarium)\b/i, 'tourism=zoo'],
  [/\b(amusement park|theme park)\b/i, 'tourism=theme_park'],
  [/\b(stadium|arena)\b/i, 'sport=yes'],
  [/\b(library)\b/i, 'amenity=library'],
  [/\b(restaurant)\b/i, 'amenity=restaurant'],
  [/\b(caf[eé])\b/i, 'amenity=cafe'],
  [/\b(railway station|train station)\b/i, 'railway=station'],
  [/\b(tourist attraction|landmark|hammam|turkish bath|public baths?|bathhouse|caravanserai|madrasa|medrese|cistern|hippodrome|circus|amphitheat(er|re)|forum|aqueduct|kiosk|pavilion|pagoda|shrine)\b/i, SIGHT],
];

/** Provisional classification of a Wikipedia short description; null = not a place we can classify (drop). */
export function pickFromDescription(desc: string | undefined): ClassPick | null {
  const d = desc?.trim();
  if (!d || DESC_EXCLUDE.test(d)) return null;
  for (const [re, v] of DESC_RULES) {
    if (!re.test(d)) continue;
    const tags = parse(v).tags;
    const category = tagsToCategory(tags);
    if (category === 'other') return null;
    return { tags, category, providerTypes: Object.entries(tags).map(([k, val]) => `${k}=${val}`), visitMinutes: typicalVisitMinutes(tags, category), indoor: isIndoor(tags) };
  }
  return null;
}
