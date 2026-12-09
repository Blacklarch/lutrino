import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { Icon } from "../components/Icon";
import { Collapse, PkgIcon, Spinner, SwapText, ease, quick, spring } from "../components/ui";
import type { Found } from "../lib/github";
import { useContextMenu, type MenuItem } from "../components/ContextMenu";
import { brew, live, timeAgo, type Package } from "../lib/homebrew";
import type { GithubState, Tracked as Entry } from "../lib/useGithub";

/** Lets the shared icon component show a tracked app's real icon. */
function asPackage(t: Entry): Package {
  return {
    id: `github:${t.repo}`,
    token: t.repo,
    name: t.name,
    kind: t.kind === "cli" ? "formula" : "cask",
    version: t.version,
    latest: t.latest?.version ?? null,
    desc: t.description,
    // Without a homepage, the repo's owner avatar stands in for a tool's icon.
    homepage: t.homepage ?? `https://github.com/${t.repo}`,
    pinned: false,
    autoUpdates: false,
    onRequest: true,
    path: t.path,
    installedAt: t.installedAt / 1000,
  };
}

function foundAsTracked(f: Found): Entry {
  return {
    repo: f.repo,
    name: f.name,
    description: f.description,
    homepage: null,
    tag: "",
    version: f.version ?? "",
    assetName: "",
    kind: "app",
    path: f.path,
    prerelease: false,
    verify: true,
    installedAt: Date.now(),
    latest: null,
    checkedAt: null,
  };
}

const kindLabel = { app: "App", cli: "CLI", pkg: "Installer" } as const;

export function Tracked({
  gh,
  onTrackRelease,
  brewPaths,
}: {
  gh: GithubState;
  onTrackRelease: () => void;
  /** Apps Homebrew manages: Homebrew updates those, so they aren't offered here. */
  brewPaths: Set<string>;
}) {
  const openMenu = useContextMenu();
  // Look for GitHub-released apps the first time this page opens.
  useEffect(() => {
    if (gh.found === null && !gh.scanning) gh.scan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const trackedPaths = new Set(gh.tracked.map((t) => t.path));
  const trackedRepos = new Set(gh.tracked.map((t) => t.repo.toLowerCase()));
  const offers = (gh.found ?? []).filter(
    (f) => !brewPaths.has(f.path) && !trackedPaths.has(f.path) && !trackedRepos.has(f.repo.toLowerCase()) && !gh.ignored.includes(f.path),
  );
  const [removing, setRemoving] = useState<Entry | null>(null);
  const busy = !!gh.job;
  const updates = gh.tracked.filter((t) => t.latest);
  const lastCheck = Math.max(0, ...gh.tracked.map((t) => t.checkedAt ?? 0));

  const menuFor = (t: Entry): MenuItem[] => {
    const items: MenuItem[] = [];
    if (t.kind === "app" && t.path) items.push({ label: `Open ${t.name}`, icon: "open", onSelect: () => brew.openApp(t.path!) });
    if (t.latest) items.push({ label: `Update to ${t.latest.version}`, icon: "download", disabled: busy, onSelect: () => gh.update(t.repo) });
    items.push({ label: "Check for updates", icon: "refresh", disabled: busy, onSelect: () => gh.check([t.repo]) });
    items.push("separator");
    items.push({
      label: t.prerelease ? "Stable releases only" : "Include pre-releases",
      icon: "pin",
      onSelect: () => gh.setOption(t.repo, { prerelease: !t.prerelease }),
    });
    items.push("separator");
    if (t.path && t.kind !== "pkg") items.push({ label: "Show in Finder", icon: "folder", onSelect: () => live && revealItemInDir(t.path!) });
    items.push({ label: "Open on GitHub", icon: "globe", onSelect: () => live && openUrl(`https://github.com/${t.repo}/releases`) });
    items.push("separator");
    items.push({ label: "Stop tracking", icon: "close", onSelect: () => gh.remove(t.repo, false) });
    if (t.path && t.kind !== "pkg") items.push({ label: `Uninstall ${t.name}…`, icon: "trash", danger: true, disabled: busy, onSelect: () => setRemoving(t) });
    return items;
  };

  return (
    <main className="panel main">
      <div className="main-scroll">
        <div className="page-head" data-tauri-drag-region>
          <div style={{ minWidth: 0 }}>
            <h1 className="page-title">Tracked releases</h1>
            <p className="page-sub truncate">
              {gh.tracked.length === 0
                ? "Apps and tools installed straight from their GitHub releases"
                : `${gh.tracked.length} tracked · ${updates.length ? `${updates.length} with updates` : "all up to date"}${lastCheck ? ` · checked ${timeAgo(lastCheck / 1000).toLowerCase()}` : ""}`}
              {!live && (
                <>
                  {" · "}
                  <span className="badge neutral">Sample data</span>
                </>
              )}
            </p>
          </div>
          <div className="row" style={{ gap: 10, flexShrink: 0 }}>
            {gh.tracked.length > 0 && (
              <button className="btn" disabled={busy} onClick={() => gh.check()}>
                {gh.job?.kind === "check" ? <Spinner size={14} /> : <Icon name="refresh" />}
                Check for updates
              </button>
            )}
            <button className="btn primary" onClick={onTrackRelease}>
              <Icon name="plus" stroke={2.2} />
              Track a release
            </button>
          </div>
        </div>

        <AnimatePresence initial={false}>
          {gh.job && (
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
                <SwapText text={gh.job.log[gh.job.log.length - 1]?.text ?? "Asking GitHub…"} />
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <Collapse show={offers.length > 0}>
          <section className="found-card">
            <div className="found-head">
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>Found on this Mac</div>
                <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>
                  {offers.length === 1 ? "This app publishes" : `These ${offers.length} apps publish`} releases on GitHub. Track{" "}
                  {offers.length === 1 ? "it" : "them"} to update from there.
                </div>
              </div>
              {offers.length > 1 && (
                <button className="btn primary sm" disabled={busy} onClick={() => gh.adopt(offers)}>
                  Track all
                </button>
              )}
            </div>
            <AnimatePresence initial={false}>
              {offers.map((f) => (
                <motion.div
                  key={f.path}
                  className="found-row"
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0, transition: quick }}
                  transition={ease}
                >
                  <PkgIcon pkg={asPackage({ ...foundAsTracked(f) })} size={32} />
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="truncate" style={{ fontWeight: 600, fontSize: 14 }}>
                      {f.name} <span className="muted" style={{ fontWeight: 400 }}>{f.version}</span>
                    </div>
                    <div className="muted truncate" style={{ fontSize: 12 }}>
                      {f.repo} · {f.via === "homebrew" ? "matched through Homebrew's catalog" : "its updater uses GitHub"}
                    </div>
                  </div>
                  <button className="btn sm ghost-link" onClick={() => gh.ignore(f.path)}>
                    Not now
                  </button>
                  <button className="btn sm" disabled={busy} onClick={() => gh.adopt([f])}>
                    Track
                  </button>
                </motion.div>
              ))}
            </AnimatePresence>
          </section>
        </Collapse>

        {gh.tracked.length === 0 && offers.length > 0 ? null : gh.tracked.length === 0 ? (
          <motion.div className="empty" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={ease}>
            <div className="empty-mark">
              <Icon name="link" size={26} />
            </div>
            <div style={{ color: "var(--text)", fontWeight: 600, fontSize: 16 }}>Nothing tracked yet</div>
            <div style={{ maxWidth: 380, textAlign: "center", lineHeight: 1.5 }}>
              Paste a GitHub repo and Lutrino installs its latest release, then lets you know when there's a new one.
            </div>
            <button className="btn primary" style={{ marginTop: 6 }} onClick={onTrackRelease}>
              <Icon name="plus" stroke={2.2} />
              Track a release
            </button>
          </motion.div>
        ) : (
          <div className="list">
            <div className="list-head tracked-cols">
              <span>App</span>
              <span>Version</span>
              <span>Download</span>
              <span />
            </div>
            <AnimatePresence initial={false}>
              {gh.tracked.map((t, i) => (
                <Row key={t.repo} t={t} i={i} gh={gh} busy={busy} onMenu={(e) => openMenu(e, menuFor(t))} />
              ))}
            </AnimatePresence>
          </div>
        )}
      </div>

      <AnimatePresence>
        {removing && (
          <RemoveDialog
            key={removing.repo}
            t={removing}
            onClose={() => setRemoving(null)}
            onConfirm={() => {
              gh.remove(removing.repo, true);
              setRemoving(null);
            }}
          />
        )}
      </AnimatePresence>
    </main>
  );
}

function Row({ t, i, gh, busy, onMenu }: { t: Entry; i: number; gh: GithubState; busy: boolean; onMenu: (e: React.MouseEvent) => void }) {
  const updating = gh.job?.kind === "update" && gh.job.repos[0] === t.repo;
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
        <PkgIcon pkg={asPackage(t)} size={44} />
        <div style={{ minWidth: 0 }}>
          <div className="name">
            <span className="truncate">{t.name}</span>
          </div>
          <div className="sub">
            {t.repo}
            {t.prerelease ? " · pre-releases" : ""}
          </div>
        </div>
      </div>
      <span style={{ fontWeight: 600, minWidth: 0 }} className="truncate" title={t.tag}>
        {t.version}
      </span>
      <span style={{ minWidth: 0 }}>
        <span className="badge neutral truncate" style={{ fontWeight: 500, maxWidth: "100%" }} title={t.assetName}>
          {kindLabel[t.kind]}
        </span>
      </span>
      <span className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
        <AnimatePresence mode="popLayout" initial={false}>
          {t.latest ? (
            <motion.button
              key="update"
              className="btn primary sm"
              disabled={busy}
              onClick={() => gh.update(t.repo)}
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9, transition: quick }}
              transition={spring}
            >
              {updating ? <Spinner size={13} /> : <Icon name="download" size={14} />}
              {t.latest.version}
            </motion.button>
          ) : (
            <motion.span
              key="ok"
              className="muted"
              style={{ fontSize: 13 }}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, transition: quick }}
            >
              Up to date
            </motion.span>
          )}
        </AnimatePresence>
        <button className="icon-btn plain more-btn" aria-label={`More for ${t.name}`} onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          onMenu({ clientX: r.right, clientY: r.bottom + 4, preventDefault: () => {} } as unknown as React.MouseEvent);
        }}>
          <Icon name="more" size={16} />
        </button>
      </span>
    </motion.div>
  );
}

function RemoveDialog({ t, onClose, onConfirm }: { t: Entry; onClose: () => void; onConfirm: () => void }) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <motion.div
      className="scrim"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.16 } }}
      transition={ease}
    >
      <motion.div
        className="dialog confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="remove-title"
        initial={{ opacity: 0, y: 24, scale: 0.95 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 10, scale: 0.97, transition: quick }}
        transition={spring}
      >
        <PkgIcon pkg={asPackage(t)} size={56} />
        <div>
          <h2 id="remove-title" className="dialog-title">
            Uninstall {t.name}?
          </h2>
          <p className="muted" style={{ marginTop: 6, lineHeight: 1.5 }}>
            Lutrino moves {t.kind === "app" ? "the app" : "the program"} to the Trash and stops tracking {t.repo}. You can put it back
            from the Trash.
          </p>
        </div>
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button ref={cancelRef} className="btn lg" onClick={onClose}>
            Cancel
          </button>
          <button className="btn danger lg" onClick={onConfirm}>
            Uninstall
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
