import { useEffect, useEffectEvent } from "react";

/** Runs `changed` whenever another window of this browser has written something under this name. */
export function useOthers(key: string, changed: () => void): void {
  const heard = useEffectEvent((e: StorageEvent) => {
    if (e.key === key) changed();
  });
  useEffect(() => {
    const listen = (e: StorageEvent) => heard(e);
    window.addEventListener("storage", listen);
    return () => window.removeEventListener("storage", listen);
  }, []);
}
