import { createFileRoute } from "@tanstack/react-router";
import { parseHistorySearch } from "#/lib/history-search";
// The History tab of the Git view; `GitLayout` draws it (FE-130).
export const Route = createFileRoute("/_app/w/$slug/_git/history")({
  // The file History is narrowed to (FE-282); the commit routes inherit it.
  validateSearch: parseHistorySearch,
});
