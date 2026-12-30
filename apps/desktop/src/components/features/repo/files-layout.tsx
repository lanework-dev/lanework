import { FileAddIcon, Folder01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useParams } from "@tanstack/react-router";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  DocumentSkeleton,
  SplitSkeleton,
} from "#/components/shared/loading/skeletons";
import { ListDetail } from "#/components/shared/navigation/list-detail";
import { rowPath } from "#/components/shared/repo/path-menu";
import {
  HeldReadAction,
  RepoEmpty,
  RepoMessage,
} from "#/components/shared/repo/repo-empty";
import { useOpened } from "#/components/shared/repo/use-opened";
import { Button } from "#/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { PageContext, useCovered } from "#/hooks/use-covered";
import { useListDetail } from "#/hooks/use-list-detail";
import { savedFolder, saveFolder, useFiles } from "#/stores/files";
import { useWorktree } from "#/stores/worktree";
import type { PickedFolder } from "../../../../shared/projects";
import { FileView } from "./file-view";
import { FilesSearch } from "./files-search";
import { FilesTree } from "./files-tree";
import { FolderSwitcher } from "./folder-switcher";

/**
 * Repository › Files: the working tree on the left, the files open from it on
 * the right.
 *
 * An editor's explorer; a text file opens editable, ⌘S saves it and ⌘⌥S
 * saves every open file.
 *
 * - The worktree status is read too, the way Changes reads it. It says
 *   whether there is a repository at all ({@link RepoEmpty} otherwise), and
 *   it colours the tree's changed rows (FE-66/D7).
 * - Read on entry and on window focus, never on a timer (FE-22/D10).
 */
/**
 * The file pane of a folder with nothing in it. The tree beside it is blank
 * and says nothing; its own New file starts here too.
 */
function FolderEmpty({ onNewFile }: { onNewFile: () => void }) {
  return (
    <div className="flex min-w-0 flex-1 items-center justify-center">
      <Empty className="py-16">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <HugeiconsIcon icon={Folder01Icon} strokeWidth={1.8} />
          </EmptyMedia>
          <EmptyTitle>This folder is empty</EmptyTitle>
          <EmptyDescription>
            Files made here or by an agent show up in the tree.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" size="sm" onClick={onNewFile}>
            <HugeiconsIcon
              icon={FileAddIcon}
              strokeWidth={1.8}
              data-icon="inline-start"
              aria-hidden="true"
            />
            New file
          </Button>
        </EmptyContent>
      </Empty>
    </div>
  );
}

/** The last ⌘-click search (FE-215) opened, so a remount does not reopen it. */
let findsOpened = 0;

/** `path`'s row in the tree, which draws its rows in a shadow root. */
function treeRow(list: HTMLElement, path: string): HTMLElement | null {
  for (const host of list.querySelectorAll("*")) {
    const row = host.shadowRoot?.querySelector<HTMLElement>(
      `[data-item-path="${CSS.escape(path)}"]`,
    );
    if (row) return row;
  }
  return null;
}

export function FilesLayout({
  slug: slugProp,
  tree = true,
  pinned,
}: {
  slug?: string;
  /** Off, the open file stands alone; ⌘⇧F still brings its search in. */
  tree?: boolean;
  /**
   * The file shown whatever the store has active: the side panel's, while the
   * Files page beside it has its own. It takes only the keys pressed in it.
   */
  pinned?: string;
} = {}) {
  const params = useParams({ strict: false }) as { slug?: string };
  const slug = slugProp ?? params.slug ?? "";
  const openWorktree = useWorktree((state) => state.open);
  const refreshWorktree = useWorktree((state) => state.refresh);
  const primaryState = useWorktree((state) => state.state);
  const worktreeError = useWorktree((state) => state.error);
  const askAgain = useWorktree((state) => state.askAgain);
  const initRepo = useWorktree((state) => state.initRepo);
  const initializing = useWorktree((state) => state.initializing);
  const initError = useWorktree((state) => state.initError);
  const folderStatus = useFiles((state) => state.folderStatus);
  const open = useFiles((state) => state.open);
  const refresh = useFiles((state) => state.refresh);
  const base = useFiles((state) => state.base);
  const loaded = useFiles((state) => state.loaded);
  const error = useFiles((state) => state.error);
  const loading = useFiles((state) => state.loading);
  const storeActive = useFiles((state) => state.active);
  const active = pinned ?? storeActive;
  const requestClose = useFiles((state) => state.requestClose);
  const save = useFiles((state) => state.save);
  const saveAll = useFiles((state) => state.saveAll);
  const confirmDiscard = useFiles((state) => state.confirmDiscard);
  // ⌘⇧F puts the search in the tree's place (FE-149); each press moves
  // `searchFocus` so a second one takes the box again.
  const [searching, setSearching] = useState(false);
  const [searchFocus, setSearchFocus] = useState(0);
  /** New file was pressed in the pane; the tree names it, then clears this. */
  const [newFile, setNewFile] = useState(false);
  // FE-215: ⌘-click a name in the editor searches it.
  const findRequest = useFiles((state) => state.findRequest);
  const covered = useCovered();
  const view = useRef<HTMLDivElement>(null);
  /** Puts the search on screen; set below, where the columns are. */
  const openSearch = useRef(() => {});
  useEffect(() => {
    // Taken once: back on Files, a closed search stays closed.
    if (pinned || covered()) return;
    if (!findRequest || findRequest.seq <= findsOpened) return;
    findsOpened = findRequest.seq;
    openSearch.current();
  }, [findRequest, pinned, covered]);

  // One column at a time in a narrow page or side panel: the tree, then the
  // file opened from it or by its name (⌘P, a chat's link). The side panel's
  // Files is opened to see the page's file beside it, so it starts there.
  const opened = useOpened(
    useFiles((state) => state.opened),
    slug,
    { resumes: !useContext(PageContext) },
  );
  const control = useListDetail({
    id: tree ? "lanework:files" : "lanework:file",
    // The search beside a file standing alone has no width of its own to keep.
    remembered: tree,
    panels: ["tree", "file"],
    size: "280px",
    open: opened.reading ? active : null,
    asked: opened.asked,
    back: "Back to the files",
    onBack: opened.leave,
    onRead: opened.read,
    row: treeRow,
  });
  useLayoutEffect(() => {
    openSearch.current = () => {
      setSearching(true);
      setSearchFocus((was) => was + 1);
      opened.leave();
    };
  });

  // The project's linked folders, primary first. Null until read: the
  // remembered folder is only known once the list is, and opening the primary
  // first would flash its tree before switching.
  const [folders, setFolders] = useState<PickedFolder[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(() => savedFolder(slug));
  const readFolders = useCallback(async () => {
    const api = window.desktop?.projects.folder;
    const list = api ? await api.list(slug).catch(() => []) : [];
    setFolders(list);
  }, [slug]);

  useEffect(() => {
    setFolders(null);
    setChosen(savedFolder(slug));
    void readFolders();
  }, [slug, readFolders]);

  // A chat's file opens in the primary folder, and clears the saved one: a
  // Files already on screen leaves the folder it was showing.
  const revealSeq = useFiles((state) => state.revealSeq);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each reveal asks again.
  useEffect(() => setChosen(savedFolder(slug)), [slug, revealSeq]);

  // A remembered folder that is no longer linked falls back to the primary,
  // and is forgotten (FE-71/D4).
  const found =
    folders && chosen ? folders.findIndex((f) => f.path === chosen) : -1;
  const folder = found > 0 ? found : 0;
  useEffect(() => {
    if (folders && chosen && found <= 0) saveFolder(slug, null);
  }, [folders, chosen, found, slug]);

  // Another folder shows other buffers: unsaved edits are asked about first.
  const pick = (index: number) => {
    const path = index > 0 ? (folders?.[index]?.path ?? null) : null;
    confirmDiscard({
      reason: "switch",
      proceed: () => {
        saveFolder(slug, path);
        // Read again by each Files view: the side panel's goes along.
        useFiles.setState(({ revealSeq }) => ({ revealSeq: revealSeq + 1 }));
      },
    });
  };

  // The primary's status is the worktree store's, which Changes and the rail
  // read too; another folder's is read by the Files store (FE-71/D1).
  const state = folder > 0 ? folderStatus : primaryState;
  const primaryReady = primaryState?.kind === "ready";

  useEffect(() => {
    void openWorktree(slug);
  }, [openWorktree, slug]);

  useEffect(() => {
    if (folders === null) return;
    if (folder > 0 || primaryReady) void open(slug, folder);
  }, [open, slug, folder, folders, primaryReady]);

  useEffect(() => {
    const onFocus = () => {
      void refreshWorktree();
      void refresh();
      void readFolders();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh, refreshWorktree, readFolders]);

  // ⌘W closes the open one (FE-66/D3, D8); ⌘⇧F searches
  // the files' text (FE-149); ⌘S saves the open file and ⌘⌥S every one. The
  // menu leaves ⌘W and ⌘S unbound (`menu.ts`) so they reach the page, and
  // Pierre's editor keymap has neither. On `document`: the side panel's ⌘W
  // waits on `window` for a page that has none (`side-pane.keys.ts`).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || covered()) return;
      if (!(event.metaKey || event.ctrlKey)) return;
      // The page and the side panel may each have a Files view: a key is the
      // one's it is pressed in, and pressed in neither, the first one's.
      const pressed =
        event.target instanceof Element
          ? event.target.closest("[data-files-view]")
          : null;
      if (pressed ? pressed !== view.current : pinned) return;
      // By `code`: with ⌥ held, macOS reports `key` as "ß".
      if (event.code === "KeyS" && !event.shiftKey) {
        event.preventDefault();
        if (event.altKey) void saveAll();
        else if (active) void save(active);
        return;
      }
      if (event.altKey) return;
      const key = event.key.toLowerCase();
      if (event.shiftKey) {
        if (key !== "f") return;
        event.preventDefault();
        openSearch.current();
        return;
      }
      // ⌘P is the shell's now: it finds a file from any page (`quick-open`).
      if (key === "w" && active) {
        event.preventDefault();
        requestClose([active]);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [active, pinned, requestClose, save, saveAll, covered]);

  const refreshAll = () => {
    void refreshWorktree();
    void refresh();
    void readFolders();
  };

  const switcher =
    folders && folders.length > 1 ? (
      <FolderSwitcher folders={folders} index={folder} onChange={pick} />
    ) : null;
  // Drawn above every state that is not the tree, too: a picked folder that
  // is not a repository must still offer the way back to another.
  const lone = switcher && <div className="w-72 shrink-0">{switcher}</div>;
  const readError = folder > 0 ? error : worktreeError;

  const loadingView = (label: string) =>
    tree ? (
      <SplitSkeleton label={label} stacks />
    ) : (
      <DocumentSkeleton label={label} code />
    );
  const side = tree || searching;

  if (!state)
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col">
          {lone}
          {readError ? (
            <RepoMessage
              title="The repository could not be read"
              description={readError}
            >
              <HeldReadAction
                message={readError}
                onRetry={async (refusal) => {
                  if (refusal === "refused") await askAgain(slug, folder);
                  refreshAll();
                }}
              />
            </RepoMessage>
          ) : (
            loadingView("Reading the repository")
          )}
        </div>
      </div>
    );
  if (state.kind !== "ready")
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col">
          {lone}
          <RepoEmpty
            state={state}
            init={{
              busy: initializing !== null,
              error: initError?.folder === folder ? initError.message : null,
              onInit: () => {
                void initRepo(slug, folder).then((made) => {
                  // The primary's tree opens by itself once its status is
                  // ready (the effect above); another folder is read here.
                  if (made && folder > 0) void refresh();
                });
              },
            }}
          />
        </div>
      </div>
    );
  if (!base)
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col">
          {lone}
          {error ? (
            <RepoMessage
              title="The folder could not be read"
              description={error}
            />
          ) : (
            loadingView("Reading the files")
          )}
        </div>
      </div>
    );

  const empty = !active && base.paths.length === 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col" ref={view} data-files-view="">
      <div className="flex min-h-0 flex-1 flex-col">
        <ListDetail
          control={control}
          handle="Resize file tree"
          min="15%"
          list={
            side && (
              <aside
                aria-label="Files"
                data-list-head=""
                className="bg-background flex h-full min-h-0 flex-col"
                // Its row is chosen already, so the tree says nothing.
                onClickCapture={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey) return;
                  if (!active || rowPath(event.nativeEvent) !== active) return;
                  opened.read();
                  control.show();
                }}
              >
                {switcher}
                {/* NOTE: Keyed by project and folder. The model's expansion and
                selection are about one repository's paths, never another's;
                a search is about one folder's files. */}
                {searching ? (
                  <FilesSearch
                    key={`${slug}#${folder}`}
                    slug={slug}
                    folder={folder}
                    focusRequest={searchFocus}
                    seed={findRequest}
                    onClose={() => setSearching(false)}
                  />
                ) : (
                  <FilesTree
                    key={`${slug}#${folder}`}
                    memoryKey={`${slug}#${folder}`}
                    base={base}
                    loaded={loaded}
                    changes={state.files}
                    newFile={newFile}
                    onNewFile={() => setNewFile(false)}
                    onRefresh={refreshAll}
                    refreshing={loading}
                  />
                )}
                {/* The pane that says so is away. */}
                {control.narrow && !searching && empty && (
                  <p className="text-muted-foreground px-3 pb-3 text-xs">
                    This folder is empty.
                  </p>
                )}
              </aside>
            )
          }
          detail={
            <div className="flex h-full min-h-0 flex-col">
              {tree && empty ? (
                <FolderEmpty
                  onNewFile={() => {
                    setSearching(false);
                    setNewFile(true);
                  }}
                />
              ) : (
                <FileView
                  slug={slug}
                  changes={state.files}
                  floating={!tree}
                  pinned={pinned}
                />
              )}
            </div>
          }
        />
      </div>
    </div>
  );
}
