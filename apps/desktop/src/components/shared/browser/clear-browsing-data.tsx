import { Delete02Icon } from "@hugeicons/core-free-icons";
import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import { findDesktopSurface } from "#/server/desktop";
import { notify } from "#/stores/notify";

/** Asks before it forgets the Browser tabs' cookies and sign-ins (FE-286). */
export function ClearBrowsingData({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [clearing, setClearing] = useState(false);
  const clear = async () => {
    setClearing(true);
    try {
      await findDesktopSurface("browser")?.clear();
      notify("success", "Browsing data cleared", { project: null });
    } catch (error) {
      console.error("Unable to clear the browsing data", error);
      notify("error", "Could not clear the browsing data", { project: null });
    }
    setClearing(false);
    onOpenChange(false);
  };
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!clearing) onOpenChange(next);
      }}
    >
      <AlertDialogContent icon={Delete02Icon} tone="destructive">
        <AlertDialogHeader>
          <AlertDialogTitle>Clear browsing data?</AlertDialogTitle>
          <AlertDialogDescription>
            You will be signed out of every site opened in Lanework, in every
            project. Your other browsers are not touched.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={clearing}>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={clearing} onClick={() => void clear()}>
            Clear
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
