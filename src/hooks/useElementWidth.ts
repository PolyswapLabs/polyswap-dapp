"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Tracks an element's rendered width in whole CSS pixels. Returns a callback ref, so it also
 * works for elements mounted later (e.g. once data loads). Width is null until measured, and
 * on the server.
 */
export function useElementWidth<T extends Element>(): [(element: T | null) => void, number | null] {
  const [element, setElement] = useState<T | null>(null);
  const [width, setWidth] = useState<number | null>(null);

  useEffect(() => {
    if (!element) return;
    const update = () => {
      const next = Math.round(element.getBoundingClientRect().width);
      setWidth(next > 0 ? next : null);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);

  return [useCallback((node: T | null) => setElement(node), []), width];
}
