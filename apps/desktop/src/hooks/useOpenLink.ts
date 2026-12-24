import { useCallback } from "react";
import { useToast } from "../components/ui/Toast";
import { openExternal } from "../lib/bridge";

const SOURCE = "link";

/** Opens a page in the system browser and says so when the system cannot. */
export function useOpenLink(open: (url: string) => Promise<void> = openExternal) {
  const toast = useToast();
  return useCallback(
    async (url: string) => {
      try {
        await open(url);
        toast.clearSource(SOURCE);
      } catch (err) {
        toast.failSave(err, "Could not open the link", SOURCE, false);
      }
    },
    [open, toast],
  );
}
