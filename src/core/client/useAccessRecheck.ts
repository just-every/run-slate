import { useEffect } from "react";

const ACCESS_RECHECK_MS = 3000;

/** Recheck on a fixed cadence and when a potentially throttled tab returns. */
export function startAccessRecheck(recheck: () => Promise<unknown>, immediate = false) {
  let active = true;
  let pending = false;
  let timer: ReturnType<typeof setTimeout>;

  async function refresh() {
    if (!active || pending) return;
    clearTimeout(timer);
    pending = true;
    const started = performance.now();
    try {
      await recheck();
    } finally {
      pending = false;
      if (active) timer = setTimeout(refresh, Math.max(0, ACCESS_RECHECK_MS - (performance.now() - started)));
    }
  }

  const onVisible = () => {
    if (document.visibilityState === "visible") void refresh();
  };
  document.addEventListener("visibilitychange", onVisible);
  if (immediate) void refresh();
  else timer = setTimeout(refresh, ACCESS_RECHECK_MS);
  return () => {
    active = false;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisible);
  };
}

/** Re-read through the resource's authenticated route and response ordering. */
export function useAccessRecheck(recheck: () => Promise<unknown>, enabled = true) {
  useEffect(() => {
    if (enabled) return startAccessRecheck(recheck);
  }, [enabled, recheck]);
}
