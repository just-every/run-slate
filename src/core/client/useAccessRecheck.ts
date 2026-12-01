import { useEffect } from "react";

export const ACCESS_RECHECK_MS = 3000;

/** Re-read through the resource's authenticated route and response ordering. */
export function useAccessRecheck(recheck: () => Promise<unknown>, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let pending = false;
    let timer: ReturnType<typeof setTimeout>;

    async function refresh() {
      if (pending) return;
      clearTimeout(timer);
      pending = true;
      const started = Date.now();
      try {
        await recheck();
      } finally {
        pending = false;
        if (active) timer = setTimeout(refresh, Math.max(0, ACCESS_RECHECK_MS - (Date.now() - started)));
      }
    }

    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    timer = setTimeout(refresh, ACCESS_RECHECK_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, recheck]);
}
