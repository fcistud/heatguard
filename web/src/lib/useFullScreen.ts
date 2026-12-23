import { useCallback, useEffect, useState } from "react";

/** The board alone on the screen. Where a browser has no full screen (an iPhone), it still fills the page. */
export function useFullScreen(): [boolean, () => void, () => void] {
  const [full, setFull] = useState(false);
  const open = useCallback(() => {
    setFull(true);
    document.documentElement.requestFullscreen?.().catch(() => undefined);
  }, []);
  const close = useCallback(() => {
    setFull(false);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!full) return;
    const left = () => {
      if (!document.fullscreenElement) setFull(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFull(false);
    };
    document.addEventListener("fullscreenchange", left);
    document.addEventListener("keydown", key);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("fullscreenchange", left);
      document.removeEventListener("keydown", key);
      document.body.style.overflow = "";
    };
  }, [full]);
  return [full, open, close];
}
