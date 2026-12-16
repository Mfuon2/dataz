"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

type ProgressApi = { start: () => void; done: () => void };



export function RouteProgress() {
  const pathname = usePathname();
  const barRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<ProgressApi | null>(null);
  const isFirstRoute = useRef(true);

  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;

    let shown = false;
    let progress = 0;
    let trickleTimer = 0;
    let hideTimer = 0;

    const render = () => {
      bar.style.transform = `scaleX(${progress})`;
      bar.style.opacity = shown ? "1" : "0";
    };

    const start = () => {
      if (shown) return;
      shown = true;
      progress = 0.08;
      render();
      window.clearInterval(trickleTimer);
      trickleTimer = window.setInterval(() => {

        progress += (0.9 - progress) * 0.14;
        render();
      }, 120);

      window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(done, 6000);
    };

    const done = () => {
      if (!shown) return;
      window.clearInterval(trickleTimer);
      window.clearTimeout(hideTimer);
      progress = 1;
      render();
      hideTimer = window.setTimeout(() => {
        shown = false;
        render();
        window.setTimeout(() => {
          progress = 0;
          bar.style.transform = "scaleX(0)";
        }, 240);
      }, 200);
    };

    apiRef.current = { start, done };

    const isInternalNavigation = (href: string) => {
      try {
        const url = new URL(href, window.location.origin);
        return url.origin === window.location.origin && (url.pathname !== window.location.pathname || url.search !== window.location.search);
      } catch {
        return false;
      }
    };

    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (!anchor) return;
      const href = anchor.getAttribute("href");

      if (!href || !href.startsWith("/") || href.startsWith("//")) return;
      if (!isInternalNavigation(href)) return;
      start();
    };

    const onPopState = () => start();

    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onPopState);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onPopState);
      window.clearInterval(trickleTimer);
      window.clearTimeout(hideTimer);
    };
  }, []);

  useEffect(() => {
    if (isFirstRoute.current) {
      isFirstRoute.current = false;
      return;
    }
    apiRef.current?.done();
  }, [pathname]);

  return <div ref={barRef} className="route-progress-bar" aria-hidden="true" />;
}
