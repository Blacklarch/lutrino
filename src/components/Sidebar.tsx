import { useEffect, useRef, useState, type ReactNode } from "react";
import { useStored } from "../lib/useStored";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { Icon, type IconName } from "./Icon";
import { Collapse, PkgIcon, PopNumber, Progress, Spinner, SwapText, spring, quick, type Source } from "./ui";
import type { Item } from "../lib/useHomebrew";

export interface SidebarJob {
  title: string;
  /** Shown until the first log line arrives. */
  waiting: string;
  log: { id: number; text: string }[];
}
import { useActions } from "../lib/actions";
import otter from "../assets/otter.svg";
import { useContextMenu } from "./ContextMenu";

export type View = "library" | "homebrew" | "updates" | "tracked" | "settings";

const nav: { id: View; label: string; icon: IconName }[] = [
  { id: "library", label: "Library", icon: "grid" },
  { id: "updates", label: "Updates", icon: "download" },
];

/** Anything that can live in the Pinned group: a source or a collection. */
type Entry =
  | { kind: "source"; id: Source; key: string; label: string; color: string; ready: boolean }
  | { kind: "collection"; id: string; key: string; label: string; icon: IconName; ready: boolean };

const entries: Entry[] = [
  { kind: "source", id: "homebrew", key: "source:homebrew", label: "Homebrew", color: "var(--src-homebrew)", ready: true },
  // GitHub opens the Tracked releases page rather than filtering the Library.
  { kind: "source", id: "github", key: "source:github", label: "GitHub", color: "var(--src-github)", ready: true },
];

const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
const mod = isMac ? "⌘" : "Ctrl+";

const RAIL_W = 64;
/** Critically damped: about a third of a second, with no bounce at the end. */
const railSpring = { type: "spring", stiffness: 380, damping: 40, mass: 1 } as const;

/** The expanded width, which is a little narrower in small windows. */
function useFullWidth() {
  const query = "(max-width: 1240px)";
  const [narrow, setNarrow] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return narrow ? 204 : 224;
}

/** Which edges of a scrolling area have more content past them. */
function useScrollFade() {
  const ref = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState("none");
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const top = el.scrollTop > 1;
      const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
      setFade(top && bottom ? "both" : top ? "top" : bottom ? "bottom" : "none");
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    for (const child of el.children) ro.observe(child);
    const mo = new MutationObserver(() => {
      for (const child of el.children) ro.observe(child);
      update();
    });
    mo.observe(el, { childList: true, subtree: true });
    return () => {
      el.removeEventListener("scroll", update);
      ro.disconnect();
      mo.disconnect();
    };
  }, []);
  return { ref, fade };
}

/** A section's rows, folding away under its heading: the section closes on
 *  a spring while the rows lift and fade, and they settle back in on opening. */
function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          className="fold"
          initial={{ height: 0 }}
          animate={{ height: "auto" }}
          exit={{ height: 0 }}
          transition={{ type: "spring", stiffness: 260, damping: 32 }}
        >
          <motion.div
            className="nav-group-body"
            initial={{ opacity: 0, y: -10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 300, damping: 30 }}
            style={{ originY: 0 }}
          >
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** A section heading that folds its section away. */
function GroupToggle({ label, open, onToggle }: { label: string; open: boolean; onToggle: () => void }) {
  return (
    <button className="nav-label group-toggle" aria-expanded={open} onClick={onToggle}>
      <span>{label}</span>
      <motion.span className="group-chevron" initial={false} animate={{ rotate: open ? 90 : 0 }} transition={spring}>
        <Icon name="chevron" size={12} stroke={2.6} />
      </motion.span>
    </button>
  );
}

/** The sliding highlight behind the current item. */
function Highlight() {
  return <motion.span layoutId="nav-highlight" className="nav-highlight" transition={spring} />;
}

export function Sidebar({
  view,
  onNavigate,
  source,
  onSource,
  query,
  onQuery,
  homebrewCount,
  githubCount,
  updateCount,
  job,
  collapsed,
  setCollapsed,
  apps,
}: {
  /** Apps pinned to the top, shown in the Pinned group. */
  apps: Item[];
  collapsed: boolean;
  setCollapsed: (c: boolean | ((c: boolean) => boolean)) => void;
  view: View;
  onNavigate: (v: View) => void;
  source: Source | null;
  onSource: (s: Source | null) => void;
  query: string;
  onQuery: (q: string) => void;
  homebrewCount: number;
  githubCount: number;
  updateCount: number;
  /** Whatever is running (a Homebrew task or a GitHub download), as shown here. */
  job: SidebarJob | null;
}) {
  const searchRef = useRef<HTMLInputElement>(null);
  const fullWidth = useFullWidth();
  const { ref: scrollRef, fade } = useScrollFade();
  const [pins, setPins] = useStored<string[]>("lutrino.sidebar.pins", []);
  const [open, setOpen] = useStored("lutrino.sidebar.open", { sources: true });
  const toggleGroup = (g: "sources") => setOpen((o) => ({ ...o, [g]: !o[g] }));
  const lastLine = job?.log[job.log.length - 1]?.text;

  const focusSearch = () => {
    setCollapsed(false);
    // Wait a frame so the field is visible again before it takes focus.
    requestAnimationFrame(() => {
      searchRef.current?.focus();
      searchRef.current?.select();
    });
  };

  // ⌘K jumps to search, ⌘B shows or hides the sidebar.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const k = e.key.toLowerCase();
      if (k === "k") {
        e.preventDefault();
        focusSearch();
      } else if (k === "b") {
        e.preventDefault();
        setCollapsed((c) => !c);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const go = (v: View, s: Source | null = null) => {
    onSource(s);
    onNavigate(v);
  };

  const togglePin = (key: string) => setPins((p) => (p.includes(key) ? p.filter((k) => k !== key) : [...p, key]));
  const pinned = pins.map((k) => entries.find((e) => e.key === k)).filter((e): e is Entry => !!e);
  const unpinnedSources = entries.filter((e) => e.kind === "source" && !pins.includes(e.key));

  const row = (e: Entry) => (
    <EntryRow
      key={e.key}
      entry={e}
      pinned={pins.includes(e.key)}
      current={e.kind === "source" && (e.id === "github" ? view === "tracked" : view === "homebrew")}
      count={e.kind === "source" ? (e.id === "homebrew" ? homebrewCount : e.id === "github" ? githubCount : null) : null}
      collapsed={collapsed}
      onOpen={() => {
        if (e.kind !== "source") return;
        if (e.id === "github") go("tracked");
        // Each source has its own page; clicking it again stays there.
        else go("homebrew");
      }}
      onTogglePin={() => togglePin(e.key)}
    />
  );

  return (
    // One LayoutGroup for the whole sidebar: the highlight glides between any
    // two items (main, Pinned, Sources, Settings), and rows glide between
    // their group and Pinned.
    <LayoutGroup id="sidebar">
    <motion.aside
      className={`sidebar${collapsed ? " collapsed" : ""}`}
      aria-label="Sidebar"
      initial={false}
      animate={{ width: collapsed ? RAIL_W : fullWidth }}
      transition={railSpring}
    >
      {/* Space for the macOS window buttons; also lets you drag the window. */}
      <div className="drag-strip" data-tauri-drag-region />

      <div className="brand" data-tauri-drag-region>
        <motion.span className="brand-mark" whileHover={{ rotate: -8, scale: 1.06 }} transition={spring}>
          <span className="bm-logo">
            <img src={otter} alt="" draggable={false} />
          </span>
        </motion.span>
        <span className="brand-name fade">Lutrino</span>
        <button
          className="icon-btn plain collapse-btn"
          onClick={() => setCollapsed(true)}
          aria-label="Hide sidebar"
          title={`Hide sidebar (${mod}B)`}
          tabIndex={collapsed ? -1 : 0}
        >
          <Icon name="sidebar" size={17} />
        </button>
      </div>

      {/* In the collapsed rail, its own button below the logo brings the sidebar back. */}
      <Collapse show={collapsed} gap={18}>
        <div className="expand-row">
          <button
            className="icon-btn plain expand-btn"
            onClick={() => setCollapsed(false)}
            aria-label="Show sidebar"
            title={`Show sidebar (${mod}B)`}
          >
            <Icon name="sidebar" size={17} />
          </button>
        </div>
      </Collapse>

      <label
        className="search"
        title={collapsed ? `Search (${mod}K)` : undefined}
        onMouseDown={(e) => {
          if (!collapsed) return;
          e.preventDefault();
          focusSearch();
        }}
      >
        <span className="ni-icon">
          <Icon name="search" />
        </span>
        <input
          ref={searchRef}
          type="search"
          className="fade"
          placeholder="Search"
          aria-label="Search your library"
          tabIndex={collapsed ? -1 : 0}
          value={query}
          onChange={(e) => {
            onQuery(e.target.value);
            if (view !== "library") go("library", source);
          }}
          onKeyDown={(e) => e.key === "Escape" && (onQuery(""), e.currentTarget.blur())}
        />
        <span className="fade search-trail">
          <AnimatePresence initial={false} mode="popLayout">
            {query ? (
              <motion.button
                key="clear"
                className="search-clear"
                aria-label="Clear search"
                onClick={() => onQuery("")}
                initial={{ opacity: 0, scale: 0.6 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.6, transition: quick }}
                transition={spring}
              >
                <Icon name="close" size={11} stroke={2.6} />
              </motion.button>
            ) : (
              <motion.span key="kbd" className="kbd" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: quick }}>
                {mod}K
              </motion.span>
            )}
          </AnimatePresence>
        </span>
      </label>

      {/* The middle scrolls when the window is short; search stays at the top
          and the footer at the bottom. */}
      <div className="sidebar-scroll" ref={scrollRef} data-fade={fade}>
      <nav className="nav-group" aria-label="Main">
        {nav.map((item) => {
          const current = view === item.id && !(item.id === "library" && source);
          const badge = item.id === "updates" && updateCount > 0;
          return (
            <button
              key={item.id}
              className="nav-item"
              aria-current={current ? "page" : undefined}
              onClick={() => go(item.id)}
              title={collapsed ? item.label + (badge ? ` (${updateCount})` : "") : undefined}
            >
              {current && <Highlight />}
              <span className="ni-icon">
                <Icon name={item.icon} size={18} />
                {badge && <span className="rail-dot" />}
              </span>
              <span className="nav-text fade">
                <span className="grow">{item.label}</span>
                <AnimatePresence initial={false}>
                  {badge && (
                    <motion.span
                      className="count-pill"
                      initial={{ scale: 0, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      exit={{ scale: 0, opacity: 0 }}
                      transition={spring}
                    >
                      <PopNumber value={updateCount} />
                    </motion.span>
                  )}
                </AnimatePresence>
              </span>
            </button>
          );
        })}
      </nav>

      {/* One LayoutGroup so a row glides between its group and Pinned. */}
      <>
        <Collapse show={pinned.length + apps.length > 0} gap={18}>
          <div className="nav-group">
            <Collapse show={!collapsed} gap={2}>
              <div className="nav-label">Pinned</div>
            </Collapse>
            {pinned.map(row)}
            {apps.map((p) => (
              <AppRow key={p.id} pkg={p} collapsed={collapsed} />
            ))}
          </div>
        </Collapse>

        <Collapse show={!collapsed && unpinnedSources.length > 0} gap={18}>
          <div className="nav-group">
            <GroupToggle label="Sources" open={open.sources} onToggle={() => toggleGroup("sources")} />
            <Fold open={open.sources}>{unpinnedSources.map(row)}</Fold>
          </div>
        </Collapse>

      </>
      </div>

      <AnimatePresence mode="popLayout" initial={false}>
        {job && collapsed && (
          <motion.div
            key="mini"
            className="job-mini"
            title={job.title}
            initial={{ opacity: 0, scale: 0.7 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.7, transition: quick }}
            transition={spring}
          >
            <Spinner size={16} />
          </motion.div>
        )}
        {job && !collapsed && (
          <motion.div
            key="card"
            className="job-card"
            initial={{ opacity: 0, y: 16, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.97, transition: quick }}
            transition={spring}
          >
            <div className="job-heading">
              <Spinner size={14} />
              <span className="job-title">{job.title}</span>
            </div>
            <Progress />
            <div className="log-line">
              <SwapText text={lastLine ?? job.waiting} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="sidebar-foot">
        <button
          className="nav-item"
          aria-current={view === "settings" ? "page" : undefined}
          onClick={() => go("settings")}
          title={collapsed ? `Settings (${mod},)` : undefined}
        >
          {view === "settings" && <Highlight />}
          <span className="ni-icon">
            <Icon name="gear" size={18} />
          </span>
          <span className="nav-text fade">
            <span className="grow">Settings</span>
            <span className="kbd">{mod},</span>
          </span>
        </button>
      </div>
    </motion.aside>
    </LayoutGroup>
  );
}

/** An app pinned to the top. Click to find it in the Library; right-click for its menu. */
function AppRow({ pkg, collapsed }: { pkg: Item; collapsed: boolean }) {
  const actions = useActions();
  const openMenu = useContextMenu();
  return (
    <motion.div layoutId={`entry-app:${pkg.id}`} layout="position" className="nav-row" transition={spring}>
      <button
        className="nav-item small"
        onClick={() => actions.reveal(pkg.id)}
        onContextMenu={(e) => openMenu(e, actions.menuFor(pkg, { reveal: true }))}
        title={collapsed ? pkg.name : undefined}
      >
        <span className="ni-icon">
          <PkgIcon pkg={pkg} size={18} />
          {pkg.latest && !pkg.pinned && <span className="rail-dot" />}
        </span>
        <span className="nav-text fade">
          <span className="grow">{pkg.name}</span>
          <span className="trail">{pkg.latest && !pkg.pinned && <span className="update-dot" />}</span>
        </span>
      </button>
      <button
        className="pin-btn"
        onClick={() => actions.toggleFavourite(pkg)}
        aria-label={`Unpin ${pkg.name}`}
        title="Unpin"
        tabIndex={collapsed ? -1 : 0}
      >
        <Icon name="unpin" size={14} />
      </button>
    </motion.div>
  );
}

/**
 * A source or collection. The pin button sits beside the row's own button
 * (never inside it), and shows when you hover or tab to the row.
 */
function EntryRow({
  entry,
  pinned,
  current,
  count,
  collapsed,
  onOpen,
  onTogglePin,
}: {
  entry: Entry;
  pinned: boolean;
  current: boolean;
  count: number | null;
  collapsed: boolean;
  onOpen: () => void;
  onTogglePin: () => void;
}) {
  let icon: ReactNode;
  if (entry.kind === "source") icon = <span className="dot" style={{ background: entry.color }} />;
  else
    icon = (
      <span className="faint-icon">
        <Icon name={entry.icon} />
      </span>
    );

  return (
    <motion.div layoutId={`entry-${entry.key}`} layout="position" className="nav-row" transition={spring}>
      <button
        className="nav-item small"
        aria-current={current ? "page" : undefined}
        aria-disabled={!entry.ready || undefined}
        onClick={() => entry.ready && onOpen()}
        title={collapsed ? entry.label + (entry.ready ? "" : " (coming soon)") : undefined}
      >
        {current && <Highlight />}
        <span className={`ni-icon${entry.ready ? "" : " dim"}`}>{icon}</span>
        <span className={`nav-text fade${entry.ready ? "" : " dim"}`}>
          <span className="grow">{entry.label}</span>
          <span className="trail">{count != null ? <span className="nav-count">{count}</span> : !entry.ready && <span className="soon">Soon</span>}</span>
        </span>
      </button>
      <button
        className="pin-btn"
        onClick={onTogglePin}
        aria-label={pinned ? `Unpin ${entry.label}` : `Pin ${entry.label}`}
        title={pinned ? "Unpin" : "Pin to top"}
        tabIndex={collapsed ? -1 : 0}
      >
        <Icon name={pinned ? "unpin" : "pin"} size={14} />
      </button>
    </motion.div>
  );
}
