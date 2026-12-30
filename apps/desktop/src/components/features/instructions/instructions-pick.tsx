import { Navigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { useSettingsProject } from "#/components/shared/settings/project-picker";
import { useListDetailState } from "#/hooks/use-list-detail";

/**
 * Instructions with nothing open: everything Claude reads, in order, which
 * is also where a conversation starts (FE-37/D4).
 */
export function InstructionsPick() {
  const slug = useSettingsProject();
  const { narrow, picked } = useListDetailState();
  useEffect(() => {
    if (narrow === false) picked("claude");
  }, [narrow, picked]);
  // One column at a time: the list comes first, and a pick would hide it.
  return narrow !== false ? null : (
    <Navigate
      to="/settings/instructions/effective/$agent"
      params={{ agent: "claude" }}
      search={{ project: slug }}
      replace
    />
  );
}
