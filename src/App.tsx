import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Sidebar, type SidebarJob, type View } from "./components/Sidebar";
import { useGithub } from "./lib/useGithub";
import { github } from "./lib/github";
import { live } from "./lib/homebrew";
import { Toast, ease, quick, type Source } from "./components/ui";
import { Library } from "./views/Library";
import { Updates } from "./views/Updates";
import { Tracked } from "./views/Tracked";
import { Settings } from "./views/Settings";
import { Homebrew as HomebrewPage } from "./views/Homebrew";
import { TrackReleaseDialog } from "./views/TrackReleaseDialog";
import { UninstallDialog } from "./views/UninstallDialog";
import { useHomebrew, type Homebrew, type Item } from "./lib/useHomebrew";
import { useStored } from "./lib/useStored";
import { useSettings } from "./lib/settings";
import { ActionsContext, packageMenu, type PackageActions } from "./lib/actions";

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const on = () => setMatches(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return matches;
}

export default function App() {
  const { settings } = useSettings();
  const [view, setView] = useState<View>("library");
  const [source, setSource] = useState<Source | null>(null);
  const [trackOpen, setTrackOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [railCollapsed, setRailCollapsed] = useStored("lutrino.sidebar.collapsed", false);
  /** Apps pinned to the top of the Library and into the sidebar. */
  const [favourites, setFavourites] = useStored<string[]>("lutrino.favourites", []);
  const [uninstalling, setUninstalling] = useState<Item | null>(null);
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
  const hb = useHomebrew({ cleanup: settings.cleanup, checkOnLaunch: settings.checkOnLaunch });
  const { notify } = hb;
  const gh = useGithub(notify);

  useEffect(() => {
    if (!live) return;
    let listening = true;
    const unlisten = listen<string>("lutrino-update-installed", ({ payload: version }) => {
      if (listening) notify("ok", `Lutrino ${version} is installed. Quit and reopen Lutrino to start using it.`);
    }).catch(() => undefined);
    return () => {
      listening = false;
      void unlisten.then((stop) => stop?.());
    };
  }, [notify]);

  useEffect(() => {
    if (!live || !/Mac/.test(navigator.platform)) return;
    void invoke("set_lutrino_auto_update", { enabled: settings.autoUpdateLutrino }).catch(() => {
      notify("error", "Couldn’t apply Lutrino’s automatic update setting.");
    });
  }, [notify, settings.autoUpdateLutrino]);

  const sideJob: SidebarJob | null = hb.job
    ? {
        title:
          hb.job.kind === "update"
            ? "Checking for updates"
            : `${hb.job.kind === "uninstall" ? "Uninstalling" : "Updating"} ${hb.job.ids.length === 1 ? "1 package" : `${hb.job.ids.length} packages`}`,
        waiting: "Starting Homebrew…",
        log: hb.job.log,
      }
    : gh.job
      ? {
          title:
            gh.job.kind === "check"
              ? "Checking GitHub releases"
              : `${gh.job.kind === "install" ? "Installing" : "Updating"} ${gh.tracked.find((t) => t.repo === gh.job!.repos[0])?.name ?? gh.job.repos[0].split("/")[1]}`,
          waiting: "Asking GitHub…",
          log: gh.job.log,
        }
      : null;

  // Toasts dismiss themselves after a few seconds.
  useEffect(() => {
    if (!hb.notice) return;
    const t = setTimeout(hb.dismissNotice, hb.notice.tone === "error" ? 9000 : 4000);
    return () => clearTimeout(t);
  }, [hb.notice, hb.dismissNotice]);

  // ⌘, opens Settings, as in any Mac app.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === ",") {
        e.preventDefault();
        setView("settings");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const reveal = useCallback((id: string) => {
    setSource(null);
    setView("library");
    setFocus({ id, n: Date.now() });
  }, []);

  // Refresh: re-read Homebrew and look for newly installed apps released on
  // GitHub, then say what was found.
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useCallback(async () => {
    setRefreshing(true);
    const before = new Set((gh.found ?? []).map((f) => f.path));
    try {
      await Promise.all([hb.reload(), gh.scan()]);
    } finally {
      setRefreshing(false);
    }
    setNewFinds(before);
  }, [hb, gh]);
  const [newFinds, setNewFinds] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (!newFinds || !gh.found) return;
    const tracked = new Set(gh.tracked.map((t) => t.path));
    const fresh = gh.found.filter((f) => !newFinds.has(f.path) && !tracked.has(f.path) && !gh.ignored.includes(f.path));
    setNewFinds(null);
    hb.notify(
      "ok",
      fresh.length
        ? `Found ${fresh.length} new app${fresh.length === 1 ? "" : "s"} you can update from GitHub. See Tracked releases.`
        : "Library refreshed.",
    );
  }, [newFinds, gh.found, gh.tracked, gh.ignored, hb]);

  // On launch, when the setting is on: check tracked GitHub releases (Homebrew
  // checks itself) and look for apps to track.
  const launched = useRef(false);
  useEffect(() => {
    if (launched.current) return;
    launched.current = true;
    gh.scan();
    // Skip the launch check if one ran in the last half hour (restarts add up
    // against GitHub's hourly limit).
    const stale = gh.tracked.some((t) => !t.checkedAt || Date.now() - t.checkedAt > 30 * 60_000);
    if (settings.checkOnLaunch && stale) setTimeout(() => gh.check(), 1500);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Tracked GitHub releases that are still on disk join the Library, so the
  // Library is everything Lutrino manages. Found-but-untracked apps don't.
  const [onDisk, setOnDisk] = useState<Set<string> | null>(null);
  const trackedPathsKey = gh.tracked.map((t) => t.path ?? "").join("\n");
  useEffect(() => {
    const paths = gh.tracked.flatMap((t) => (t.path ? [t.path] : []));
    let alive = true;
    github.existing(paths).then((p) => alive && setOnDisk(new Set(p)));
    return () => {
      alive = false;
    };
    // Re-check after a refresh too.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackedPathsKey, hb.packages]);

  const githubItems: Item[] = useMemo(
    () =>
      gh.tracked
        .filter((t) => t.path && t.kind !== "pkg" && onDisk?.has(t.path))
        .map((t) => ({
          id: `github:${t.repo}`,
          token: t.repo,
          name: t.name,
          kind: t.kind === "cli" ? ("formula" as const) : ("cask" as const),
          version: t.version,
          latest: t.latest?.version ?? null,
          desc: t.description,
          homepage: t.homepage ?? `https://github.com/${t.repo}`,
          pinned: !!t.held,
          autoUpdates: false,
          onRequest: true,
          path: t.path,
          installedAt: t.installedAt / 1000,
          lutrinoHold: !!t.held,
          source: "github" as const,
          repo: t.repo,
        })),
    [gh.tracked, onDisk],
  );

  /** Homebrew and GitHub together, shaped like the Homebrew state so the
   *  Library and the right-click menu work the same for both. */
  const lib: Homebrew = useMemo(() => {
    const isGh = (id: string) => id.startsWith("github:");
    const repoOf = (id: string) => id.slice("github:".length);
    const ghJob = gh.job && gh.job.kind !== "check"
      ? { kind: "upgrade" as const, ids: gh.job.repos.map((r) => `github:${r}`), log: gh.job.log, startedAt: gh.job.startedAt }
      : null;
    return {
      ...hb,
      packages: [...hb.packages, ...githubItems],
      job: hb.job ?? ghJob,
      upgrade: async (ids: string[]) => {
        const brewIds = ids.filter((id) => !isGh(id));
        if (brewIds.length) await hb.upgrade(brewIds);
        for (const id of ids.filter(isGh)) await gh.update(repoOf(id));
      },
      hold: async (pkg: Item, on: boolean) => {
        if (!isGh(pkg.id)) return hb.hold(pkg, on);
        gh.setOption(repoOf(pkg.id), { held: on });
        hb.notify("ok", on ? `${pkg.name} will stay at ${pkg.version}.` : `${pkg.name} can update again.`);
      },
      uninstall: async (ids: string[], zap: boolean) => {
        const brewIds = ids.filter((id) => !isGh(id));
        if (brewIds.length) await hb.uninstall(brewIds, zap);
        for (const id of ids.filter(isGh)) await gh.remove(repoOf(id), true);
      },
    };
  }, [hb, gh, githubItems]);

  const actions: PackageActions = useMemo(() => {
    const base = {
      isFavourite: (id: string) => favourites.includes(id),
      toggleFavourite: (pkg: Item) =>
        setFavourites((f) => (f.includes(pkg.id) ? f.filter((x) => x !== pkg.id) : [...f, pkg.id])),
      askUninstall: (pkg: Item) => {
        if (settings.confirmUninstall) setUninstalling(pkg);
        else lib.uninstall([pkg.id], pkg.kind === "cask" && pkg.source !== "github" && settings.zapByDefault);
      },
      reveal,
    };
    return { ...base, menuFor: (pkg: Item, opts?: { reveal?: boolean }) => packageMenu(pkg, lib, base, opts) };
  }, [favourites, setFavourites, settings.confirmUninstall, settings.zapByDefault, lib, reveal]);

  // Apps that are gone drop out of the favourites once the list has loaded.
  useEffect(() => {
    if (hb.loading || hb.packages.length === 0 || onDisk === null) return;
    const ids = new Set(lib.packages.map((p) => p.id));
    if (favourites.some((id) => !ids.has(id))) setFavourites((f) => f.filter((id) => ids.has(id)));
  }, [hb.loading, hb.packages, lib.packages, onDisk, favourites, setFavourites]);

  const brewPaths = useMemo(() => new Set(hb.packages.flatMap((p) => (p.kind === "cask" && p.path ? [p.path] : []))), [hb.packages]);
  const favouriteItems = favourites.map((id) => lib.packages.find((p) => p.id === id)).filter((p): p is Item => !!p);
  const updateCount = hb.packages.filter((p) => p.latest && !p.pinned).length + gh.updateCount;
  const screen = view === "library" ? `library-${source ?? "all"}` : view;
  // Resolve "System" here so MotionConfig only changes when the answer does:
  // changing it mid-session made the next sliding highlight skip.
  const osReduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const reduce = settings.motion === "reduced" || (settings.motion === "system" && osReduced);
  const motionMode = reduce ? "always" : "never";

  return (
    <MotionConfig reducedMotion={motionMode}>
      <ActionsContext.Provider value={actions}>
        <div className="shell">
          {/* The gap along the top edge drags the window, like a title bar. */}
          <div className="window-drag" data-tauri-drag-region />
          <Sidebar
            view={view}
            onNavigate={setView}
            source={source}
            onSource={setSource}
            query={query}
            onQuery={setQuery}
            homebrewCount={hb.packages.filter((p) => p.onRequest).length}
            updateCount={updateCount}
            githubCount={gh.tracked.length}
            job={sideJob}
            collapsed={railCollapsed}
            setCollapsed={setRailCollapsed}
            apps={favouriteItems}
          />

          {/* popLayout: the old screen fades out in place while the new one comes
              in, so the panels never drop to an empty window in between. */}
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div
              key={screen}
              className="screen"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, transition: quick }}
              transition={ease}
            >
              {view === "library" && (
                <Library
                  hb={lib}
                  source={source}
                  query={query}
                  onQuery={setQuery}
                  onTrackRelease={() => setTrackOpen(true)}
                  onRefresh={refresh}
                  refreshing={refreshing}
                  onGoUpdates={() => setView("updates")}
                  railCollapsed={railCollapsed}
                  favourites={favourites}
                  focus={focus}
                />
              )}
              {view === "homebrew" && <HomebrewPage hb={lib} />}
              {view === "updates" && <Updates hb={hb} gh={gh} railCollapsed={railCollapsed} onShowTracked={() => setView("tracked")} />}
              {view === "tracked" && <Tracked gh={gh} brewPaths={brewPaths} onTrackRelease={() => setTrackOpen(true)} />}
              {view === "settings" && <Settings hb={hb} />}
            </motion.div>
          </AnimatePresence>

          <AnimatePresence>{trackOpen && <TrackReleaseDialog gh={gh} onClose={() => setTrackOpen(false)} onTracked={() => setView("tracked")} />}</AnimatePresence>
          <AnimatePresence>
            {uninstalling && (
              <UninstallDialog
                key={uninstalling.id}
                pkg={uninstalling}
                zapByDefault={settings.zapByDefault}
                onClose={() => setUninstalling(null)}
                onConfirm={(zap) => {
                  lib.uninstall([uninstalling.id], zap);
                  setUninstalling(null);
                }}
              />
            )}
          </AnimatePresence>

          <div className="toast-area">
            <AnimatePresence>
              {hb.notice && <Toast key={hb.notice.id} tone={hb.notice.tone} text={hb.notice.text} onClose={hb.dismissNotice} />}
            </AnimatePresence>
          </div>
        </div>
      </ActionsContext.Provider>
    </MotionConfig>
  );
}
