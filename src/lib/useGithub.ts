import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { brew } from "./homebrew";
import { github, type Asset, type Found, type Release } from "./github";
import { useStored } from "./useStored";

/** A GitHub release Lutrino installed and keeps an eye on. */
export interface Tracked {
  repo: string;
  name: string;
  description: string | null;
  homepage: string | null;
  /** What's installed. */
  tag: string;
  version: string;
  assetName: string;
  kind: "app" | "cli" | "pkg";
  path: string | null;
  prerelease: boolean;
  verify: boolean;
  installedAt: number;
  /** A newer release, when the last check found one. */
  latest: { tag: string; version: string; htmlUrl: string; notes: string | null } | null;
  checkedAt: number | null;
  /** Held at this version: updates are found but not offered. */
  held?: boolean;
}

export interface GithubJob {
  kind: "install" | "update" | "check";
  repos: string[];
  log: { id: number; text: string }[];
  startedAt: number;
}

type Notify = (tone: "ok" | "error", text: string) => void;

/** Picks the download in a new release that matches the one installed:
 *  same name once version numbers are ignored, else the best match. */
export function matchingAsset(release: Release, previous: string): Asset | null {
  const shape = (n: string) => n.toLowerCase().replace(/\d+/g, "#");
  return release.assets.find((a) => shape(a.name) === shape(previous)) ?? release.assets[0] ?? null;
}

/** "1.4" and "v1.4.0" are the same version. */
export function sameVersion(a: string, b: string) {
  const norm = (v: string) => v.trim().replace(/^v/i, "").split(/[.+-]/).map((p) => p.replace(/^0+(?=\d)/, ""));
  const x = norm(a);
  const y = norm(b);
  while (x.length > 1 && x[x.length - 1] === "0") x.pop();
  while (y.length > 1 && y[y.length - 1] === "0") y.pop();
  return x.join(".") === y.join(".");
}

/** Positive when `a` is newer than `b`. Numbers compare as numbers; a
 *  pre-release ("2.0.0-beta") counts as older than its release. */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [main, pre] = v.trim().replace(/^v/i, "").split(/-(.*)/s);
    return { nums: main.split(/[.+_]/).map((p) => parseInt(p, 10)), pre: pre ?? "" };
  };
  const x = split(a);
  const y = split(b);
  if (x.nums.some(isNaN) || y.nums.some(isNaN)) return sameVersion(a, b) ? 0 : 1;
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return d;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre.localeCompare(y.pre, undefined, { numeric: true });
}

export function useGithub(notify: Notify) {
  const [stored, setTracked] = useStored<Tracked[]>("lutrino.tracked", []);
  // A saved "update" that isn't actually newer (from before versions were
  // compared properly) is dropped when read.
  const tracked = useMemo(
    () => stored.map((t) => (t.latest && compareVersions(t.latest.version, t.version) <= 0 ? { ...t, latest: null } : t)),
    [stored],
  );
  /** Apps found on this Mac the user chose not to track. */
  const [ignored, setIgnored] = useStored<string[]>("lutrino.tracked.ignored", []);
  const [found, setFound] = useState<Found[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [job, setJob] = useState<GithubJob | null>(null);
  const busy = useRef(false);
  const lineId = useRef(0);
  const latest = useRef(tracked);
  latest.current = tracked;

  useEffect(() => {
    const unlisten = brew.onLog(({ job: name, line }) => {
      if (name !== "github" || !line.trim()) return;
      setJob((j) => (j ? { ...j, log: [...j.log, { id: ++lineId.current, text: line.trim() }].slice(-40) } : j));
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, []);

  const patch = useCallback(
    (repo: string, change: Partial<Tracked>) => setTracked((list) => list.map((t) => (t.repo === repo ? { ...t, ...change } : t))),
    [setTracked],
  );

  const run = useCallback(
    async (kind: GithubJob["kind"], repos: string[], task: () => Promise<void>) => {
      if (busy.current) {
        notify("error", "Another download is still running.");
        return false;
      }
      busy.current = true;
      setJob({ kind, repos, log: [], startedAt: Date.now() });
      try {
        await task();
        return true;
      } catch (e) {
        notify("error", String(e));
        return false;
      } finally {
        busy.current = false;
        setJob(null);
      }
    },
    [notify],
  );

  /** Installs a release and starts tracking it. */
  const add = useCallback(
    (release: Release, asset: Asset, opts: { verify: boolean; prerelease: boolean }) =>
      run("install", [release.repo], async () => {
        const done = await github.install(release.repo, asset, opts.verify ? release.checksumUrl : null);
        const name = done.kind === "app" && done.path ? done.path.split("/").pop()!.replace(/\.app$/, "") : release.name;
        const entry: Tracked = {
          repo: release.repo,
          name,
          description: release.description,
          homepage: release.homepage,
          tag: release.tag,
          version: release.version,
          assetName: asset.name,
          kind: done.kind,
          path: done.path,
          prerelease: opts.prerelease,
          verify: opts.verify,
          installedAt: Date.now(),
          latest: null,
          checkedAt: Date.now(),
        };
        setTracked((list) => [...list.filter((t) => t.repo !== release.repo), entry]);
        notify(
          "ok",
          done.kind === "pkg"
            ? `The ${release.name} installer is open. Lutrino will watch for new versions.`
            : `Installed ${name} ${release.version}.`,
        );
      }),
    [run, setTracked, notify],
  );

  /** Looks for newer releases of everything tracked. */
  const check = useCallback(
    (repos?: string[]) =>
      run("check", repos ?? latest.current.map((t) => t.repo), async () => {
        const list = latest.current.filter((t) => !repos || repos.includes(t.repo));
        let found = 0;
        const failures: string[] = [];
        for (const t of list) {
          try {
            const r = await github.release(t.repo, t.prerelease, false);
            // An app that updated itself reports its own, newer version.
            const own = t.kind === "app" && t.path ? await github.appVersion(t.path) : null;
            const current = own && own !== t.version && own === r.version ? r.version : t.version;
            const newer = r.tag !== t.tag && compareVersions(r.version, current) > 0;
            if (newer) found++;
            patch(t.repo, {
              checkedAt: Date.now(),
              ...(current !== t.version ? { version: current, tag: r.tag } : {}),
              latest: newer ? { tag: r.tag, version: r.version, htmlUrl: r.htmlUrl, notes: r.notes } : null,
            });
          } catch (e) {
            // Out of lookups for the hour: say so once rather than failing every app.
            if (String(e).includes("limit of lookups")) {
              failures.unshift(String(e));
              break;
            }
            failures.push(`${t.name}: ${e}`);
          }
        }
        if (failures.length) notify("error", failures[0]);
        else notify("ok", found ? `${found} tracked release${found === 1 ? " has" : "s have"} an update.` : "Every tracked release is up to date.");
      }),
    [run, patch, notify],
  );

  /** Installs the newer release of one tracked app. */
  const update = useCallback(
    (repo: string) =>
      run("update", [repo], async () => {
        const t = latest.current.find((x) => x.repo === repo);
        if (!t) return;
        const r = await github.release(repo, t.prerelease, false);
        const asset = matchingAsset(r, t.assetName);
        if (!asset) throw `${r.tag} has no download for this Mac.`;
        const done = await github.install(repo, asset, t.verify ? r.checksumUrl : null, t.kind === "app" ? t.path : null);
        patch(repo, {
          tag: r.tag,
          version: r.version,
          assetName: asset.name,
          kind: done.kind,
          path: done.path ?? t.path,
          installedAt: Date.now(),
          latest: null,
          checkedAt: Date.now(),
        });
        notify("ok", `Updated ${t.name} to ${r.version}.`);
      }),
    [run, patch, notify],
  );

  /** Stops tracking; with `uninstall`, also moves what was installed to the Trash. */
  const remove = useCallback(
    async (repo: string, uninstall: boolean) => {
      const t = latest.current.find((x) => x.repo === repo);
      if (!t) return;
      try {
        if (uninstall && t.path) await github.remove(t.path);
        setTracked((list) => list.filter((x) => x.repo !== repo));
        notify("ok", uninstall ? `Moved ${t.name} to the Trash.` : `Stopped tracking ${t.name}.`);
      } catch (e) {
        notify("error", String(e));
      }
    },
    [setTracked, notify],
  );

  /** Looks for apps on this Mac that publish their releases on GitHub. */
  const scan = useCallback(async () => {
    setScanning(true);
    try {
      setFound(await github.scan());
    } catch (e) {
      notify("error", String(e));
    } finally {
      setScanning(false);
    }
  }, [notify]);

  /** Starts tracking apps that are already installed, then checks them. */
  const adopt = useCallback(
    (apps: Found[]) => {
      const entries: Tracked[] = apps.map((f) => ({
        repo: f.repo,
        name: f.name,
        description: f.description,
        homepage: null,
        // Unknown until a check: compared by version instead.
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
      }));
      const repos = entries.map((e) => e.repo);
      setTracked((list) => [...list.filter((t) => !repos.includes(t.repo)), ...entries]);
      latest.current = [...latest.current.filter((t) => !repos.includes(t.repo)), ...entries];
      check(repos);
    },
    [setTracked, check],
  );

  const ignore = useCallback((path: string) => setIgnored((l) => (l.includes(path) ? l : [...l, path])), [setIgnored]);

  const setOption = useCallback(
    (repo: string, change: Pick<Partial<Tracked>, "prerelease" | "verify" | "held">) => patch(repo, change),
    [patch],
  );

  return {
    tracked,
    job,
    add,
    check,
    update,
    remove,
    setOption,
    updateCount: tracked.filter((t) => t.latest && !t.held).length,
    found,
    scanning,
    scan,
    adopt,
    ignored,
    ignore,
  };
}

export type GithubState = ReturnType<typeof useGithub>;
