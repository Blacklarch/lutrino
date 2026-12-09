import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { brew, type BrewStatus, type Package } from "./homebrew";
import { useStored } from "./useStored";

export interface Job {
  kind: "update" | "upgrade" | "uninstall";
  ids: string[];
  log: { id: number; text: string }[];
  startedAt: number;
}

export interface Notice {
  id: number;
  tone: "ok" | "error";
  text: string;
}

export interface HomebrewOptions {
  /** Let Homebrew remove old versions after an update. */
  cleanup: boolean;
  /** Run `brew update` once Lutrino has loaded. */
  checkOnLaunch: boolean;
}

/** A package as Lutrino shows it: `pinned` covers both kinds of hold. */
export type Item = Package & {
  /** Held by Lutrino rather than Homebrew (Homebrew can't pin apps). */
  lutrinoHold: boolean;
  /** Where it comes from; Homebrew when absent. */
  source?: "homebrew" | "github";
  /** For GitHub items: "owner/name". */
  repo?: string;
};

export function useHomebrew(options: HomebrewOptions) {
  const [status, setStatus] = useState<BrewStatus | null>(null);
  const [raw, setRaw] = useState<Package[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [holds, setHolds] = useStored<string[]>("lutrino.holds", []);
  const lineId = useRef(0);
  const opts = useRef(options);
  opts.current = options;

  const packages: Item[] = useMemo(
    () =>
      raw.map((p) => {
        const lutrinoHold = p.kind === "cask" && holds.includes(p.id);
        return { ...p, pinned: p.pinned || lutrinoHold, lutrinoHold };
      }),
    [raw, holds],
  );

  const notify = useCallback((tone: Notice["tone"], text: string) => {
    setNotice({ id: Date.now(), tone, text });
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const s = await brew.status();
      setStatus(s);
      if (s.installed) {
        setRaw(await brew.list());
        setError(null);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  // One job at a time, tracked by ref so a stale closure can't start a second.
  const busy = useRef(false);
  const run = useCallback(
    async (kind: Job["kind"], ids: string[], task: () => Promise<void>, done: string) => {
      if (busy.current) return;
      busy.current = true;
      setJob({ kind, ids, log: [], startedAt: Date.now() });
      try {
        await task();
        await reload();
        notify("ok", done);
        if (kind === "update") setCheckedAt(Date.now());
      } catch (e) {
        notify("error", String(e));
      } finally {
        busy.current = false;
        setJob(null);
      }
    },
    [reload, notify],
  );

  const checkForUpdates = useCallback(
    () => run("update", [], brew.update, "Homebrew is up to date with the latest package versions."),
    [run],
  );

  useEffect(() => {
    reload().then(() => {
      if (opts.current.checkOnLaunch) checkForUpdates();
    });
    const unlisten = brew.onLog(({ job: name, line }) => {
      const text = line.trim();
      // GitHub downloads use the same channel; they have their own job.
      if (!text || name === "github") return;
      setJob((j) => (j ? { ...j, log: [...j.log, { id: ++lineId.current, text }].slice(-40) } : j));
    });
    return () => {
      unlisten.then((f) => f());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload]);

  const label = useCallback(
    (ids: string[]) => {
      const names = ids.map((id) => raw.find((p) => p.id === id)?.name ?? id);
      return names.length === 1 ? names[0] : `${names.length} packages`;
    },
    [raw],
  );

  const upgrade = useCallback(
    (ids: string[]) => run("upgrade", ids, () => brew.upgrade(ids, opts.current.cleanup), `Updated ${label(ids)}.`),
    [run, label],
  );

  const uninstall = useCallback(
    (ids: string[], zap: boolean) => {
      const name = label(ids);
      return run(
        "uninstall",
        ids,
        async () => {
          await brew.uninstall(ids, zap);
          // A hold on something that's gone would linger if it came back.
          setHolds((h) => h.filter((id) => !ids.includes(id)));
        },
        `Uninstalled ${name}.`,
      );
    },
    [run, label, setHolds],
  );

  /** Keep a package at its current version, or let it update again. */
  const hold = useCallback(
    async (pkg: Item, on: boolean) => {
      if (pkg.kind === "cask") {
        setHolds((h) => (on ? [...new Set([...h, pkg.id])] : h.filter((id) => id !== pkg.id)));
        notify("ok", on ? `${pkg.name} will stay at ${pkg.version}.` : `${pkg.name} can update again.`);
        return;
      }
      try {
        await brew.pin(pkg.id, on);
        await reload();
        notify("ok", on ? `${pkg.name} is pinned at ${pkg.version}.` : `${pkg.name} can update again.`);
      } catch (e) {
        notify("error", String(e));
      }
    },
    [reload, notify, setHolds],
  );

  return {
    status,
    packages,
    loading,
    error,
    job,
    notice,
    notify,
    dismissNotice: () => setNotice(null),
    checkedAt,
    reload,
    checkForUpdates,
    upgrade,
    uninstall,
    hold,
  };
}

export type Homebrew = ReturnType<typeof useHomebrew>;
