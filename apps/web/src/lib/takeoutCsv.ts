/**
 * Google Takeout "Saved" CSVs: one file per saved list (Takeout/Saved/<list name>.csv).
 *
 * Verified from public descriptions (no real file was available when this was written; only the starred
 * "Saved Places.json" was):
 *  - folder `Takeout/Saved/`, one CSV per list, file name = list name ("Want to go.csv", "Favourite places.csv",
 *    "Travel plans.csv", "Default list.csv", custom lists)  [ruk.ca "Want to go and Starred places are not the same";
 *    marcelbootsman.nl; github.com/d1820/GoogleMapExport2KML; github.com/gautamg795/google-maps-saved]
 *  - header `Title,Note,URL` or `Title,Note,URL,Comment` (also seen: `Title,Note,URL,Tags,Comment`); no coordinates
 *    [same sources]
 *  - localised exports: folder `Gespeichert/`, header `Titel,Notiz,URL,Tags`, UTF-8 BOM
 *    [github.com/cpesch/RouteConverter pull 529]
 *  - place URL `https://www.google.com/maps/place/<name>/data=!4m2!3m1!1s0x<hex>:0x<hex>`; the second hex number is the
 *    CID (decimal in `maps?cid=`)  [owner's brief, consistent with the ftid form used in Saved Places.json]
 * UNVERIFIED: Google's own Takeout help page was not checked; whether a description line can precede the header
 * (tolerated here); exact header words in languages other than English/German (columns are then matched by position
 * when the shape fits, and the URL column is detected by content); whether `Comment` or `Note` holds the user's text
 * (both are read, joined).
 */
import type { LatLng } from '@detour/shared';

/** RFC 4180-ish: quoted fields with commas, doubled quotes and newlines; CRLF/LF/CR; BOM; empty rows dropped. */
export function parseCsv(text: string): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  const endRow = (): void => {
    row.push(field);
    field = '';
    if (row.some((c) => c.trim() !== '')) rows.push(row);
    row = [];
  };
  while (i < src.length) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\r') {
      if (src[i + 1] === '\n') i++;
      endRow();
    } else if (c === '\n') endRow();
    else field += c;
    i++;
  }
  if (field !== '' || row.length > 0) endRow();
  return rows;
}

export interface CsvPlace {
  title: string;
  note: string;
  url: string;
  tags: string;
}

const URL_RE = /^https?:\/\/(?:www\.)?(?:google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl\/maps)/i;
export const looksLikeMapsUrl = (s: string): boolean => URL_RE.test(s.trim());

const HEAD = {
  title: /^(title|name|titel|nom|titolo|t[ií]tulo|naam|tytu[łl]|название|タイトル|标题|標題)$/i,
  note: /^(note|notes|notiz|notizen|remarque|nota|notatka|заметка|メモ|备注)$/i,
  url: /^(url|link|lien|enlace|ссылка)$/i,
  tags: /^(tags|tag|etiketten|[ée]tiquettes|etiquetas)$/i,
  comment: /^(comment|comments|kommentar|commentaire|comentario|komentarz|комментарий|コメント|评论)$/i,
};

/**
 * Rows of one list. The header row is found by name (English/German/French/...), else by content: the column whose
 * cells look like Maps URLs is the URL column, the first column is the title, the column before the URL is the note.
 */
export function parseListCsv(text: string): CsvPlace[] {
  const rows = parseCsv(text);
  if (rows.length === 0) return [];
  // header: the first row (within the first 3: a description line may precede it) that names Title/URL-ish columns
  let h = -1;
  for (let r = 0; r < Math.min(3, rows.length); r++) {
    const cells = rows[r]!.map((c) => c.trim());
    if (cells.length >= 2 && cells.some((c) => HEAD.title.test(c)) && cells.some((c) => HEAD.url.test(c))) {
      h = r;
      break;
    }
  }
  let col = { title: 0, note: -1, url: -1, tags: -1, comment: -1 };
  let body: string[][];
  if (h >= 0) {
    const cells = rows[h]!.map((c) => c.trim());
    const find = (re: RegExp): number => cells.findIndex((c) => re.test(c));
    col = { title: Math.max(0, find(HEAD.title)), note: find(HEAD.note), url: find(HEAD.url), tags: find(HEAD.tags), comment: find(HEAD.comment) };
    body = rows.slice(h + 1);
  } else {
    // unknown / localised header: detect the URL column by content, treat a first row without any URL as a header
    const first = rows[0]!;
    const hasUrl = (r: string[]): boolean => r.some((c) => looksLikeMapsUrl(c));
    body = hasUrl(first) ? rows : rows.slice(1);
    const sample = body.find(hasUrl);
    const url = sample ? sample.findIndex((c) => looksLikeMapsUrl(c)) : -1;
    col = { title: 0, note: url > 1 ? 1 : -1, url, tags: -1, comment: url >= 0 && (rows[0]?.length ?? 0) > url + 1 ? url + 1 : -1 };
  }
  const out: CsvPlace[] = [];
  for (const r of body) {
    const get = (i: number): string => (i >= 0 ? (r[i] ?? '').trim() : '');
    let url = get(col.url);
    if (!url) url = r.map((c) => c.trim()).find(looksLikeMapsUrl) ?? '';
    const title = get(col.title);
    if (!title && !url) continue;
    const note = [get(col.note), get(col.comment)].filter(Boolean).join('\n');
    out.push({ title, note, url, tags: get(col.tags) });
  }
  return out;
}

/** "0x14cab9bd:0xdeadbeefcafebabe" second half -> decimal CID (BigInt: values exceed 2^63). */
export function hexToCid(hex: string): string | undefined {
  const m = /^(?:0x)?([0-9a-f]{1,16})$/i.exec(hex.trim());
  return m ? BigInt(`0x${m[1]}`).toString() : undefined;
}

export interface CsvUrlInfo {
  cid?: string;
  ftid?: string;
  coords?: LatLng;
  /** Place name taken from the URL path / query (decoded). */
  name?: string;
}

const okLatLng = (lat: number, lng: number): boolean => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);

/** Everything a Takeout CSV URL gives away: ftid/cid, coordinates (`/search/lat,lng`, `@lat,lng,zoom`, `!3d..!4d..`, `?q=`), a name. */
export function parseCsvUrl(raw: string): CsvUrlInfo {
  const out: CsvUrlInfo = {};
  const url = raw.trim();
  if (!url) return out;
  const dec = (s: string): string => {
    try {
      return decodeURIComponent(s.replace(/\+/g, ' '));
    } catch {
      return s;
    }
  };
  const ft = /!1s(0x[0-9a-f]+:0x[0-9a-f]+)/i.exec(url) ?? /[?&]ftid=(0x[0-9a-f]+:0x[0-9a-f]+)/i.exec(url);
  if (ft?.[1]) {
    out.ftid = ft[1].toLowerCase();
    const cid = hexToCid(out.ftid.split(':')[1] ?? '');
    if (cid) out.cid = cid;
  }
  const cidQ = /[?&]cid=(\d+)/.exec(url);
  if (cidQ?.[1]) out.cid = cidQ[1];
  const d = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(url);
  const at = /\/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,|\/|$)/.exec(url);
  const search = /\/maps\/search\/(?:\?api=1&query=)?(-?\d+(?:\.\d+)?)[, ]+(-?\d+(?:\.\d+)?)(?:[/?#]|$)/.exec(url);
  const q = /[?&](?:q|query|destination)=([^&#]+)/.exec(url);
  const qc = q?.[1] ? /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(dec(q[1])) : null;
  for (const m of [d, search, qc, at]) {
    if (!m) continue;
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    if (okLatLng(lat, lng)) {
      out.coords = { lat, lng };
      break;
    }
  }
  const pl = /\/maps\/place\/([^/@?#]+)/.exec(url);
  if (pl?.[1]) out.name = dec(pl[1]);
  else if (q?.[1] && !qc) out.name = dec(q[1]);
  else {
    const s = /\/maps\/search\/([^/@?#]+)/.exec(url);
    if (s?.[1] && !out.coords) out.name = dec(s[1]);
  }
  if (out.name && /^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/.test(out.name)) delete out.name;
  return out;
}
