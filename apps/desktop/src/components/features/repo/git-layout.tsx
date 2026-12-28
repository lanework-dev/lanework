import { useMatch, useParams } from "@tanstack/react-router";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import {
  DocumentSkeleton,
  ListSkeleton,
} from "#/components/shared/loading/skeletons";
import { SourceHeader } from "#/components/shared/navigation/source-tabs";
import {
  WINDOW_TITLE,
  WindowTitlebar,
} from "#/components/shared/navigation/window-titlebar";
import {
  HeldReadAction,
  RepoEmpty,
  RepoMessage,
} from "#/components/shared/repo/repo-empty";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "#/components/ui/resizable";
import { usePersistedLayout } from "#/hooks/use-persisted-layout";
import type { HistoryFile } from "#/lib/history-search";
import { cn } from "#/lib/utils";
import { type GitTab, useGitView } from "#/stores/git-view";
import { useWorktree } from "#/stores/worktree";
import { ChangesDiff } from "./changes-diff";
import { ChangesActions, ChangesHeader, ChangesList } from "./changes-list";
import { CommitBox } from "./commit-box";
import { CommitDetail } from "./commit-detail";
import { BackToChanges, useGitStack } from "./git-layout.stack";
import { GitTabs, useGitTabNavigate } from "./git-tabs";
import { HistoryEmpty } from "./history-empty";
import { HistoryFileFilter } from "./history-file";
import { HistoryList, HistoryRefresh, useHistorySource } from "./history-list";

/**
 * The History pane's header: the open commit's subject, as a pull request's
 * header holds its title. "History" until a commit is read.
 */
function HistoryTitlebar({ sha }: { sha: string | null }) {
  const commit = useWorktree((state) => state.commit?.commit ?? null);
  const subject =
    sha && commit?.sha.startsWith(sha.slice(0, 7)) ? commit.subject : null;
  return (
    <WindowTitlebar className="border-b">
      <h1 className={WINDOW_TITLE} title={subject ?? undefined}>
        {subject ?? "History"}
      </h1>
    </WindowTitlebar>
  );
}

/**
 * The History tab's column.
 *
 * The log is read each time the tab is shown, as the History screen read it
 * on entry: a commit or a sync empties the first page so it is read again
 * here rather than shown stale. A layout effect, so the read has started
 * (and the list shows its skeleton) before that emptied page is painted as
 * "No commits yet".
 */
function HistoryColumn({
  slug,
  shown,
  query,
  file,
  paneSays,
  onOpen,
}: {
  slug: string;
  shown: boolean;
  query: string;
  file: HistoryFile | null;
  paneSays: boolean;
  onOpen: () => void;
}) {
  const openHistory = useWorktree((state) => state.openHistory);
  const openFileHistory = useWorktree((state) => state.openFileHistory);
  // A commit, a sync or another branch drops the file's list; one still on
  // screen is then read again at once.
  const dropped = useWorktree((state) => state.fileHistory === null);
  useLayoutEffect(() => {
    if (shown && !file) void openHistory(slug);
  }, [openHistory, slug, shown, file]);
  useLayoutEffect(() => {
    // With none held, the effect below reads it.
    if (shown && file && useWorktree.getState().fileHistory)
      void openFileHistory(slug, file);
  }, [openFileHistory, slug, shown, file]);
  useLayoutEffect(() => {
    if (shown && file && dropped) void openFileHistory(slug, file);
  }, [openFileHistory, slug, shown, file, dropped]);
  return (
    <HistoryList
      // Another list, from its top.
      key={file ? `${file.folder}:${file.path}` : ""}
      query={query}
      file={file}
      paneSays={paneSays}
      onOpen={onOpen}
    />
  );
}

/**
 * One tab's half of the view, kept mounted while the other is shown
 * (FE-130/D9): its scroll, its search and what it has selected stay as they
 * were.
 */
function Shown({
  shown,
  children,
  ...props
}: {
  shown: boolean;
  children: ReactNode;
  role?: "group";
  "aria-label"?: string;
}) {
  return (
    <div
      {...props}
      hidden={!shown}
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col", !shown && "hidden")}
    >
      {children}
    </div>
  );
}

/**
 * Repository › Git: Changes and History as two tabs of one view, laid out
 * like GitHub Desktop (FE-130).
 *
 * - The tab is in the path, `/changes` or `/history/$sha`, under one
 *   pathless layout route (D1): Back moves between tabs and commits, and a
 *   link from before the merge still lands.
 * - One split for both tabs (D11): the column on the left (the changed
 *   files and the commit box, or the commit list), the diff or the commit on
 *   the right. Organised as Inbox is: the tabs head the column, and the pane
 *   has its own header.
 * - A tab is mounted on its first visit and then kept, hidden, while the
 *   other is shown (D9).
 *
 * Read on entry and on window focus, never on a timer (FE-22/D10). The
 * folder changes while somebody is in their editor, and coming back to this
 * window is when they want it read again.
 */
export function GitLayout({
  slug: slugProp,
  embedded = false,
}: {
  slug?: string;
  embedded?: boolean;
} = {}) {
  const params = useParams({ strict: false }) as { slug?: string };
  const slug = slugProp ?? params.slug ?? "";
  const onHistory = useMatch({
    from: "/_app/w/$slug/_git/history",
    shouldThrow: false,
  });
  const onCommit = useMatch({
    from: "/_app/w/$slug/_git/history/$sha",
    shouldThrow: false,
  });
  const [localTab, setLocalTab] = useState<GitTab>("changes");
  const tab: GitTab = embedded ? localTab : onHistory ? "history" : "changes";
  const urlSha = embedded ? null : (onCommit?.params.sha ?? null);

  const open = useWorktree((state) => state.open);
  const refresh = useWorktree((state) => state.refresh);
  const state = useWorktree((state) => state.state);
  const error = useWorktree((state) => state.error);
  const askAgain = useWorktree((state) => state.askAgain);
  const openHistory = useWorktree((state) => state.openHistory);

  // The file History is narrowed to (FE-282). In a side pane there is no URL
  // to hold one, so it shows the whole of it.
  const { file: urlPath, folder: urlFolder = 0 } =
    (embedded ? null : onHistory?.search) ?? {};
  const urlFile = useMemo<HistoryFile | null>(
    () => (urlPath ? { path: urlPath, folder: urlFolder } : null),
    [urlPath, urlFolder],
  );

  const remember = useGitView((state) => state.remember);
  const last = useGitView((state) => state.bySlug[slug]);
  // The History pane keeps the commit last open while Changes is shown, and
  // the file it was narrowed to.
  const historySha = tab === "history" ? urlSha : (last?.sha ?? null);
  const file = tab === "history" || embedded ? urlFile : (last?.file ?? null);
  const [pressedAt, setPressedAt] = useState(0);

  const routeGo = useGitTabNavigate(slug);
  const go = embedded ? setLocalTab : routeGo;

  const [seen, setSeen] = useState<Record<GitTab, boolean>>({
    changes: tab === "changes",
    history: tab === "history",
  });
  if (!seen[tab]) setSeen({ ...seen, [tab]: true });

  const { defaultLayout, onLayoutChanged } = usePersistedLayout(
    "lanework:git",
    ["list", "pane"],
  );

  useEffect(() => {
    remember(
      slug,
      tab,
      tab === "history" ? { sha: urlSha, file: urlFile } : undefined,
    );
  }, [remember, slug, tab, urlSha, urlFile]);

  useEffect(() => {
    void open(slug);
  }, [open, slug]);

  useEffect(() => {
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  // History's search. Kept here, not in the list, because the box sits in
  // the column's header with the tabs, as Inbox's does; keyed by the
  // repository and the file, so another one opens unfiltered.
  const searchKey = file ? `${slug}#${file.folder}:${file.path}` : slug;
  const [search, setSearch] = useState({ key: searchKey, value: "" });
  const query = search.key === searchKey ? search.value : "";
  // A file's list keeps the box while it is read, so it does not go and come
  // back on the way from the whole History.
  const searchable = useWorktree((state) =>
    file
      ? !state.fileHistory?.read || state.fileHistory.commits.length > 0
      : state.history.length > 0,
  );

  const log = useHistorySource(slug, file);
  const noCommits =
    log.read && !log.loading && !log.error && log.commits.length === 0;

  const ready = state?.kind === "ready" ? state : null;
  const files = ready?.files ?? [];
  // A file of a second linked folder needs nothing of the primary one, which
  // may not be a repository at all.
  const elsewhere = tab === "history" && file !== null && file.folder > 0;
  const readyHere = ready !== null || elsewhere;

  // NOTE: No header across both panels, as Inbox has none. The list column
  // starts with the tabs (the header Inbox's lists share, so the two screens
  // match to the pixel), and the pane heads itself as a pull request does.
  // The column's header is drawn in every state, so the tabs are there while
  // the repository is read, and when the folder is not one.
  const header = (
    <SourceHeader
      slug={slug}
      tabs={<GitTabs tab={tab} changed={files.length} go={go} />}
      // Only over a list to search, as `HistoryList` drew it before.
      search={
        tab === "history" && readyHere && searchable
          ? {
              query,
              onQuery: (value) => setSearch({ key: searchKey, value }),
              label: "Search commits",
            }
          : undefined
      }
      actions={<HistoryRefresh file={file} />}
    >
      {tab === "history" && file && readyHere && (
        <HistoryFileFilter slug={slug} sha={historySha} file={file} />
      )}
    </SourceHeader>
  );

  const { box, narrow, reading, back } = useGitStack(embedded);
  const onlyDiff = reading && tab === "changes";
  const column = (list: ReactNode, hidden = false) => (
    <aside
      aria-label="Commits"
      hidden={hidden}
      className={cn(
        "bg-background flex h-full min-h-0 flex-col",
        hidden && "hidden",
      )}
    >
      {header}
      {list}
    </aside>
  );
  /** The two panels, in every state: the column under its header, and the pane. */
  const panels = (list: ReactNode, pane: ReactNode) => (
    <ResizablePanelGroup
      id="lanework:git"
      defaultLayout={defaultLayout}
      onLayoutChanged={onLayoutChanged}
    >
      <ResizablePanel
        id="list"
        data-list-column=""
        defaultSize="280px"
        minSize="15%"
        maxSize="45%"
        groupResizeBehavior="preserve-pixel-size"
      >
        {column(list)}
      </ResizablePanel>
      <ResizableHandle aria-label="Resize Git column" />
      <ResizablePanel id="pane" minSize="40%">
        <div className="flex h-full min-h-0">{pane}</div>
      </ResizablePanel>
    </ResizablePanelGroup>
  );
  const split = (list: ReactNode, pane: ReactNode) =>
    embedded ? (
      // A narrow side pane shows one of the two (`useGitStack`). The list
      // stays mounted behind the diff, with its scroll and its folds.
      <div ref={box} className="min-h-0 min-w-0 flex-1">
        {narrow ? (
          <>
            {column(list, onlyDiff)}
            {onlyDiff && <div className="flex h-full min-h-0">{pane}</div>}
          </>
        ) : (
          panels(list, pane)
        )}
      </div>
    ) : (
      panels(list, pane)
    );

  // Until there is a repository to show, the pane is headed by the tab's
  // name, as Inbox's pane is by "Pull requests" before one is open.
  const placeholderPane = (body: ReactNode) => (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WindowTitlebar className="border-b">
        <h1 className={WINDOW_TITLE}>
          {tab === "history" ? "History" : "Changes"}
        </h1>
      </WindowTitlebar>
      {body}
    </div>
  );

  if (!state && !elsewhere)
    return error
      ? split(
          null,
          placeholderPane(
            <RepoMessage
              title="The repository could not be read"
              description={error}
            >
              <HeldReadAction
                message={error}
                onRetry={async (refusal) => {
                  if (refusal === "refused") await askAgain(slug);
                  await refresh();
                  if (tab === "history") await openHistory(slug);
                }}
              />
            </RepoMessage>,
          ),
        )
      : split(
          <ListSkeleton
            label="Reading the repository"
            lines={tab === "history" ? 2 : 1}
            rows={tab === "history" ? 7 : 14}
          />,
          placeholderPane(
            <DocumentSkeleton label="Reading the repository" code />,
          ),
        );
  if (state && state.kind !== "ready" && !elsewhere)
    return split(null, placeholderPane(<RepoEmpty state={state} />));

  return split(
    <>
      {seen.changes && ready && (
        <Shown shown={tab === "changes"} role="group" aria-label="Changes">
          <ChangesHeader files={files} />
          {files.length ? (
            <ChangesList files={files} />
          ) : (
            // The pane says there is nothing; this only holds the commit
            // box at the foot. Alone in a narrow side pane, it says so itself.
            <div className="flex min-h-0 flex-1">
              {narrow && (
                <RepoMessage
                  title="No changes"
                  description="The working tree matches the last commit."
                />
              )}
            </div>
          )}
          <CommitBox
            files={files}
            branch={ready.branch}
            head={ready.head}
            remotes={ready.remotes}
          />
        </Shown>
      )}
      {seen.history && (
        <Shown shown={tab === "history"} role="group" aria-label="History">
          <HistoryColumn
            slug={slug}
            shown={tab === "history"}
            query={query}
            file={file}
            paneSays={!historySha && !narrow}
            onOpen={() => setPressedAt(Date.now())}
          />
        </Shown>
      )}
    </>,
    <>
      {seen.changes && ready && (
        <Shown shown={tab === "changes"}>
          <WindowTitlebar className="border-b">
            {onlyDiff && <BackToChanges onBack={back} />}
            <h1 className={WINDOW_TITLE}>Changes</h1>
            <ChangesActions files={files} />
          </WindowTitlebar>
          {files.length ? (
            <ChangesDiff slug={slug} files={files} />
          ) : (
            <RepoMessage
              title="No changes"
              description="The working tree matches the last commit. Edit a file and its diff appears here."
            />
          )}
        </Shown>
      )}
      {seen.history && (
        <Shown shown={tab === "history"}>
          <HistoryTitlebar sha={historySha} />
          {historySha ? (
            <CommitDetail
              slug={slug}
              sha={historySha}
              file={file}
              pressedAt={pressedAt}
            />
          ) : (
            <HistoryEmpty
              none={noCommits}
              file={file}
              onChanges={() => go("changes")}
            />
          )}
        </Shown>
      )}
    </>,
  );
}
