"use client";

import React, { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown } from "lucide-react";

// Scroll only the message viewport. Following thoughts at the bottom must not
// move the case grid or pull a reader away from an older citation.
export function InspirationThread({ children, lastTurn }: { children:ReactNode; lastTurn?:string }) {
  const viewport=useRef<HTMLDivElement>(null);
  const pinned=useRef(true);
  const [away,setAway]=useState(false);
  const latest=()=>{
    const el=viewport.current;
    if (!el) return;
    pinned.current=true;
    el.scrollTop=el.scrollHeight;
    setAway(false);
  };
  useLayoutEffect(()=>{
    if (pinned.current) latest();
  },[lastTurn]);
  useLayoutEffect(()=>{
    const el=viewport.current;
    if (!el) return;
    const resize=new ResizeObserver(()=>{
      if (pinned.current || el.clientHeight>=el.scrollHeight) latest();
    });
    resize.observe(el);
    return ()=>resize.disconnect();
  },[]);
  return <>
    <div ref={viewport} className="max-h-[40dvh] space-y-4 overflow-y-auto overscroll-contain [overflow-wrap:anywhere] lg:max-h-none"
      aria-label="灵感对话记录" role="log" aria-live="polite" onScroll={event=>{
        const el=event.currentTarget;
        pinned.current=el.scrollHeight-el.clientHeight-el.scrollTop<24;
        setAway(!pinned.current);
      }}>{children}</div>
    {away && <button type="button" className="mx-auto inline-flex min-h-8 items-center gap-1 rounded-full px-3 text-xs text-accent-deep hover:bg-accent-soft"
      onClick={latest}><ArrowDown className="size-3.5" aria-hidden/>回到最新</button>}
  </>;
}
