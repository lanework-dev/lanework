// The one file History is narrowed to, as its URLs carry it (FE-282):
// `/w/<slug>/history/<sha>?file=src%2Fapp.ts&folder=1`. Here, and not beside
// the list, because the route's `validateSearch` needs it.

/** A file whose commits History shows alone. */
export interface HistoryFile {
  /** From the repository's top, as git names it. */
  path: string;
  /** The project's linked folder it is in, by index; 0 is the primary. */
  folder: number;
}

export interface HistorySearch {
  file?: string;
  /** Left out for the primary folder. */
  folder?: number;
}

/** Reads the search of a History URL. What is not valid is dropped. */
export function parseHistorySearch(
  raw: Record<string, unknown>,
): HistorySearch {
  const { file, folder } = raw;
  if (typeof file !== "string" || !file || file.length > 4_096) return {};
  return typeof folder === "number" &&
    Number.isInteger(folder) &&
    folder > 0 &&
    folder <= 255
    ? { file, folder }
    : { file };
}

/** The search that shows `file` alone; the whole History for null. */
export function historySearch(file: HistoryFile | null): HistorySearch {
  if (!file) return {};
  return file.folder > 0
    ? { file: file.path, folder: file.folder }
    : { file: file.path };
}

/** The file a search names, or null for the whole History. */
export function historyFileOf(search: HistorySearch): HistoryFile | null {
  return search.file ? { path: search.file, folder: search.folder ?? 0 } : null;
}

export function sameHistoryFile(
  a: HistoryFile | null,
  b: HistoryFile | null,
): boolean {
  return a?.path === b?.path && a?.folder === b?.folder;
}

/**
 * `href` with a History URL's file left out: what coming back to a project
 * opens. A commit of a second folder goes too, as only the file names it.
 */
export function withoutHistoryFile(href: string): string {
  const url = new URL(href, "app://lanework");
  const history = /^\/w\/[^/]+\/history(?=\/|$)/.exec(url.pathname)?.[0];
  if (!history || !url.searchParams.has("file")) return href;
  const path = url.searchParams.has("folder") ? history : url.pathname;
  url.searchParams.delete("file");
  url.searchParams.delete("folder");
  return `${path}${url.search}${url.hash}`;
}
