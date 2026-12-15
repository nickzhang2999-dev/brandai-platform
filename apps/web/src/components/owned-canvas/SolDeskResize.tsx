"use client";

import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { SOL_DESK_MAX, SOL_DESK_MIN, solDeskWidth, type SolPreferences } from "./sol-personal";

type Props = { prefs: SolPreferences; onCommit: (px?: number) => void };

export function SolDeskResize({ prefs, onCommit }: Props) {
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; width: number } | null>(null);
  const [limit, setLimit] = useState(SOL_DESK_MAX);
  const [preview, setPreview] = useState<number>();
  const clamp = (n: number) => Math.max(SOL_DESK_MIN, Math.min(limit, Math.round(n)));
  const width = clamp(preview ?? solDeskWidth(prefs));

  function cancel() {
    drag.current = null;
    setPreview(undefined);
  }

  useLayoutEffect(() => {
    const panel = handle.current!.parentElement!;
    const canvas = panel.previousElementSibling as HTMLElement;
    // Split only the remaining space when the project sidebar is docked.
    const measure = () => {
      const available = canvas.offsetWidth + panel.offsetWidth;
      if (available) setLimit(Math.max(SOL_DESK_MIN, Math.min(SOL_DESK_MAX, Math.floor(available / 2))));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    observer.observe(panel);
    measure();
    window.addEventListener("blur", cancel);
    return () => {
      observer.disconnect();
      window.removeEventListener("blur", cancel);
      panel.style.removeProperty("--desk-adjusted-width");
    };
  }, []);

  // Keep pointer moves local. Only the final preference goes through the editor.
  useLayoutEffect(() => {
    handle.current!.parentElement!.style.setProperty("--desk-adjusted-width", width + "px");
  }, [width]);

  function move(event: PointerEvent, finish: boolean) {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    const next = clamp(start.width + start.x - event.clientX);
    if (!finish) return setPreview(next);
    cancel();
    if (next !== start.width) onCommit(next);
  }

  return <div ref={handle} className="sd-resize" role="separator" tabIndex={0}
    aria-label="调整对话栏宽度" aria-orientation="vertical" aria-valuemin={SOL_DESK_MIN}
    aria-valuemax={limit} aria-valuenow={width} aria-valuetext={width + " 像素"}
    title="左右拖动调整宽度，双击恢复预设" data-dragging={preview !== undefined || undefined}
    onPointerDown={e => {
      if (e.button !== 0 || !e.isPrimary || drag.current) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      e.currentTarget.focus({ preventScroll: true });
      drag.current = { id: e.pointerId, x: e.clientX, width };
      setPreview(width);
    }}
    onPointerMove={e => move(e, false)} onPointerUp={e => move(e, true)}
    onLostPointerCapture={e => { if (drag.current?.id === e.pointerId) cancel(); }}
    onPointerCancel={e => { if (drag.current?.id === e.pointerId) cancel(); }}
    onDoubleClick={() => onCommit()}
    onKeyDown={e => {
      const step = e.shiftKey ? 32 : 8;
      if (e.key === "Escape" && drag.current) cancel();
      else if (drag.current) return;
      else if (e.key === "Enter") onCommit();
      else if (e.key === "Home") onCommit(SOL_DESK_MIN);
      else if (e.key === "End") onCommit(limit);
      else if (e.key === "ArrowLeft") onCommit(clamp(width + step));
      else if (e.key === "ArrowRight") onCommit(clamp(width - step));
      else return;
      e.preventDefault();
      e.stopPropagation();
    }} />;
}
