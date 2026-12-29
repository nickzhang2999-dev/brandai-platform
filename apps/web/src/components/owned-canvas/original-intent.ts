// Only canonical authenticated assets qualify. Never rewrite a layer, signed
// URL or export, and never store private image bytes outside the browser cache.
const rawPath = /^\/api\/workspaces\/[\w-]+\/assets\/[\w-]+\/raw$/;
const previewSuffix = "?w=320";
type Network = { saveData?: boolean; effectiveType?: string };

function active() {
  return !document.hidden && window.frameElement?.getAttribute("aria-hidden") !== "true";
}

function permitted() {
  const network = (navigator as Navigator & { connection?: Network }).connection;
  return active() && !network?.saveData && (!network?.effectiveType || network.effectiveType === "4g");
}

function original(item: Element) {
  if (item.matches("[data-selected],[data-locked],[data-owned-culled],[data-image-error]")) return;
  const href = item.querySelector("svg image")?.getAttribute("href");
  if (!href?.endsWith(previewSuffix)) return;
  const url = href.slice(0, -previewSuffix.length);
  return rawPath.test(url) ? url : undefined;
}

export function watchOriginalIntent(root: HTMLElement, matchesSource: (id: string, url: string) => boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hint: HTMLImageElement | undefined;
  let spent = false;
  const retrying = new WeakSet<Element>();

  function cancel() {
    clearTimeout(timer);
  }
  function release() {
    if (hint) hint.onload = hint.onerror = null;
    hint = undefined;
  }
  function settled(event: Event) {
    if (event.target instanceof SVGImageElement) retrying.delete(event.target);
  }
  function select(item: Element | null, shift: boolean) {
    if (!item || item.matches("[data-locked],[data-owned-culled]") || (shift && item.hasAttribute("data-selected"))) return;
    spent = false;
    if (!item.hasAttribute("data-image-error") || !active()) return;
    const image = item.querySelector("svg image");
    const url = image?.getAttribute("href");
    if (!image || !url || retrying.has(image) || !rawPath.test(url) ||
        !matchesSource(item.getAttribute("data-owned-id") ?? "", url)) return;
    // React skips an unchanged href. Reassign that exact URL to the failed
    // SVG on explicit selection only. Existing load/error handlers own the UI.
    retrying.add(image);
    image.setAttribute("href", url);
  }
  function down(event: PointerEvent) {
    cancel();
    if (event.button === 0 && event.isPrimary && event.target instanceof Element) {
      select(event.target.closest('.oc-item[data-kind="image"]'), event.shiftKey);
    }
  }
  function layerClick(event: MouseEvent) {
    if (!(event.target instanceof Element)) return;
    const id = event.target.closest(".oc-layer-select")?.closest("[data-layer-id]")?.getAttribute("data-layer-id");
    if (id) select(root.querySelector(`.oc-item[data-kind="image"][data-owned-id="${CSS.escape(id)}"]`), event.shiftKey);
  }
  function move(event: PointerEvent) {
    cancel();
    if (spent || hint || event.buttons || event.pointerType !== "mouse" || !event.isPrimary || !permitted()) return;
    const item = event.target instanceof Element && event.target.closest('.oc-item[data-kind="image"]');
    if (!item) return;
    const url = original(item);
    if (!url) return;
    timer = setTimeout(() => {
      if (spent || hint || !permitted() || !root.contains(item) || original(item) !== url ||
          !matchesSource(item.getAttribute("data-owned-id") ?? "", url) ||
          !item.contains(document.elementFromPoint(event.clientX, event.clientY))) return;
      spent = true;
      // Chrome can reuse a failed link preload on the first real selection.
      // A detached image shares successful and in-flight downloads without
      // reserving a failed preload for the SVG. Release it on either outcome.
      hint = new Image();
      hint.fetchPriority = "low";
      hint.decoding = "async";
      hint.onload = hint.onerror = release;
      hint.src = url;
    }, 180);
  }
  const controller = new AbortController();
  const { signal } = controller;
  root.addEventListener("pointermove", move, { passive: true, signal });
  root.addEventListener("pointerdown", down, { signal });
  root.addEventListener("click", layerClick, { signal });
  root.addEventListener("load", settled, { capture: true, signal });
  root.addEventListener("error", settled, { capture: true, signal });
  root.addEventListener("pointerleave", cancel, { signal });
  root.addEventListener("wheel", cancel, { passive: true, signal });
  document.addEventListener("visibilitychange", cancel, { signal });
  return () => {
    cancel();
    release();
    controller.abort();
  };
}
