// Talks to the Rust Homebrew module. In a plain browser (vite dev without
// Tauri) it falls back to sample data so the UI can still be designed.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type Kind = "formula" | "cask";

export interface Package {
  id: string;
  token: string;
  name: string;
  kind: Kind;
  version: string;
  latest: string | null;
  desc: string | null;
  homepage: string | null;
  pinned: boolean;
  autoUpdates: boolean;
  onRequest: boolean;
  path: string | null;
  installedAt: number | null;
}

export interface BrewStatus {
  installed: boolean;
  path: string | null;
  version: string | null;
}

export interface LogLine {
  job: string;
  line: string;
}

export const live = isTauri();

export const brew = {
  status: (): Promise<BrewStatus> =>
    live ? invoke("brew_status") : Promise.resolve({ installed: true, path: "/opt/homebrew/bin/brew", version: "sample" }),

  list: (): Promise<Package[]> => (live ? invoke("brew_list") : delay(500).then(() => sample.map((p) => ({ ...p })))),

  update: (): Promise<void> => (live ? invoke("brew_update") : fakeJob("update", ["==> Updating Homebrew...", "Already up-to-date."])),

  upgrade: (ids: string[], cleanup = true): Promise<void> => {
    if (live) return invoke<void>("brew_upgrade", { ids, cleanup });
    const lines = ids.flatMap((id) => {
      const p = sample.find((s) => s.id === id)!;
      return [`==> Upgrading ${p.token}`, `  ${p.version} -> ${p.latest}`, `==> Downloading ${p.token}`, `🍺  ${p.token} was successfully upgraded!`];
    });
    return fakeJob("upgrade", lines).then(() => {
      for (const id of ids) {
        const p = sample.find((s) => s.id === id)!;
        if (p.latest) Object.assign(p, { version: p.latest, latest: null, installedAt: Date.now() / 1000 });
      }
    });
  },

  uninstall: (ids: string[], zap: boolean): Promise<void> => {
    if (live) return invoke<void>("brew_uninstall", { ids, zap });
    const lines = ids.flatMap((id) => {
      const p = sample.find((s) => s.id === id)!;
      return p.kind === "cask"
        ? [`==> Uninstalling Cask ${p.token}`, `==> Removing App '${p.path}'`, ...(zap ? ["==> Removing files:", `~/Library/Application Support/${p.name}`] : []), `==> Purging files for version ${p.version} of Cask ${p.token}`]
        : [`Uninstalling /opt/homebrew/Cellar/${p.token}/${p.version}... (42 files, 3.1MB)`];
    });
    return fakeJob("uninstall", lines).then(() => {
      for (const id of ids) sample.splice(sample.findIndex((s) => s.id === id), 1);
    });
  },

  /** Homebrew's own pin, for formulae. */
  pin: (id: string, on: boolean): Promise<void> => {
    if (live) return invoke<void>("brew_pin", { id, pin: on });
    const p = sample.find((s) => s.id === id);
    if (p) p.pinned = on;
    return delay(250).then(() => {});
  },

  openApp: (path: string): Promise<void> => (live ? invoke("open_app", { path }) : Promise.resolve()),

  onLog: (cb: (l: LogLine) => void): Promise<() => void> =>
    live ? listen<LogLine>("brew://log", (e) => cb(e.payload)) : (fakeListeners.add(cb), Promise.resolve(() => fakeListeners.delete(cb))),
};

// ---------- Visual helpers ----------

const palette = ["#7C5CFF", "#FF7A3D", "#2F8FFF", "#F0913A", "#1FB8A6", "#E0457B", "#3A76F0", "#F0B429", "#5B6CFF", "#3C873A", "#8B93A8", "#C2589C"];
const darkText = new Set(["#FF7A3D", "#F0913A", "#1FB8A6", "#F0B429", "#8B93A8"]);

export function iconFor(p: Pick<Package, "name" | "kind">) {
  let h = 0;
  for (const ch of p.name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  if (p.kind === "formula") {
    // Command-line tools get a quieter, uniform tile.
    return { letter: p.name.slice(0, 2), color: "#2C2C31", fg: palette[h % palette.length] };
  }
  const color = palette[h % palette.length];
  return { letter: p.name[0].toUpperCase(), color, fg: darkText.has(color) ? "#16130E" : "#FFFFFF" };
}

export function timeAgo(seconds: number | null): string {
  if (!seconds) return "";
  const diff = Date.now() / 1000 - seconds;
  if (diff < 60 * 60) return "Just now";
  if (diff < 60 * 60 * 24) return "Today";
  if (diff < 60 * 60 * 48) return "Yesterday";
  const days = Math.floor(diff / 86400);
  if (days < 30) return `${days} days ago`;
  return new Date(seconds * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

// ---------- Browser fallback ----------

export const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fakeListeners = new Set<(l: LogLine) => void>();

export async function fakeJob(job: string, lines: string[]) {
  for (const line of lines) {
    await delay(450);
    fakeListeners.forEach((cb) => cb({ job, line }));
  }
  await delay(300);
}

const now = Date.now() / 1000;
const cask = (token: string, name: string, version: string, latest: string | null, desc: string, extra: Partial<Package> = {}): Package => ({
  id: `cask:${token}`, token, name, kind: "cask", version, latest, desc, homepage: null, pinned: false, autoUpdates: false,
  onRequest: true, path: `/Applications/${name}.app`, installedAt: now - 86400 * 9, ...extra,
});
const formula = (token: string, version: string, latest: string | null, desc: string, extra: Partial<Package> = {}): Package => ({
  id: `formula:${token}`, token, name: token, kind: "formula", version, latest, desc, homepage: null, pinned: false, autoUpdates: false,
  onRequest: true, path: `/opt/homebrew/opt/${token}`, installedAt: now - 86400 * 20, ...extra,
});

const sample: Package[] = [
  cask("obsidian", "Obsidian", "1.9.2", "1.9.4", "Knowledge base that works on top of a local folder of plain text Markdown files", { autoUpdates: true }),
  cask("firefox", "Firefox", "140.0", null, "Web browser", { installedAt: now - 3600 * 5 }),
  cask("visual-studio-code", "Visual Studio Code", "1.102.1", "1.102.3", "Open-source code editor"),
  cask("obs", "OBS", "31.1.0", null, "Open-source software for live streaming and screen recording"),
  cask("localsend", "LocalSend", "1.17.0", null, "Open-source cross-platform alternative to AirDrop", { installedAt: now - 86400 * 1.2 }),
  cask("signal", "Signal", "7.58.0", null, "Instant messaging application focusing on security"),
  cask("vlc", "VLC", "3.0.21", null, "Multimedia player"),
  cask("ghostty", "Ghostty", "1.1.3", "1.2.0", "Terminal emulator that uses platform-native UI and GPU acceleration"),
  cask("rectangle", "Rectangle", "0.88", null, "Move and resize windows using keyboard shortcuts or snap areas"),
  formula("ripgrep", "14.1.0", "14.1.1", "Search tool like grep and The Silver Searcher"),
  formula("gh", "2.76.0", null, "GitHub command-line tool"),
  formula("node", "26.14.0", null, "Open-source, cross-platform JavaScript runtime environment", { installedAt: now - 3600 * 2 }),
  formula("python@3.13", "3.13.5", null, "Interpreted, interactive, object-oriented programming language", { pinned: true }),
  formula("openssl@3", "3.5.1", null, "Cryptography and SSL/TLS Toolkit", { onRequest: false }),
];
