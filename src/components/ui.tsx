import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion, type Transition } from "motion/react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "./Icon";
import { iconFor, live, type Package } from "../lib/homebrew";
import { useSettings } from "../lib/settings";

export type Source = "homebrew" | "github";
export const sourceLabel: Record<Source, string> = { homebrew: "Homebrew", github: "GitHub" };

/** Shared motion presets so everything moves with the same feel. */
export const spring: Transition = { type: "spring", stiffness: 520, damping: 38, mass: 0.8 };
export const softSpring: Transition = { type: "spring", stiffness: 300, damping: 30 };
export const ease: Transition = { duration: 0.22, ease: [0.22, 1, 0.36, 1] };
export const quick: Transition = { duration: 0.12, ease: [0.4, 0, 1, 1] };

type IconSpec = { letter: string; color: string; fg: string };

export function AppIcon({
  icon,
  size = 48,
  src,
  plate,
}: {
  icon: IconSpec;
  size?: number;
  src?: string | null;
  /** Put the image on a light plate: website logos are often transparent. */
  plate?: boolean;
}) {
  const radius = Math.round(size * 0.28);
  return (
    <div className="app-icon" style={{ width: size, height: size, borderRadius: radius }} aria-hidden="true">
      {/* The letter tile shows until (or unless) a real icon arrives. */}
      <span
        className="app-icon-letter"
        style={{
          background: icon.color,
          color: icon.fg,
          fontSize: icon.letter.length > 1 ? size * 0.36 : size * 0.46,
          borderRadius: radius,
        }}
      >
        {icon.letter}
      </span>
      {/* initial={false}: an icon that's already cached shows at once, with no fade. */}
      <AnimatePresence initial={false}>
        {src && (
          <motion.img
            key={src}
            src={src}
            alt=""
            className={`app-icon-img${plate ? " plate" : ""}`}
            initial={{ opacity: 0, scale: 0.85 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={ease}
            draggable={false}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

// ---------- Real app icons ----------

const iconCache = new Map<string, Promise<string | null>>();
/** Icons that have finished loading, readable without waiting a frame. */
const iconReady = new Map<string, string | null>();

function loadIcon(path: string) {
  let p = iconCache.get(path);
  if (!p) {
    p = invoke<string | null>("app_icon", { path })
      .catch(() => null)
      .then((s) => {
        iconReady.set(path, s);
        return s;
      });
    iconCache.set(path, p);
  }
  return p;
}

/** A package's icon: the app's own icon for casks, a letter tile otherwise. */
// Icons from project websites: a few at a time, so a long list of
// dependencies doesn't open dozens of connections at once.
let siteActive = 0;
const siteQueue: (() => void)[] = [];
function loadSiteIcon(homepage: string) {
  const key = `site:${homepage}`;
  let p = iconCache.get(key);
  if (!p) {
    p = new Promise<string | null>((resolve) => {
      const start = () => {
        siteActive++;
        invoke<string | null>("site_icon", { homepage })
          .catch(() => null)
          .then((s) => {
            iconReady.set(key, s);
            resolve(s);
            siteActive--;
            siteQueue.shift()?.();
          });
      };
      if (siteActive < 4) start();
      else siteQueue.push(start);
    });
    iconCache.set(key, p);
  }
  return p;
}

/** A package's icon: an app's own icon; otherwise (or when it has none) one
 *  from the project's website when allowed; else a letter tile. */
export function PkgIcon({ pkg, size = 48 }: { pkg: Package; size?: number }) {
  const { settings } = useSettings();
  const path = live && pkg.kind === "cask" && pkg.path?.endsWith(".app") ? pkg.path : null;
  const site = live && settings.webIcons && pkg.homepage ? pkg.homepage : null;
  const cached = () => {
    const own = path ? iconReady.get(path) : undefined;
    if (own) return own;
    if (site && (!path || own === null)) return iconReady.get(`site:${site}`) ?? null;
    return null;
  };
  // Start from the cache so a remounted icon never flashes its letter tile.
  const [src, setSrc] = useState<string | null>(cached);
  // Not the app's own icon, so it came from the website.
  const fromSite = !!src && !(path && iconReady.get(path) === src);
  // GitHub avatars are full squares; other site logos get a plate.
  const plate = fromSite && !/^https?:\/\/(?:www\.)?github\.com\//.test(site ?? "");

  useEffect(() => {
    let alive = true;
    const set = (s: string | null) => alive && setSrc(s);
    (async () => {
      const own = path ? (iconReady.has(path) ? iconReady.get(path)! : await loadIcon(path)) : null;
      if (own) return set(own);
      if (!site) return set(null);
      const key = `site:${site}`;
      set(iconReady.has(key) ? iconReady.get(key)! : await loadSiteIcon(site));
    })();
    return () => {
      alive = false;
    };
  }, [path, site]);

  return <AppIcon icon={iconFor(pkg)} size={size} src={src} plate={plate} />;
}

// ---------- Small pieces ----------

export function SourceChip({ source, children }: { source: Source; children?: ReactNode }) {
  return <span className={`src-chip ${source}`}>{children ?? sourceLabel[source]}</span>;
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <motion.button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="switch"
      onClick={() => onChange(!checked)}
      initial={false}
      animate={{ backgroundColor: checked ? "#2f6feb" : "#34343a" }}
      transition={ease}
      whileTap={{ scale: 0.94 }}
    >
      <motion.span
        initial={false}
        animate={{ x: checked ? 16 : 0, backgroundColor: checked ? "#ffffff" : "#a1a1aa" }}
        transition={spring}
      />
    </motion.button>
  );
}

export function Spinner({ size = 16 }: { size?: number }) {
  return (
    <motion.span
      className="spinner"
      animate={{ rotate: 360 }}
      transition={{ repeat: Infinity, duration: 0.9, ease: "linear" }}
    >
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
        <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
      </svg>
    </motion.span>
  );
}

/** A number that rolls when it changes. */
export function PopNumber({ value }: { value: number }) {
  return (
    <span className="pop-number">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={value}
          initial={{ y: "70%", opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: "-70%", opacity: 0 }}
          transition={spring}
        >
          {value}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** Text that crossfades when it changes, without moving its neighbours. */
export function SwapText({ text }: { text: string }) {
  return (
    <span className="swap-text">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={text}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={ease}
        >
          {text}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** Progress bar: a set percentage, or an endless sweep when it's unknown. */
export function Progress({ percent }: { percent?: number }) {
  return (
    <div className="progress">
      {percent == null ? (
        <motion.div
          style={{ width: "40%" }}
          initial={{ x: "-110%" }}
          animate={{ x: "260%" }}
          transition={{ repeat: Infinity, duration: 1.4, ease: [0.45, 0, 0.55, 1] }}
        />
      ) : (
        <motion.div initial={{ width: 0 }} animate={{ width: `${percent}%` }} transition={softSpring} />
      )}
    </div>
  );
}

/**
 * Collapses and expands its children's height. `gap` is the parent's flex
 * gap, folded in so neighbours don't jump when this appears or leaves.
 */
export function Collapse({ show, gap = 0, children }: { show: boolean; gap?: number; children: ReactNode }) {
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div
          initial={{ height: 0, opacity: 0, marginBottom: -gap }}
          animate={{ height: "auto", opacity: 1, marginBottom: 0 }}
          exit={{ height: 0, opacity: 0, marginBottom: -gap }}
          transition={ease}
          style={{ overflow: "hidden" }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function Toast({ tone, text, onClose }: { tone: "ok" | "error"; text: string; onClose: () => void }) {
  return (
    <motion.div
      layout
      className={`toast ${tone}`}
      role="status"
      initial={{ opacity: 0, y: 24, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 12, scale: 0.98, transition: quick }}
      transition={spring}
    >
      <span className="toast-icon">
        <Icon name={tone === "ok" ? "check" : "close"} size={14} stroke={2.6} />
      </span>
      <span style={{ flex: 1 }}>{text}</span>
      <button className="icon-btn plain" style={{ width: 28, height: 28 }} aria-label="Dismiss" onClick={onClose}>
        <Icon name="close" size={13} stroke={2.2} />
      </button>
    </motion.div>
  );
}
