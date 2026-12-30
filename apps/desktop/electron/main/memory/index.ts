// A project's Claude memory, for the Memory screen.
//
// NOTE: Read-only. The renderer names a project by slug and a memory by file
// name. The folder is resolved here, from the folder links this process wrote
// down, so no renderer can point a read at a file of its choosing. No channel
// writes.
import { stat } from "node:fs/promises";
import {
  isMemoryFile,
  type MemoryFile,
  type MemoryList,
  memoryChannels,
} from "../../../shared/memory";
import { broadcast, handle } from "../ipc";
import { revealFolder } from "../projects/folder-chooser";
import { resolveDir } from "./claude-dir";
import { listMemory, readMemory, watchMemory } from "./read";
import { registerRules } from "./rules";

const exists = (path: string) =>
  stat(path).then(
    (info) => info.isDirectory(),
    () => false,
  );

/**
 * One watch per project that has been listed (FE-36/D11).
 *
 * A watch restarts when its folder changes or appears. Capped at
 * `WATCH_LIMIT`, because the rail lists every project it shows.
 */
const watching = new Map<
  string,
  { dir: string; existed: boolean; stop: () => void }
>();
const WATCH_LIMIT = 4;

function unwatch(project: string): void {
  watching.get(project)?.stop();
  watching.delete(project);
}

function watchProject(project: string, dir: string, existed: boolean) {
  const current = watching.get(project);
  if (current?.dir === dir && current.existed === existed) return;
  unwatch(project);
  if (watching.size >= WATCH_LIMIT) {
    const [oldest] = watching.keys();
    if (oldest !== undefined) unwatch(oldest);
  }
  const stop = watchMemory(dir, () =>
    broadcast(memoryChannels.changed, { project }),
  );
  watching.set(project, { dir, existed, stop });
}

async function list(project: string): Promise<MemoryList> {
  const { folder, dir } = await resolveDir(project);
  if (!folder || !dir) {
    unwatch(project);
    return { folder: null, dir: null, entries: [], truncated: false };
  }
  const listed = await listMemory(dir);
  watchProject(project, dir, listed !== null);
  return {
    folder,
    dir,
    entries: listed?.entries ?? [],
    truncated: listed?.truncated ?? false,
  };
}

async function read(project: string, file: string): Promise<MemoryFile> {
  const { dir } = await resolveDir(project);
  if (!dir) throw new Error("This project has no folder on this machine.");
  return readMemory(dir, file);
}

async function reveal(project: string): Promise<void> {
  const { dir } = await resolveDir(project);
  if (!dir || !(await exists(dir)))
    throw new Error("Claude has not saved any memory for this project yet.");
  await revealFolder(dir);
}

function projectArg(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 200)
    throw new Error("A project is required");
  return value;
}

export function registerMemory(devUrl?: string): void {
  // PD-14: the rules on the same screen; those the user does change.
  registerRules(devUrl);
  handle(memoryChannels.list, devUrl, (args) => {
    if (args.length !== 1) throw new Error("list takes one project");
    return list(projectArg(args[0]));
  });
  handle(memoryChannels.read, devUrl, (args) => {
    if (args.length !== 2) throw new Error("read takes a project and a file");
    if (!isMemoryFile(args[1])) throw new Error("That is not a memory file.");
    return read(projectArg(args[0]), args[1]);
  });
  handle(memoryChannels.reveal, devUrl, (args) => {
    if (args.length !== 1) throw new Error("reveal takes one project");
    return reveal(projectArg(args[0]));
  });
}
