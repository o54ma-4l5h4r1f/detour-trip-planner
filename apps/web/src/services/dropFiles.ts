import type { PickedFile } from './importFile';

interface FsEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
  file?: (ok: (f: File) => void, err: (e: unknown) => void) => void;
  createReader?: () => { readEntries: (ok: (e: FsEntry[]) => void, err: (e: unknown) => void) => void };
}

const MAX_FILES = 5000;

async function walk(e: FsEntry, out: PickedFile[]): Promise<void> {
  if (out.length >= MAX_FILES) return;
  if (e.isFile && e.file) {
    const file = await new Promise<File>((ok, err) => e.file!(ok, err));
    out.push({ file, path: e.fullPath.replace(/^\//, '') });
  } else if (e.isDirectory && e.createReader) {
    const r = e.createReader();
    for (;;) {
      const batch = await new Promise<FsEntry[]>((ok, err) => r.readEntries(ok, err)); // returns <= 100 per call
      if (batch.length === 0) break;
      for (const c of batch) await walk(c, out);
    }
  }
}

/** Files and folders dropped on the page (webkitGetAsEntry); falls back to the plain file list. */
export async function filesFromDrop(dt: DataTransfer): Promise<PickedFile[]> {
  const out: PickedFile[] = [];
  const entries = [...dt.items].map((i) => (i.kind === 'file' ? ((i as unknown as { webkitGetAsEntry?: () => FsEntry | null }).webkitGetAsEntry?.() ?? null) : null));
  if (entries.length > 0 && entries.every((e) => e)) {
    try {
      for (const e of entries) await walk(e as FsEntry, out);
      return out;
    } catch {
      out.length = 0;
    }
  }
  return [...dt.files].map((file) => ({ file, path: file.name }));
}

/** Files from an <input type=file> (multiple, or a folder via webkitdirectory). */
export const filesFromInput = (list: FileList | null): PickedFile[] =>
  [...(list ?? [])].map((file) => ({ file, path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name }));
