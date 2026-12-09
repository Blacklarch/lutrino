import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { AnimatePresence, LayoutGroup, motion, useAnimate } from "motion/react";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { Icon } from "../components/Icon";
import { Collapse, PkgIcon, SourceChip, Spinner, SwapText, ease, quick, sourceLabel, spring, type Source } from "../components/ui";
import { brew, live, timeAgo } from "../lib/homebrew";
import type { Homebrew, Item } from "../lib/useHomebrew";
import { lockStyle, useColumnLock } from "../lib/useColumnLock";
import { useSettings } from "../lib/settings";
import { useActions } from "../lib/actions";
import otter from "../assets/otter.svg";
import { useContextMenu } from "../components/ContextMenu";

type Tab = "all" | "cask" | "formula" | "pinned";
const tabs: { id: Tab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "cask", label: "Apps" },
  { id: "formula", label: "Command-line tools" },
  { id: "pinned", label: "Held" },
];
type Sort = "name" | "recent";

export function Library({
  hb,
  source,
  query,
  onQuery,
  onTrackRelease,
  onRefresh,
  refreshing,
  onGoUpdates,
  railCollapsed,
  favourites,
  focus,
}: {
  railCollapsed: boolean;
  /** Apps pinned to the top, in pin order. */
  favourites: string[];
  /** Select this package (from the sidebar or a menu). */
  focus: { id: string; n: number } | null;
  hb: Homebrew;
  source: Source | null;
  query: string;
  onQuery: (q: string) => void;
  onTrackRelease: () => void;
  /** Re-reads what's installed and looks for new apps to track. */
  onRefresh: () => Promise<void>;
  refreshing: boolean;
  onGoUpdates: () => void;
}) {
  const [tab, setTab] = useState<Tab>("all");
  const { settings } = useSettings();
  const actions = useActions();
  const openMenu = useContextMenu();
  const [onlyUpdates, setOnlyUpdates] = useState(false);
  const [showDeps, setShowDeps] = useState(settings.showDependencies);
  const [sort, setSort] = useState<Sort>(settings.defaultSort);
  const [layout, setLayout] = useState<"grid" | "list">(settings.defaultLayout);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const { packages, loading, status } = hb;
  const firstLoad = loading && packages.length === 0;
  const updates = packages.filter((p) => p.latest && !p.pinned).length;
  const installed = packages.filter((p) => p.onRequest).length;
  const hidden = packages.length - installed;

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = packages.filter(
      (p) =>
        (source == null || (p.source ?? "homebrew") === source) &&
        (showDeps || p.onRequest) &&
        (tab === "all" || (tab === "pinned" ? p.pinned : p.kind === tab)) &&
        (!onlyUpdates || p.latest) &&
        (!q || p.name.toLowerCase().includes(q) || p.token.includes(q) || p.desc?.toLowerCase().includes(q)),
    );
    if (sort === "recent") list.sort((a, b) => (b.installedAt ?? 0) - (a.installedAt ?? 0));
    // Apps pinned to the top come first, in the order they were pinned.
    const rank = (id: string) => {
      const i = favourites.indexOf(id);
      return i < 0 ? Infinity : i;
    };
    return list.sort((a, b) => (rank(a.id) === rank(b.id) ? 0 : rank(a.id) - rank(b.id)));
  }, [packages, source, tab, query, onlyUpdates, showDeps, sort, favourites]);

  const selected = visible.find((p) => p.id === selectedId) ?? visible[0] ?? null;

  const gridRef = useRef<HTMLDivElement>(null);

  // The ring lives inside the selected tile, so it moves with the tile
  // whatever the grid does. On a click we note where the old ring was, and
  // the new one glides over from there.
  const ringEl = useRef<HTMLElement | null>(null);
  const ringFrom = useRef<DOMRect | null>(null);
  const select = useCallback((id: string) => {
    ringFrom.current = ringEl.current?.getBoundingClientRect() ?? null;
    setSelectedId(id);
  }, []);
  const ringApi = useMemo(() => ({ el: ringEl, from: ringFrom }), []);

  const lockCols = useColumnLock(gridRef, railCollapsed, 168);

  // Right-click, via a ref so tiles (which are memoised) never need re-rendering for it.
  const latest = useRef({ packages, actions, openMenu });
  latest.current = { packages, actions, openMenu };
  // Right-click leaves the selection (and the details panel) alone; the tile
  // just shows it's the one the menu is for until the menu closes.
  const [menuTarget, setMenuTarget] = useState<string | null>(null);
  const menu = useCallback((e: React.MouseEvent, id: string) => {
    const { packages, actions, openMenu } = latest.current;
    const pkg = packages.find((p) => p.id === id);
    if (!pkg) return;
    setMenuTarget(id);
    openMenu(e, actions.menuFor(pkg), () => setMenuTarget((t) => (t === id ? null : t)));
  }, []);

  // Asked to show a package: clear whatever filter hides it, select it and
  // scroll it into view.
  useEffect(() => {
    if (!focus) return;
    const pkg = packages.find((p) => p.id === focus.id);
    if (!pkg) return;
    setTab("all");
    setOnlyUpdates(false);
    if (!pkg.onRequest) setShowDeps(true);
    onQuery("");
    setSelectedId(pkg.id);
    const raf = requestAnimationFrame(() =>
      document.querySelector(`[data-pkg="${CSS.escape(pkg.id)}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }),
    );
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.n]);

  if (status && !status.installed) return <NoHomebrew />;

  return (
    <>
      <main className="panel main">
        <div className="main-scroll">
          <header className="page-head" data-tauri-drag-region>
            <div style={{ minWidth: 0 }}>
              <h1 className="page-title">{source ? sourceLabel[source] : "Library"}</h1>
              <p className="page-sub">
                {firstLoad ? (
                  "Reading Homebrew…"
                ) : (
                  <>
                    {installed} installed
                    {updates > 0 && (
                      <>
                        <span className="sep">·</span>
                        <button className="link-btn" onClick={onGoUpdates}>
                          {updates} update{updates === 1 ? "" : "s"} ready
                        </button>
                      </>
                    )}
                    {!live && (
                      <>
                        <span className="sep">·</span>sample data
                      </>
                    )}
                  </>
                )}
              </p>
            </div>
            <div className="row">
              <motion.button
                className="icon-btn refresh-btn"
                onClick={() => onRefresh()}
                disabled={refreshing}
                aria-label="Refresh"
                title="Refresh: re-read installed apps and look for new ones to track"
                whileTap={{ scale: 0.92 }}
                transition={spring}
              >
                <motion.span
                  style={{ display: "grid" }}
                  animate={refreshing ? { rotate: 360 } : { rotate: 0 }}
                  transition={refreshing ? { repeat: Infinity, duration: 0.9, ease: "linear" } : { duration: 0 }}
                >
                  <Icon name="refresh" />
                </motion.span>
              </motion.button>
              <button className="btn" onClick={onTrackRelease}>
                <Icon name="plus" />
                Track a release
              </button>
              <button className="btn primary" onClick={onGoUpdates} disabled={firstLoad || updates === 0}>
                <Icon name={updates === 0 && !firstLoad ? "check" : "download"} stroke={2.2} />
                {firstLoad ? "Updates" : updates === 0 ? "Up to date" : "Review updates"}
              </button>
            </div>
          </header>

          <LayoutGroup id="library-tabs">
            <div className="tabs" role="tablist">
              {tabs.map((t) => (
                <button key={t.id} role="tab" className="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>
                  {t.label}
                  {tab === t.id && <motion.span layoutId="tab-underline" className="tab-underline" transition={spring} />}
                </button>
              ))}
            </div>
          </LayoutGroup>

          <div className="toolbar">
            <label className="search">
              <Icon name="search" />
              <input
                type="search"
                placeholder="Filter library"
                aria-label="Filter library"
                value={query}
                onChange={(e) => onQuery(e.target.value)}
              />
            </label>
            <div className="row" style={{ gap: 8 }}>
              <button className="chip-btn" aria-pressed={onlyUpdates} onClick={() => setOnlyUpdates(!onlyUpdates)}>
                <span className="dot" style={{ width: 8, height: 8, background: "var(--accent)" }} />
                Has update
              </button>
              {hidden > 0 && (
                <button className="chip-btn" aria-pressed={showDeps} onClick={() => setShowDeps(!showDeps)}>
                  Dependencies
                  <span className="chip-count">{hidden}</span>
                </button>
              )}
              <button className="chip-btn" onClick={() => setSort(sort === "name" ? "recent" : "name")} title="Change sort order">
                <Icon name="sort" size={14} />
                <SwapText text={sort === "name" ? "Name" : "Recent"} />
              </button>
              <LayoutGroup id="library-layout">
                <div className="segmented">
                  {(["grid", "list"] as const).map((l) => (
                    <button key={l} aria-label={`${l === "grid" ? "Grid" : "List"} view`} aria-pressed={layout === l} onClick={() => setLayout(l)}>
                      {layout === l && <motion.span layoutId="seg-pill" className="seg-pill" transition={spring} />}
                      <Icon name={l} size={15} />
                    </button>
                  ))}
                </div>
              </LayoutGroup>
            </div>
          </div>

          {firstLoad ? (
            <div className="app-grid">
              {Array.from({ length: 8 }, (_, i) => (
                <div key={i} className="tile skeleton" style={{ animationDelay: `${i * 60}ms` }} />
              ))}
            </div>
          ) : (
            <AnimatePresence mode="wait" initial={false}>
              {visible.length === 0 ? (
                <motion.div key="empty" className="empty" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: quick }} transition={ease}>
                  <Icon name="search" size={22} />
                  <div>Nothing matches these filters.</div>
                </motion.div>
              ) : (
                <motion.div
                  key={layout}
                  ref={gridRef}
                  className={layout === "grid" ? "app-grid" : "list"}
                  style={lockStyle(lockCols)}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, transition: quick }}
                  transition={ease}
                >
                  <AnimatePresence mode="popLayout">
                      {visible.map((p, i) => (
                        <Item
                          key={p.id}
                          pkg={p}
                          index={i}
                          layout={layout}
                          selected={p.id === selected?.id}
                          busy={hb.job?.ids.includes(p.id) ?? false}
                          onSelect={select}
                          onMenu={menu}
                          menuOpen={menuTarget === p.id}
                          favourite={favourites.includes(p.id)}
                          ring={ringApi}
                          cols={lockCols}
                        />
                      ))}
                    </AnimatePresence>
                </motion.div>
              )}
            </AnimatePresence>
          )}
        </div>
      </main>

      <Inspector pkg={selected} hb={hb} loading={firstLoad} />
    </>
  );
}

/**
 * One package in the grid or list. The outer element owns entering, leaving
 * and reflowing; the inner button owns hover and press, so the two never
 * fight over the same transform.
 */
const Item = memo(function Item({
  pkg,
  index,
  layout,
  selected,
  busy,
  onSelect,
  onMenu,
  menuOpen,
  favourite,
  ring,
}: {
  pkg: Item;
  index: number;
  layout: "grid" | "list";
  selected: boolean;
  busy: boolean;
  onSelect: (id: string) => void;
  onMenu: (e: React.MouseEvent, id: string) => void;
  /** Its right-click menu is open. */
  menuOpen: boolean;
  favourite: boolean;
  ring: RingApi;
  /** Only here so the tile re-renders, and glides, when the column count is locked. */
  cols: number | null;
}) {
  const kind = pkg.kind === "cask" ? "App" : "CLI";
  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0, scale: 0.94, y: 10 }}
      animate={{ opacity: 1, scale: 1, y: 0, transition: { ...spring, delay: Math.min(index * 0.02, 0.24) } }}
      exit={{ opacity: 0, scale: 0.94, transition: quick }}
      transition={spring}
      className="item"
      style={{ zIndex: selected ? 2 : 0 }}
    >
      <motion.button
        className={`${layout === "grid" ? "tile" : "list-row tile-row"}${menuOpen ? " menu-target" : ""}`}
        aria-pressed={selected}
        data-pkg={pkg.id}
        onClick={() => onSelect(pkg.id)}
        onContextMenu={(e) => onMenu(e, pkg.id)}
        whileHover={layout === "grid" ? { y: -3 } : undefined}
        whileTap={{ scale: layout === "grid" ? 0.97 : 0.99 }}
        transition={spring}
      >
        {selected && <Ring api={ring} />}
        {layout === "grid" ? (
          <>
            <div className="tile-top">
              <PkgIcon pkg={pkg} />
              <UpdateBadge show={!!pkg.latest && !pkg.pinned} busy={busy} />
            </div>
            <div>
              <div className="tile-name">
                <FavMark show={favourite} />
                <span className="truncate">{pkg.name}</span>
              </div>
              <div className="tile-meta">
                <span className="truncate">{pkg.version}</span>
                <SourceChip source={pkg.source ?? "homebrew"}>{kind}</SourceChip>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="app-cell">
              <PkgIcon pkg={pkg} size={40} />
              <div style={{ minWidth: 0 }}>
                <div className="name">
                  <FavMark show={favourite} />
                  <span className="truncate">{pkg.name}</span>
                </div>
                <div className="sub">{pkg.desc ?? pkg.token}</div>
              </div>
            </div>
            <span className="muted truncate">{pkg.version}</span>
            <span>
              <SourceChip source={pkg.source ?? "homebrew"}>{kind}</SourceChip>
            </span>
            <span style={{ justifySelf: "end" }}>
              <UpdateBadge show={!!pkg.latest && !pkg.pinned} busy={busy} />
            </span>
          </>
        )}
      </motion.button>
    </motion.div>
  );
});

type RingApi = { el: RefObject<HTMLElement | null>; from: RefObject<DOMRect | null> };

/**
 * The selection ring. It sits inside the selected tile (so hover lifts,
 * reflows and the tile's own animations carry it along) and, when it
 * arrives from another tile, animates its position and size in pixels:
 * no scaling, so the border and glow never stretch.
 */
function Ring({ api }: { api: RingApi }) {
  const [scope, animate] = useAnimate<HTMLSpanElement>();
  // Where it glides from, read once when this ring is created. Kept here (not
  // taken from api each time) because React runs mount effects twice in
  // development, and the second run must replay the same glide: useAnimate
  // stops the first one when React fakes the unmount.
  const start = useRef<DOMRect | null | undefined>(undefined);
  if (start.current === undefined) start.current = api.from.current;

  useLayoutEffect(() => {
    const el = scope.current;
    api.el.current = el;
    api.from.current = null;
    const from = start.current;
    if (from) {
      // Measure where it rests, without whatever the first run left on it.
      el.style.transform = "none";
      el.style.width = "";
      el.style.height = "";
      const to = el.getBoundingClientRect();
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      animate(
        el,
        { x: [from.left - to.left, 0], y: [from.top - to.top, 0], width: [from.width, w], height: [from.height, h] },
        spring,
      ).then(() => {
        el.style.width = "";
        el.style.height = "";
      });
    } else {
      animate(el, { opacity: [0, 1] }, { duration: 0.18 });
    }
    return () => {
      if (api.el.current === el) api.el.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return <span ref={scope} className="item-ring" aria-hidden="true" />;
}

/** A small pin before the name of an app pinned to the top. */
function FavMark({ show }: { show: boolean }) {
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.span
          className="fav-mark"
          aria-label="Pinned to top"
          initial={{ opacity: 0, width: 0, scale: 0.5 }}
          animate={{ opacity: 1, width: 18, scale: 1 }}
          exit={{ opacity: 0, width: 0, scale: 0.5, transition: quick }}
          transition={spring}
        >
          <Icon name="pin" size={12} stroke={2.4} />
        </motion.span>
      )}
    </AnimatePresence>
  );
}

function UpdateBadge({ show, busy }: { show: boolean; busy: boolean }) {
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.span
          className="badge accent"
          initial={{ opacity: 0, scale: 0.6 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.6, transition: quick }}
          transition={spring}
        >
          {busy ? <Spinner size={11} /> : "Update"}
        </motion.span>
      )}
    </AnimatePresence>
  );
}

function Inspector({ pkg, hb, loading }: { pkg: Item | null; hb: Homebrew; loading: boolean }) {
  return (
    <aside className="panel inspector" aria-label="Selected package">
      {loading ? (
        <div className="inspector-body">
          <div className="skeleton" style={{ width: 72, height: 72, borderRadius: 20 }} />
          <div className="skeleton" style={{ width: "60%", height: 22, borderRadius: 8 }} />
          <div className="skeleton" style={{ width: "90%", height: 14, borderRadius: 6 }} />
        </div>
      ) : (
        // Swap straight to the new package and ease it in: waiting for the old
        // one to fade out first left the panel blank for a moment.
        pkg ? (
          <motion.div
            key={pkg.id}
            className="inspector-body"
            initial={{ opacity: 0.35, x: 8 }}
            animate={{ opacity: 1, x: 0 }}
            transition={ease}
          >
            <InspectorContent pkg={pkg} hb={hb} />
          </motion.div>
        ) : (
          <motion.p key="none" className="muted" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={ease}>
            Nothing selected.
          </motion.p>
        )
      )}
    </aside>
  );
}

function InspectorContent({ pkg, hb }: { pkg: Item; hb: Homebrew }) {
  const actions = useActions();
  const openMenu = useContextMenu();
  const busy = hb.job?.ids.includes(pkg.id) ?? false;
  const canOpen = live && pkg.kind === "cask" && !!pkg.path?.endsWith(".app");

  return (
    <>
      <div className="inspector-head">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
          <motion.div initial={{ scale: 0.92 }} animate={{ scale: 1 }} transition={spring} style={{ width: "fit-content" }}>
            <PkgIcon pkg={pkg} size={72} />
          </motion.div>
          <button
            className="icon-btn plain more-btn"
            aria-label={`More for ${pkg.name}`}
            title="More"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              openMenu({ clientX: r.right, clientY: r.bottom + 6, preventDefault() {} }, actions.menuFor(pkg));
            }}
          >
            <Icon name="more" size={18} />
          </button>
        </div>
        <div>
          <h2 className="inspector-title">{pkg.name}</h2>
          {pkg.desc && <p className="inspector-desc">{pkg.desc}</p>}
        </div>
        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
          <SourceChip source={pkg.source ?? "homebrew"}>
            {pkg.source === "github" ? "GitHub" : "Homebrew"} {pkg.kind === "cask" ? "app" : "tool"}
          </SourceChip>
          {pkg.pinned && (
            <span className="badge neutral">
              <Icon name="lock" size={11} stroke={2.4} />
              Held at {pkg.version}
            </span>
          )}
          {!pkg.onRequest && <span className="badge neutral">Dependency</span>}
        </div>
      </div>

      <Collapse show={!!pkg.latest} gap={22}>
        <div className="update-card">
          <div>
            <div className="eyebrow">Update available</div>
            <div className="version-jump">
              <span className="truncate">{pkg.version}</span>
              <span style={{ color: "var(--faint)", display: "grid", flexShrink: 0 }}>
                <Icon name="arrowRight" />
              </span>
              <span className="truncate">{pkg.latest}</span>
            </div>
          </div>
          {pkg.pinned ? (
            <button className="btn soft" onClick={() => hb.hold(pkg, false)}>
              <Icon name="unlock" />
              Let it update
            </button>
          ) : (
            <button className="btn primary" disabled={!!hb.job} onClick={() => hb.upgrade([pkg.id])}>
              {busy && <Spinner />}
              {busy ? "Updating…" : "Update"}
            </button>
          )}
        </div>
      </Collapse>

      {canOpen && (
        <button className="btn" onClick={() => brew.openApp(pkg.path!)}>
          Open {pkg.name}
        </button>
      )}

      <div>
        <h3 className="section-title">Details</h3>
        <div className="kv"><span>{pkg.source === "github" ? "Repo" : "Package"}</span><span className="truncate">{pkg.token}</span></div>
        <div className="kv"><span>Version</span><span className="truncate">{pkg.version}</span></div>
        {pkg.installedAt && <div className="kv"><span>Installed or updated</span><span>{timeAgo(pkg.installedAt)}</span></div>}
        {pkg.path && <div className="kv"><span>Location</span><span className="truncate" title={pkg.path}>{pkg.path}</span></div>}
        {pkg.kind === "cask" && <div className="kv"><span>Updates itself</span><span>{pkg.autoUpdates ? "Yes" : "No"}</span></div>}
      </div>

      <div className="spacer" />
      <div className="row">
        {pkg.homepage && (
          <button className="btn soft sm grow-btn" onClick={() => live && openUrl(pkg.homepage!)}>
            Homepage
          </button>
        )}
        {pkg.path && (
          <button className="btn soft sm grow-btn" onClick={() => live && revealItemInDir(pkg.path!)}>
            Show in Finder
          </button>
        )}
      </div>
    </>
  );
}

function NoHomebrew() {
  return (
    <main className="panel main">
      <div className="main-scroll centered">
        <motion.div initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={spring} className="brand-mark" style={{ width: 56, height: 56, borderRadius: 16 }}>
          <span className="bm-logo">
            <img src={otter} alt="" draggable={false} />
          </span>
        </motion.div>
        <h1 className="page-title">Homebrew isn't installed</h1>
        <p className="muted" style={{ maxWidth: 420, lineHeight: 1.5 }}>
          Lutrino uses Homebrew to find and update apps and command-line tools. Install it, then come back.
        </p>
        <button className="btn primary" onClick={() => live && openUrl("https://brew.sh")}>
          Get Homebrew
        </button>
      </div>
    </main>
  );
}
