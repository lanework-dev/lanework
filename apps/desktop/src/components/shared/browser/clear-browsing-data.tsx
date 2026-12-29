import { Delete02Icon } from "@hugeicons/core-free-icons";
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
import { clearBrowsingData } from "#/stores/browser";

/** Asks before it forgets the Browser tabs' cookies and sign-ins (FE-286). */
export function ClearBrowsingData({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const clear = () => {
    // Not kept open for it: it may take a while, and the tabs say so.
    onOpenChange(false);
    void clearBrowsingData();
  };
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent icon={Delete02Icon} tone="destructive">
        <AlertDialogHeader>
          <AlertDialogTitle>Clear browsing data?</AlertDialogTitle>
          <AlertDialogDescription>
            You will be signed out of every site opened in Lanework, in every
            project. Your other browsers are not touched.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={clear}>Clear</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
