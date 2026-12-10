import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Icon } from "../components/Icon";
import { Collapse, PkgIcon, PopNumber, Progress, SourceChip, Spinner, ease, quick, spring } from "../components/ui";
import { timeAgo } from "../lib/homebrew";
import { lockStyle, useColumnLock } from "../lib/useColumnLock";
import { useActions } from "../lib/actions";
import { useContextMenu } from "../components/ContextMenu";
import type { Homebrew } from "../lib/useHomebrew";
import type { GithubState } from "../lib/useGithub";

const rowExit = {
  opacity: 0,
  x: 32,
  height: 0,
  paddingBottom: 0,
  transition: { duration: 0.32, ease: [0.22, 1, 0.36, 1] as const },
};

export function Updates({ hb, gh, railCollapsed, onShowTracked }: { hb: Homebrew; gh: GithubState; railCollapsed: boolean; onShowTracked: () => void }) {
  const ghUpdates = gh.tracked.filter((t) => t.latest && !t.held);
  const miniRef = useRef<HTMLDivElement>(null);
  const actions = useActions();
  const openMenu = useContextMenu();
  const lockCols = useColumnLock(miniRef, railCollapsed, 200);
  const { packages, job, loading } = hb;
  const firstLoad = loading && packages.length === 0;
  const pending = useMemo(() => packages.filter((p) => p.latest && !p.pinned), [packages]);
  const held = useMemo(() => packages.filter((p) => p.latest && p.pinned), [packages]);
  const recent = useMemo(
    () => packages.filter((p) => p.onRequest && p.installedAt).sort((a, b) => b.installedAt! - a.installedAt!).slice(0, 3),
    [packages],
  );

  // Everything is ticked by default; new updates arrive ticked too.
  const [unpicked, setUnpicked] = useState<Set<string>>(new Set());
  useEffect(() => {
    setUnpicked((prev) => new Set([...prev].filter((id) => pending.some((p) => p.id === id))));
  }, [pending]);
  const picked = pending.filter((p) => !unpicked.has(p.id));

  const toggle = (id: string) =>
    setUnpicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // Check now covers both sources: Homebrew and tracked GitHub releases.
  const checking = job?.kind === "update" || gh.job?.kind === "check";
  const checkAll = () => {
    hb.checkForUpdates();
    if (gh.tracked.length) gh.check();
  };
  const upgrading = job?.kind === "upgrade";

  return (
    <>
      <main className="panel main">
        <div className="main-scroll">
          <header className="page-head" data-tauri-drag-region>
            <div>
              <h1 className="page-title">Updates</h1>
              <p className="page-sub">
                {firstLoad
                  ? "Reading Homebrew…"
                  : pending.length === 0
                    ? "Everything is up to date"
                    : `${pending.length} ready from Homebrew`}
                {held.length > 0 && (
                  <>
                    <span className="sep">·</span>
                    {held.length} held back
                  </>
                )}
                {hb.checkedAt && (
                  <>
                    <span className="sep">·</span>checked {timeAgo(hb.checkedAt / 1000).toLowerCase()}
                  </>
                )}
              </p>
            </div>
            <div className="row">
              <button className="btn" onClick={checkAll} disabled={!!job || !!gh.job || firstLoad}>
                {checking ? <Spinner /> : <Icon name="refresh" />}
                {checking ? "Checking…" : "Check now"}
              </button>
              <AnimatePresence initial={false}>
                {pending.length > 0 && (
                  <motion.button
                    className="btn primary motion-btn"
                    disabled={picked.length === 0 || !!job}
                    onClick={() => hb.upgrade(picked.map((p) => p.id))}
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.9, transition: quick }}
                    transition={spring}
                  >
                    {upgrading ? <Spinner /> : <Icon name="download" stroke={2.2} />}
                    {picked.length === pending.length && pending.length > 1 ? "Update all" : "Update"}
                    <span className="btn-count">
                      <PopNumber value={picked.length} />
                    </span>
                  </motion.button>
                )}
              </AnimatePresence>
            </div>
          </header>

          {/* Tracked GitHub releases with a newer version. */}
          <Collapse show={ghUpdates.length > 0}>
            <section className="gh-updates">
              <div className="gh-updates-head">
                <SourceChip source="github" />
                <span className="muted">
                  {ghUpdates.length} tracked release{ghUpdates.length === 1 ? "" : "s"} with an update
                </span>
                <button className="btn sm ghost-link" onClick={onShowTracked}>
                  Tracked releases
                  <Icon name="arrowRight" size={14} />
                </button>
              </div>
              <AnimatePresence initial={false}>
                {ghUpdates.map((t) => (
                  <motion.div
                    key={t.repo}
                    className="gh-update-row"
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0, transition: quick }}
                    transition={ease}
                  >
                    <span className="grow truncate">
                      <strong>{t.name}</strong> <span className="muted">{t.repo}</span>
                    </span>
                    <span className="muted" style={{ fontSize: 13, whiteSpace: "nowrap" }}>
                      {t.version} → <span style={{ color: "var(--accent-text)", fontWeight: 600 }}>{t.latest!.version}</span>
                    </span>
                    <button className="btn primary sm" disabled={!!gh.job} onClick={() => gh.update(t.repo)}>
                      {gh.job?.kind === "update" && gh.job.repos[0] === t.repo ? <Spinner size={13} /> : <Icon name="download" size={14} />}
                      Update
                    </button>
                  </motion.div>
                ))}
              </AnimatePresence>
            </section>
          </Collapse>

          {firstLoad ? (
            <div className="list">
              {[0, 1, 2].map((i) => (
                <div key={i} className="list-row skeleton" style={{ height: 74, animationDelay: `${i * 80}ms` }} />
              ))}
            </div>
          ) : (
            <AnimatePresence mode="wait" initial={false}>
              {pending.length === 0 ? (
                <motion.div key="clear" className="all-clear" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: quick }} transition={ease}>
                  <motion.span className="all-clear-icon" initial={{ scale: 0, rotate: -40 }} animate={{ scale: 1, rotate: 0 }} transition={{ ...spring, delay: 0.08 }}>
                    <Icon name="check" size={26} stroke={2.6} />
                  </motion.span>
                  <div style={{ fontSize: 16, fontWeight: 600 }}>You're all up to date</div>
                  <div className="muted">Check now to fetch the newest package versions from Homebrew.</div>
                </motion.div>
              ) : (
                <motion.div key="list" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: quick }} transition={ease}>
                  <div className="list-head updates-cols">
                    <span />
                    <span>Package</span>
                    <span>Version</span>
                    <span />
                  </div>
                  <AnimatePresence initial={false}>
                    {pending.map((p, i) => {
                      const busy = job?.ids.includes(p.id) ?? false;
                      return (
                        // The wrapper animates height (including the gap below the row),
                        // so rows below slide up smoothly when one leaves.
                        <motion.div
                          key={p.id}
                          className="row-slot"
                          initial={{ opacity: 0, y: 12 }}
                          animate={{ opacity: 1, y: 0, transition: { ...spring, delay: i * 0.04 } }}
                          exit={rowExit}
                        >
                          <div
                            className={`list-row updates-cols${busy ? " busy" : ""}`}
                            onContextMenu={(e) => openMenu(e, actions.menuFor(p, { reveal: true }))}
                          >
                            <input
                              type="checkbox"
                              className="checkbox"
                              checked={!unpicked.has(p.id)}
                              onChange={() => toggle(p.id)}
                              aria-label={`Include ${p.name}`}
                              disabled={!!job}
                            />
                            <div className="app-cell">
                              <PkgIcon pkg={p} size={44} />
                              <div style={{ minWidth: 0 }}>
                                <div className="row" style={{ gap: 8, minWidth: 0 }}>
                                  <span className="name">{p.name}</span>
                                  <SourceChip source="homebrew">{p.kind === "cask" ? "App" : "CLI"}</SourceChip>
                                </div>
                                <div className="sub">{p.desc ?? p.token}</div>
                              </div>
                            </div>
                            <div className="row" style={{ fontSize: 14, minWidth: 0 }}>
                              <span className="muted truncate">{p.version}</span>
                              <span style={{ color: "var(--faint)", display: "grid", flexShrink: 0 }}>
                                <Icon name="arrowRight" size={14} />
                              </span>
                              <span className="truncate" style={{ fontWeight: 600 }}>
                                {p.latest}
                              </span>
                            </div>
                            <button className="btn sm" disabled={!!job} onClick={() => hb.upgrade([p.id])}>
                              {busy ? <Spinner size={14} /> : "Update"}
                            </button>
                          </div>
                        </motion.div>
                      );
                    })}
                  </AnimatePresence>
                </motion.div>
              )}
            </AnimatePresence>
          )}

          <AnimatePresence initial={false}>
            {held.map((p) => (
              <motion.div
                key={p.id}
                className="notice"
                onContextMenu={(e) => openMenu(e, actions.menuFor(p, { reveal: true }))} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: quick }} transition={ease}>
                <span className="muted" style={{ display: "grid" }}>
                  <Icon name="lock" size={18} />
                </span>
                <div style={{ flex: 1 }}>
                  <span style={{ fontWeight: 600 }}>
                    {p.name} {p.latest}
                  </span>
                  <span className="muted"> is waiting. You're holding {p.name} at {p.version}.</span>
                </div>
                <button className="btn sm soft" onClick={() => hb.hold(p, false)}>
                  Let it update
                </button>
              </motion.div>
            ))}
          </AnimatePresence>

          {recent.length > 0 && (
            <section>
              <h2 className="section-title">Installed or updated recently</h2>
              <div ref={miniRef} className="mini-grid" style={lockStyle(lockCols)}>
                <AnimatePresence initial={false} mode="popLayout">
                  {recent.map((p, i) => (
                    <motion.div
                      key={p.id}
                      layout="position"
                      className="mini"
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0, transition: { ...ease, delay: 0.05 + i * 0.05 } }}
                      exit={{ opacity: 0, transition: quick }}
                      transition={spring}
                    >
                      <PkgIcon pkg={p} size={32} />
                      <div style={{ minWidth: 0 }}>
                        <div className="truncate" style={{ fontWeight: 600 }}>
                          {p.name} {p.version}
                        </div>
                        <div className="muted">{timeAgo(p.installedAt)}</div>
                      </div>
                    </motion.div>
                  ))}
                </AnimatePresence>
              </div>
            </section>
          )}
        </div>
      </main>

      <aside className="panel inspector" aria-label="Activity">
        <h2 className="inspector-title" style={{ fontSize: 20 }}>
          Activity
        </h2>

        <AnimatePresence mode="wait" initial={false}>
          {job ? (
            <motion.div
              key="job"
              className="update-card"
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.98, transition: quick }}
              transition={spring}
            >
              <div className="row" style={{ gap: 10 }}>
                <span style={{ color: "var(--accent-text)", display: "grid" }}>
                  <Spinner />
                </span>
                <div style={{ fontWeight: 600, flex: 1 }}>
                  {job.kind === "update"
                    ? "Fetching the latest package data"
                    : `${job.kind === "uninstall" ? "Uninstalling" : "Updating"} ${job.ids.length} package${job.ids.length === 1 ? "" : "s"}`}
                </div>
              </div>
              <Progress />
              <div className="log" aria-live="polite">
                <AnimatePresence initial={false} mode="popLayout">
                  {job.log.slice(-8).map((l) => (
                    <motion.div
                      key={l.id}
                      layout="position"
                      className="log-line"
                      initial={{ opacity: 0, x: -8 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, transition: quick }}
                      transition={ease}
                    >
                      {l.text}
                    </motion.div>
                  ))}
                </AnimatePresence>
                {job.log.length === 0 && <div className="log-line">Starting Homebrew…</div>}
              </div>
            </motion.div>
          ) : (
            <motion.div key="idle" className="queue-item" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: quick }} transition={ease}>
              <span className="dot" style={{ width: 8, height: 8, background: "var(--faint)" }} />
              <span style={{ flex: 1 }}>Nothing running</span>
            </motion.div>
          )}
        </AnimatePresence>

        <Collapse show={!!hb.status} gap={22}>
          <div>
            <h3 className="section-title">Homebrew</h3>
            <div className="kv"><span>Version</span><span>{hb.status?.version ?? "—"}</span></div>
            <div className="kv"><span>Location</span><span className="truncate">{hb.status?.path ?? "—"}</span></div>
            <div className="kv"><span>Last checked</span><span>{hb.checkedAt ? timeAgo(hb.checkedAt / 1000) : "Not this session"}</span></div>
          </div>
        </Collapse>

        <p className="muted" style={{ fontSize: 12, lineHeight: 1.5 }}>
          Some app updates ask for your password. If one fails, run the same update in Terminal once.
        </p>
      </aside>
    </>
  );
}
