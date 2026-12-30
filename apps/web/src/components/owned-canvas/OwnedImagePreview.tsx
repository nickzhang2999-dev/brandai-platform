"use client";

import { useEffect, useState, useSyncExternalStore, type ImgHTMLAttributes } from "react";

// Same authenticated derivative as the project cover. The server currently
// produces a single 768px WebP. Never rewrite layer URLs or signed/raw inputs.
function preview(src?: string) {
  return src && /^\/api\/workspaces\/[\w-]+\/assets\/[\w-]+\/raw$/.test(src) ? src + "?w=320" : src;
}

function active() {
  return !document.hidden && window.frameElement?.getAttribute("aria-hidden") !== "true";
}
function subscribe(change: () => void) {
  const observer = new MutationObserver(change);
  if (window.frameElement) observer.observe(window.frameElement, { attributes: true, attributeFilter: ["aria-hidden"] });
  document.addEventListener("visibilitychange", change);
  return () => { observer.disconnect(); document.removeEventListener("visibilitychange", change); };
}
export function useActiveCanvas() {
  return useSyncExternalStore(subscribe, active, () => false);
}

export function OwnedThumbnail({ src, alt, ...props }: Omit<ImgHTMLAttributes<HTMLImageElement>, "src"> & { src?: string }) {
  const [failed, setFailed] = useState<string>();
  const url = failed === src ? src : preview(src);
  // A pending derivative returns 202. Fall back once, without polling.
  // eslint-disable-next-line @next/next/no-img-element
  return <img {...props} src={url} alt={alt} fetchPriority="low" decoding="async" onError={() => { if (url !== src) setFailed(src); }} />;
}

// The SVG image element itself owns the download. Do not prefetch into a
// second Image or cache private bytes outside the browser's HTTP cache.
const waiting = new Set<() => void>();
let running = 0;
function drain() {
  while (running < 4 && waiting.size) {
    const next = waiting.values().next().value!;
    waiting.delete(next);
    running++;
    next();
  }
}

export function useCanvasImage(src: string | undefined, visible: boolean, original: boolean, selected: boolean) {
  const [loaded, setLoaded] = useState<string>();
  const [fallback, setFallback] = useState<string>();
  const [granted, setGranted] = useState<string>();
  const thumb = preview(src);
  const target = original || fallback === src || loaded === src ? src : thumb;
  const pending = visible && target !== loaded && !selected ? target : undefined;
  useEffect(() => {
    if (!pending) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let held = false;
    function release() {
      if (!held) return;
      held = false;
      running--;
      drain();
    }
    const start = () => {
      held = true;
      setGranted(pending);
      if (pending !== src) timer = setTimeout(() => setFallback(src), 15_000);
    };
    waiting.add(start);
    drain();
    return () => {
      waiting.delete(start);
      clearTimeout(timer);
      release();
      setGranted(undefined);
    };
  }, [pending, src]);
  const previous = loaded === src || loaded === thumb ? loaded : undefined;
  const href = visible && (selected || granted === target) ? target : previous;
  return {
    href,
    loaded: () => setLoaded(href),
    failed: () => {
      if (href && href !== src) { setFallback(src); return false; }
      if (href) setLoaded(href); // Release the slot on an original-image error too.
      return !!href;
    },
  };
}
