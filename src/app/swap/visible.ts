/**
 * Run `fn` after `ms`, but only while the tab is visible: a hidden tab waits and
 * runs it on its return. An /swap tab left open in the background used to keep
 * re-quoting and polling forever, and every one of those calls spent shared KV
 * commands (the free database's monthly cap ran out on 2026-12-23).
 * Returns a cancel function for the effect cleanup.
 */
export function afterWhileVisible(ms: number, fn: () => void): () => void {
  let onVis: (() => void) | null = null;
  const t = setTimeout(() => {
    if (typeof document === "undefined" || document.visibilityState === "visible") return fn();
    onVis = () => {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", onVis!);
      onVis = null;
      fn();
    };
    document.addEventListener("visibilitychange", onVis);
  }, ms);
  return () => {
    clearTimeout(t);
    if (onVis) document.removeEventListener("visibilitychange", onVis);
  };
}

/** True when the page is in front (or when there is no document, e.g. on the server). */
export function pageVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}
