// Warm only a visible authenticated preview the pointer actually rests on.
// The SVG still owns display and errors. No blob, cross-page map or new URL
// survives a project change. An immediate click follows normal selection.
const preview = /^(\/api\/workspaces\/[\w-]+\/assets\/[\w-]+\/raw)\?w=320$/;
type Network = { saveData?: boolean; effectiveType?: string };

function permitted() {
  const network = (navigator as Navigator & { connection?: Network }).connection;
  return !document.hidden && window.frameElement?.getAttribute("aria-hidden") !== "true" &&
    !network?.saveData && (!network?.effectiveType || network.effectiveType === "4g");
}

function original(item: Element) {
  if (item.matches("[data-selected],[data-locked],[data-owned-culled],[data-image-error]")) return;
  const href = item.querySelector("svg image")?.getAttribute("href");
  return href?.match(preview)?.[1];
}

export function watchOriginalIntent(root: HTMLElement, matchesSource: (id: string, url: string) => boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hint: HTMLLinkElement | undefined;
  let spent = false;

  function cancel() {
    clearTimeout(timer);
  }
  function release() {
    hint?.remove();
    hint = undefined;
  }
  // Do not warm a sequence of originals as somebody browses a board.
  // Another hint is allowed only after an actual image interaction.
  function down(event: PointerEvent) {
    cancel();
    if (event.button === 0 && event.target instanceof Element && event.target.closest('.oc-item[data-kind="image"]')) spent = false;
  }
  function move(event: PointerEvent) {
    cancel();
    if (spent || hint || event.buttons || event.pointerType !== "mouse" || !event.isPrimary || !permitted()) return;
    const item = event.target instanceof Element && event.target.closest('.oc-item[data-kind="image"]');
    if (!item) return;
    const url = original(item);
    if (!url) return;
    timer = setTimeout(() => {
      if (hint || !permitted() || !root.contains(item) || original(item) !== url ||
          !matchesSource(item.getAttribute("data-owned-id") ?? "", url) ||
          !item.contains(document.elementFromPoint(event.clientX, event.clientY))) return;
      spent = true;
      hint = document.createElement("link");
      hint.rel = "preload";
      hint.as = "image";
      hint.fetchPriority = "low";
      hint.href = url;
      hint.onload = hint.onerror = release;
      document.head.append(hint);
    }, 180);
  }
  root.addEventListener("pointermove", move, { passive: true });
  root.addEventListener("pointerdown", down);
  root.addEventListener("pointerleave", cancel);
  root.addEventListener("wheel", cancel, { passive: true });
  document.addEventListener("visibilitychange", cancel);
  return () => {
    cancel();
    release();
    root.removeEventListener("pointermove", move);
    root.removeEventListener("pointerdown", down);
    root.removeEventListener("pointerleave", cancel);
    root.removeEventListener("wheel", cancel);
    document.removeEventListener("visibilitychange", cancel);
  };
}
