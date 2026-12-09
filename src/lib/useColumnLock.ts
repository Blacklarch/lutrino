import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/**
 * When the sidebar folds or unfolds, an auto-fill grid would gain or lose a
 * column partway through the animation, and its tiles would skip. Instead
 * this works out the column count the grid will end with, holds it while the
 * sidebar animates, and lets the tiles glide there once (via their layout
 * animations). Returns the locked count, or null when nothing is locked.
 */
export function useColumnLock(ref: RefObject<HTMLElement | null>, railCollapsed: boolean, minTile: number) {
  const [cols, setCols] = useState<number | null>(null);
  const prev = useRef(railCollapsed);

  useLayoutEffect(() => {
    if (prev.current === railCollapsed) return;
    prev.current = railCollapsed;
    const grid = ref.current;
    const sidebar = document.querySelector<HTMLElement>(".sidebar");
    if (!grid || !sidebar || getComputedStyle(grid).display !== "grid") return;

    const root = getComputedStyle(document.documentElement);
    const target = parseFloat(root.getPropertyValue(railCollapsed ? "--rail-w" : "--sidebar-w"));
    // The sidebar's width right now, which is mid-animation if toggled twice quickly.
    const now = sidebar.getBoundingClientRect().width;
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
    const finalWidth = grid.clientWidth + (now - target);
    setCols(Math.max(1, Math.floor((finalWidth + gap) / (minTile + gap))));

    const t = setTimeout(() => setCols(null), 420);
    return () => clearTimeout(t);
  }, [railCollapsed, ref, minTile]);

  return cols;
}

export const lockStyle = (cols: number | null) =>
  cols ? { gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` } : undefined;
