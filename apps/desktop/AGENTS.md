# Desktop coding conventions

The index of every desktop rule: one line each, the gate that enforces it, and
where the details live. Follow the repository root AGENTS.md for planning,
review cards and commits.

`bun run gate` (root) runs, in order: `build`, `check-lwk-contract.mjs`,
`mcp-parity.mjs`, `scripts/audit-electron.mjs`, `scripts/audit-agents-size.mjs`,
`lint` (Biome with `--error-on-warnings`, then `audit-layout.mjs`,
`audit-loading.mjs`, `audit-sinks.mjs`, `audit-surfaces.mjs`), `typecheck` and `test:load` (lists the
Playwright specs without running them). CI runs the same command
(`.github/workflows/gate.yml`).

Details: [process boundaries](../../docs/standards/process-boundaries.md),
[frontend app layout](../../docs/standards/frontend-app-layout.md),
[loading states](../../docs/standards/loading-states.md),
[floating surfaces](../../docs/standards/floating-surfaces.md).

## Processes

| Rule | Gate | Details |
| --- | --- | --- |
| Renderer (`src/`) and `shared/` never import a Node built-in or `electron`: the renderer is sandboxed. It reaches main through `window.desktop` via `src/server/desktop.ts`. | Biome | [What each side may import](../../docs/standards/process-boundaries.md#what-each-side-may-import) |
| Preload exposes one typed `DesktopApi`; never raw `ipcRenderer`, filesystem access or arbitrary channel names, or script injected into the renderer could call anything in main. | Not gated | [What each side may import](../../docs/standards/process-boundaries.md#what-each-side-may-import) |
| Every main handler checks its sender through `handle()` (`electron/main/ipc.ts`), or `assertTrustedSender()` when it needs the event; payloads are checked in main, with `ipc-args.ts` where adopted. | Not gated | [What each side may import](../../docs/standards/process-boundaries.md#what-each-side-may-import) |
| Main bundles no node-pty, xterm, hook or offline-MCP code (except `hook/redact.ts`); only `git/runner.ts` runs `git`; no hand-built `/v1` paths. | `audit-electron.mjs` | [What each side may import](../../docs/standards/process-boundaries.md#what-each-side-may-import) |
| `electron/hook/`, `mcp-local/`, `mcp-shared/`, `local-store/`, `statusline/`, `control/` and `shared/` never import `electron`: they run on plain Node, where it cannot load. | `audit-electron.mjs` | [The outputs](../../docs/standards/process-boundaries.md#the-outputs) |
| Never change an agent's cached prompt prefix mid-session, or the whole conversation is paid for again: hooks print nothing to the model, MCP instructions and tool text are literals, and per-turn context goes in a new user turn, never the system prompt. | Not gated | Audit on card INF-07 |
| `shared/` is contracts, constants and pure deterministic functions: no I/O, no platform API, no module-level mutable state; runtime deps are `@lanework/contracts` and `smol-toml`. The Codex model registry is the named exception. | Biome (imports only) | [`shared/`](../../docs/standards/process-boundaries.md#shared) |
| A web page runs only as a `<webview>` main admits in `electron/main/browser/guests.ts`: its own profile, no preload, main's web preferences; what it may ask for is in `profile.ts`. With no preload a page has no way to a Lanework channel. Text from a page is capped and never markup. | Not gated | Card FE-286 |
| A project's `.html` file is a page only on `lanework-page:`, through a grant main makes when the user opens it (`electron/main/browser/page-files.ts`): never `file:`, never `allow-same-origin`, `corsEnabled` or `supportFetchAPI`: with those, the page's scripts can read other files. | Not gated | [A project's .html file](../../docs/agents/browser-tools.md#a-projects-html-file-as-a-page-fe-290) |
| An agent reaches a page only through `browserCall()` (`electron/main/browser/agent.ts`): a tab it opened, on a port of its own project, checked before each look and act; never a password, a script or another site. | Not gated | [Browser tools](../../docs/agents/browser-tools.md) |
| A main feature's `index.ts` is imported only by `main/index.ts` and `menu.ts`; other features import its named service files. Current exceptions are listed with what removes each. | Not gated | [Main-process features](../../docs/standards/process-boundaries.md#main-process-features) |

## Auth and app home

| Rule | Gate | Details |
| --- | --- | --- |
| The credential lives only in main (`electron/main/auth/`); the renderer gets a redacted session. Only `auth/store.ts` and `auth/index.ts` import Electron. | Not gated | [What each side may import](../../docs/standards/process-boundaries.md#what-each-side-may-import) |
| `shared/policy.ts` `can()` is the authorization rule. Main enforces it on cloud and credential operations; local surfaces (terminal, conversation, worktree, agent-config, dictation, local boards) are intentionally not session-gated. The renderer calls it only to hide what would be refused. | Not gated | [Authorization](../../docs/standards/process-boundaries.md#authorization) |
| The app home is named once, in `electron/main/paths.ts` (`~/.lanew`, overridden by `LANEWORK_HOME`), and so is its `projects/` state folder. | Not gated | `paths.ts` |
| A config file another tool owns is written through `electron/main/config-file.ts` (atomic, keeps mode and symlinks). | Not gated | `config-file.ts` |

## Renderer

| Rule | Gate | Details |
| --- | --- | --- |
| `components/ui/` belongs to the shadcn CLI (preset `b1D0eCA6` with `--pointer`); compose in `features/<domain>/` for one importer, `shared/<domain>/` for two or more. | `audit-layout.mjs` | [Rule A](../../docs/standards/frontend-app-layout.md#3--rule-a--components-splits-by-reuse-count), [vendored territory](../../docs/standards/frontend-app-layout.md#9--vendored-territory) |
| Where hooks, routes, stores and `lib/` code go, and which layer may import which: lint says which rule broke. | `audit-layout.mjs` | [Rules B, C, E and F](../../docs/standards/frontend-app-layout.md) |
| A pane, list, panel or value still being read draws a skeleton (`components/shared/loading/skeletons.tsx`), never a "Loading…" sentence, so the first real paint does not jump; button labels are the exception. | `audit-loading.mjs` | [loading-states.md](../../docs/standards/loading-states.md) |
| What opens over the app (popover, menu, select, dialog, palette, or drawn by hand) takes its rim, shadow, ground and backdrop from `components/ui/menu-surface.ts`, never from classes of its own. | `audit-surfaces.mjs` | [floating-surfaces.md](../../docs/standards/floating-surfaces.md) |
| Renderer code never writes markup through `innerHTML`, `outerHTML`, `insertAdjacentHTML` or `dangerouslySetInnerHTML`: it draws hostile text (transcripts, issue bodies), and its preload can run commands. | `audit-sinks.mjs`, Biome | `scripts/audit-sinks.mjs` |
| Kebab-case file names, explicit imports and the `#/` alias; generated files and registry components keep upstream names. | Not gated (hook names: `audit-layout.mjs`) | [Naming](../../docs/standards/frontend-app-layout.md#10--naming) |

## Runtime and build

| Rule | Gate | Details |
| --- | --- | --- |
| Production is a static Start SPA over `app://lanework`; no server functions without a reviewed design. | Not gated | [Development](../../docs/development.md#runtime-boundaries) |
| Dev uses port 5175; change Vite, Electron's origin check and the dev launcher together. | Not gated | [Development](../../docs/development.md#run) |
| TypeScript is strict (`tsconfig.base.json`); renderer and Electron typecheck separately. | `typecheck` | `tsconfig.json`, `tsconfig.node.json` |
| The plugin's hook bundle (lanework-dev/plugins) rebuilds from a commit here on Bun 1.4.4. | That repo's CI (`build-plugin.mjs --check`) | Root AGENTS.md |
| Never commit generated route trees, build output, test profiles or installers: the build makes them again, and a profile may hold secrets. | `.gitignore` | — |

## Tests

| Rule | Gate | Details |
| --- | --- | --- |
| An Electron-free unit is a colocated `*.test.ts` (`node:test`), run by `bun run test:unit`; anything that boots the app is a `tests/*.spec.ts`, run by `bun run test` after `bun run build`. When they run: root AGENTS.md. | Not gated (CI runs the units, no spec) | [Tests](../../docs/standards/process-boundaries.md#tests) |
| A spec that boots the app sets `LANEWORK_HOME`; `LANEWORK_TEST_USER_DATA` moves only Electron's `userData`. | Not gated | [Tests](../../docs/standards/process-boundaries.md#tests) |
| Watcher/HMR changes run `bun run test:dev`, without another dev server. | Not gated | [Development](../../docs/development.md#commands) |
