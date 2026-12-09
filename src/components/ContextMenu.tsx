import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { Icon, type IconName } from "./Icon";
import { quick } from "./ui";

export type MenuItem =
  | { label: string; icon?: IconName; onSelect: () => void; danger?: boolean; disabled?: boolean; hint?: string }
  | "separator";

type Open = (
  e: { clientX: number; clientY: number; preventDefault: () => void },
  items: MenuItem[],
  /** Called once the menu closes, however it closes. */
  onClose?: () => void,
) => void;
const MenuContext = createContext<Open>(() => {});

/** Opens the app's right-click menu at the pointer. */
export const useContextMenu = () => useContext(MenuContext);

export function ContextMenuProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[]; key: number; onClose?: () => void } | null>(null);
  const close = useCallback(() => setMenu(null), []);
  // Tell whoever opened a menu that it has gone, including when another
  // right-click replaces it.
  const last = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    const prev = last.current;
    last.current = menu?.onClose;
    if (prev && prev !== menu?.onClose) prev();
  }, [menu]);

  const open: Open = useCallback((e, items, onClose) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, items, key: Date.now(), onClose });
  }, []);

  // The web view's own menu (Reload, Inspect…) makes no sense in an app.
  // Text fields keep theirs, for cut, copy and paste.
  useEffect(() => {
    const onMenu = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (!t.closest("input, textarea, [contenteditable]")) e.preventDefault();
    };
    window.addEventListener("contextmenu", onMenu);
    return () => window.removeEventListener("contextmenu", onMenu);
  }, []);

  return (
    <MenuContext.Provider value={open}>
      {children}
      <AnimatePresence>
        {menu && (
          <LayoutGroup key={menu.key} id={`menu-${menu.key}`}>
            <Menu x={menu.x} y={menu.y} items={menu.items} onClose={close} />
          </LayoutGroup>
        )}
      </AnimatePresence>
    </MenuContext.Provider>
  );
}

function Menu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  /** The item under the pointer or keyboard focus; its highlight glides between items. */
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState({ left: x, top: y, originX: 0, originY: 0 });

  // Keep it on screen: flip left or up when it would run off an edge.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const pad = 8;
    const flipX = x + width > innerWidth - pad;
    const flipY = y + height > innerHeight - pad;
    setPos({
      left: flipX ? Math.max(pad, x - width) : x,
      top: flipY ? Math.max(pad, y - height) : y,
      originX: flipX ? 1 : 0,
      originY: flipY ? 1 : 0,
    });
    el.focus();
  }, [x, y]);

  useEffect(() => {
    const away = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("wheel", onClose, { passive: true });
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("wheel", onClose);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  // Arrow keys move between items, Home/End jump, Enter picks.
  const onKeyDown = (e: React.KeyboardEvent) => {
    const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    if (!buttons.length) return;
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let next = -1;
    if (e.key === "ArrowDown") next = (i + 1) % buttons.length;
    else if (e.key === "ArrowUp") next = i <= 0 ? buttons.length - 1 : i - 1;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = buttons.length - 1;
    if (next >= 0) {
      e.preventDefault();
      buttons[next].focus();
    }
  };

  return (
    <motion.div
      ref={ref}
      role="menu"
      tabIndex={-1}
      className="context-menu"
      style={{ left: pos.left, top: pos.top, originX: pos.originX, originY: pos.originY }}
      initial={{ opacity: 0, scale: 0.9, y: pos.originY ? 6 : -6 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.96, transition: quick }}
      transition={{ type: "spring", stiffness: 620, damping: 36 }}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
      onPointerLeave={() => {
        setActive(-1);
        ref.current?.focus();
      }}
    >
      {items.map((item, i) =>
        item === "separator" ? (
          <motion.div
            key={i}
            className="menu-sep"
            role="separator"
            initial={{ opacity: 0, scaleX: 0.6 }}
            animate={{ opacity: 1, scaleX: 1 }}
            transition={{ duration: 0.2, delay: 0.03 + i * 0.016 }}
          />
        ) : (
          <motion.button
            key={i}
            role="menuitem"
            className={`menu-item${item.danger ? " danger" : ""}${active === i ? " active" : ""}`}
            disabled={item.disabled}
            initial={{ opacity: 0, x: -6 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ type: "spring", stiffness: 600, damping: 38, delay: 0.02 + i * 0.016 }}
            whileTap={{ scale: 0.98 }}
            onClick={() => {
              onClose();
              item.onSelect();
            }}
            onFocus={() => setActive(i)}
            onPointerMove={(e) => {
              if (active !== i) e.currentTarget.focus();
            }}
          >
            {active === i && (
              <motion.span
                layoutId="menu-highlight"
                className={`menu-highlight${item.danger ? " danger" : ""}`}
                transition={{ type: "spring", stiffness: 900, damping: 50 }}
              />
            )}
            <span className="menu-icon">{item.icon && <Icon name={item.icon} size={15} />}</span>
            <span className="grow">{item.label}</span>
            {item.hint && <span className="menu-hint">{item.hint}</span>}
          </motion.button>
        ),
      )}
    </motion.div>
  );
}
