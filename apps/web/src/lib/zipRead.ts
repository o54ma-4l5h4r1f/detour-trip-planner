/**
 * Minimal zip reader for Google Takeout archives (no dependency): central directory + stored (0) or deflate (8)
 * entries, inflated with the browser's DecompressionStream('deflate-raw'). Zip64 archives and other methods are
 * reported as unsupported. Only entries whose path passes `want` are inflated; nothing else is ever read.
 */
export class ZipUnsupported extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipUnsupported';
  }
}

export interface ZipEntry {
  path: string;
  method: number;
  compSize: number;
  size: number;
  offset: number;
}

const MAX_ENTRY_BYTES = 200 * 1024 * 1024;

export function listZip(buf: Uint8Array): ZipEntry[] {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipUnsupported('This does not look like a zip file.');
  const count = v.getUint16(eocd + 10, true);
  const cdSize = v.getUint32(eocd + 12, true);
  const cdOff = v.getUint32(eocd + 16, true);
  if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) throw new ZipUnsupported('This zip is too large (zip64). Please unzip it first and drop the files or the Saved folder.');
  const out: ZipEntry[] = [];
  let p = cdOff;
  const dec = new TextDecoder('utf-8');
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || v.getUint32(p, true) !== 0x02014b50) throw new ZipUnsupported('The zip file is damaged.');
    const flags = v.getUint16(p + 8, true);
    const method = v.getUint16(p + 10, true);
    const compSize = v.getUint32(p + 20, true);
    const size = v.getUint32(p + 24, true);
    const nameLen = v.getUint16(p + 28, true);
    const extraLen = v.getUint16(p + 30, true);
    const commentLen = v.getUint16(p + 32, true);
    const offset = v.getUint32(p + 42, true);
    const path = dec.decode(buf.subarray(p + 46, p + 46 + nameLen)).replace(/\\/g, '/');
    if (flags & 1) throw new ZipUnsupported('This zip is password protected. Please unzip it first.');
    out.push({ path, method, compSize, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

export async function readEntry(buf: Uint8Array, e: ZipEntry): Promise<Uint8Array> {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (e.size > MAX_ENTRY_BYTES) throw new ZipUnsupported('A file in the zip is too large.');
  if (v.getUint32(e.offset, true) !== 0x04034b50) throw new ZipUnsupported('The zip file is damaged.');
  const start = e.offset + 30 + v.getUint16(e.offset + 26, true) + v.getUint16(e.offset + 28, true);
  const data = buf.subarray(start, start + e.compSize);
  if (e.method === 0) return data;
  if (e.method !== 8) throw new ZipUnsupported(`This zip uses a compression method (${e.method}) that Detour cannot read in the browser. Please unzip it first and drop the files or the Saved folder.`);
  if (typeof DecompressionStream === 'undefined') throw new ZipUnsupported('This browser cannot unzip files. Please unzip it first and drop the files or the Saved folder.');
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The three kinds of files Detour reads from a Takeout, by path (anywhere in the archive or folder). */
export type TakeoutKind = 'starred' | 'labelled' | 'list';

export function classifyPath(path: string): { kind: TakeoutKind; list?: string } | null {
  const p = path.replace(/\\/g, '/');
  const file = p.split('/').pop() ?? '';
  if (/^saved places\.json$/i.test(file)) return { kind: 'starred' };
  if (/^label?led places\.json$/i.test(file)) return { kind: 'labelled' };
  // localised "Saved" folder names (Gespeichert, Enregistré, Guardado ...) are not known: any .csv directly below a
  // folder named like Saved is a list; other CSVs of other products are skipped by the folder check
  if (/\.csv$/i.test(file) && /(^|\/)(saved|gespeichert|enregistr[ée]s?|guardados?|salvati|opgeslagen|zapisane|сохраненное|保存済み|已保存)\/[^/]+\.csv$/i.test(p)) {
    return { kind: 'list', list: file.replace(/\.csv$/i, '') };
  }
  return null;
}

export interface TakeoutFile {
  kind: TakeoutKind;
  /** List name (file name without .csv) for CSVs. */
  list?: string;
  text: string;
}

/** Read the wanted files out of a zip; everything else stays unread. */
export async function readTakeoutZip(buf: Uint8Array): Promise<TakeoutFile[]> {
  const files: TakeoutFile[] = [];
  const dec = new TextDecoder('utf-8');
  for (const e of listZip(buf)) {
    const c = classifyPath(e.path);
    if (!c || e.path.endsWith('/')) continue;
    files.push({ kind: c.kind, ...(c.list ? { list: c.list } : {}), text: dec.decode(await readEntry(buf, e)) });
  }
  return files;
}
