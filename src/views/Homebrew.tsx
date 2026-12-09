import { useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Icon } from "../components/Icon";
import { PkgIcon, Spinner, SwapText, ease, quick, spring } from "../components/ui";
import { useContextMenu } from "../components/ContextMenu";
import { useActions } from "../lib/actions";
import { live, timeAgo } from "../lib/homebrew";
import type { Homebrew as HomebrewState, Item } from "../lib/useHomebrew";

/** Everything Homebrew manages, laid out like the Tracked releases page. */
export function Homebrew({ hb }: { hb: HomebrewState }) {
  const openMenu = useContextMenu();
  const actions = useActions();
  const [showDeps, setShowDeps] = useState(false);
  const busy = !!hb.job;
  const firstLoad = hb.loading && hb.packages.length === 0;

  const all = useMemo(
    () => [...hb.packages].filter((p) => (p.source ?? "homebrew") === "homebrew").sort((a, b) => a.name.localeCompare(b.name)),
    [hb.packages],
  );
  const shown = all.filter((p) => showDeps || p.onRequest);
  const deps = all.length - all.filter((p) => p.onRequest).length;
  const updates = all.filter((p) => p.latest && !p.pinned);
  const checking = hb.job?.kind === "update";

  return (
    <main className="panel main">
      <div className="main-scroll">
        <div className="page-head" data-tauri-drag-region>
          <div style={{ minWidth: 0 }}>
            <h1 className="page-title">Homebrew</h1>
            <p className="page-sub truncate">
              {firstLoad
                ? "Reading Homebrew…"
                : `${all.filter((p) => p.onRequest).length} installed · ${updates.length ? `${updates.length} with updates` : "all up to date"}${
                    hb.checkedAt ? ` · checked ${timeAgo(hb.checkedAt / 1000).toLowerCase()}` : ""
                  }`}
              {!live && (
                <>
                  {" · "}
                  <span className="badge neutral">Sample data</span>
                </>
              )}
            </p>
          </div>
          <div className="row" style={{ gap: 10, flexShrink: 0 }}>
            {deps > 0 && (
              <button className="chip-btn" aria-pressed={showDeps} onClick={() => setShowDeps((s) => !s)}>
                Dependencies
                <span className="chip-count">{deps}</span>
              </button>
            )}
            <button className="btn" disabled={busy || firstLoad} onClick={hb.checkForUpdates}>
              {checking ? <Spinner size={14} /> : <Icon name="refresh" />}
              Check for updates
            </button>
          </div>
        </div>

        <AnimatePresence initial={false}>
          {hb.job && (
            <motion.div
              key="job"
              className="job-panel"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0, transition: quick }}
              transition={ease}
            >
              <div className="tracked-job">
                <Spinner size={14} />
                <SwapText text={hb.job.log[hb.job.log.length - 1]?.text ?? "Starting Homebrew…"} />
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {firstLoad ? (
          <div className="list">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="list-row skeleton" style={{ height: 74, animationDelay: `${i * 80}ms` }} />
            ))}
          </div>
        ) : (
          <div className="list">
            <div className="list-head tracked-cols">
              <span>Package</span>
              <span>Version</span>
              <span>Kind</span>
              <span />
            </div>
            <AnimatePresence initial={false}>
              {shown.map((p, i) => (
                <Row
                  key={p.id}
                  p={p}
                  i={i}
                  hb={hb}
                  busy={busy}
                  onMenu={(e) => openMenu(e, actions.menuFor(p, { reveal: true }))}
                />
              ))}
            </AnimatePresence>
          </div>
        )}
      </div>
    </main>
  );
}

function Row({ p, i, hb, busy, onMenu }: { p: Item; i: number; hb: HomebrewState; busy: boolean; onMenu: (e: React.MouseEvent) => void }) {
  const updating = hb.job?.kind === "upgrade" && hb.job.ids.includes(p.id);
  const status = p.latest && !p.pinned ? "update" : p.latest && p.pinned ? "held" : "ok";
  return (
    <motion.div
      layout="position"
      className="list-row tracked-cols"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0, transition: { ...spring, delay: Math.min(i, 8) * 0.04 } }}
      exit={{ opacity: 0, x: -16, transition: quick }}
      onContextMenu={onMenu}
    >
      <div className="app-cell">
        <PkgIcon pkg={p} size={44} />
        <div style={{ minWidth: 0 }}>
          <div className="name">
            <span className="truncate">{p.name}</span>
          </div>
          <div className="sub">
            {p.token}
            {!p.onRequest ? " · dependency" : ""}
          </div>
        </div>
      </div>
      <span style={{ fontWeight: 600, minWidth: 0 }} className="truncate" title={p.version}>
        {p.version}
      </span>
      <span style={{ minWidth: 0 }}>
        <span className="badge neutral" style={{ fontWeight: 500 }}>
          {p.kind === "cask" ? "App" : "CLI"}
        </span>
      </span>
      <span className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
        <AnimatePresence mode="popLayout" initial={false}>
          {status === "update" ? (
            <motion.button
              key="update"
              className="btn primary sm"
              disabled={busy}
              onClick={() => hb.upgrade([p.id])}
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9, transition: quick }}
              transition={spring}
            >
              {updating ? <Spinner size={13} /> : <Icon name="download" size={14} />}
              {p.latest}
            </motion.button>
          ) : (
            <motion.span
              key={status}
              className="muted row"
              style={{ fontSize: 13, gap: 5 }}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, transition: quick }}
            >
              {status === "held" && <Icon name="lock" size={12} stroke={2.4} />}
              {status === "held" ? `Held at ${p.version}` : "Up to date"}
            </motion.span>
          )}
        </AnimatePresence>
        <button
          className="icon-btn plain more-btn"
          aria-label={`More for ${p.name}`}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onMenu({ clientX: r.right, clientY: r.bottom + 4, preventDefault: () => {} } as unknown as React.MouseEvent);
          }}
        >
          <Icon name="more" size={16} />
        </button>
      </span>
    </motion.div>
  );
}
