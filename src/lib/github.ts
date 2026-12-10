// Talks to the Rust GitHub module. In a plain browser it answers with sample
// releases so the screens can still be designed.

import { invoke } from "@tauri-apps/api/core";
import { delay, fakeJob, live } from "./homebrew";

export interface Asset {
  name: string;
  url: string;
  size: number;
  fits: boolean;
  score: number;
  note: string;
}

export interface Release {
  repo: string;
  name: string;
  description: string | null;
  homepage: string | null;
  tag: string;
  version: string;
  prerelease: boolean;
  publishedAt: string | null;
  htmlUrl: string;
  notes: string | null;
  /** Downloads for this Mac, best first. */
  assets: Asset[];
  otherCount: number;
  checksumUrl: string | null;
}

/** An installed app that publishes its releases on GitHub. */
export interface Found {
  name: string;
  path: string;
  version: string | null;
  repo: string;
  /** "homebrew": Homebrew's catalog downloads it from GitHub; "updater": the app's own update feed points there. */
  via: "homebrew" | "updater";
  description: string | null;
}

export interface Installed {
  kind: "app" | "cli" | "pkg";
  path: string | null;
}

export const github = {
  /** `details` also fetches the description and homepage: one more GitHub lookup. */
  release: (repo: string, prerelease: boolean, details = true): Promise<Release> =>
    live ? invoke<Release>("github_release", { repo, prerelease, details }) : delay(600).then(() => sampleRelease(repo, prerelease)),

  /** `replace`: the installed app this updates, so the new one goes in its place. */
  install: (repo: string, asset: Asset, checksumUrl: string | null, replace: string | null = null): Promise<Installed> => {
    if (live) return invoke<Installed>("github_install", { repo, assetName: asset.name, url: asset.url, checksumUrl, replace });
    const app = !/darwin|\.tar\./.test(asset.name);
    const name = repo.split("/")[1];
    return fakeJob("github", [
      `Downloading ${asset.name}`,
      ...(checksumUrl ? ["Checking the download against the published checksum", "Checksum matches"] : []),
      app ? "Opening the disk image" : "Unpacking",
      app ? `Copying to /Applications/${title(name)}.app` : `Copying to ~/.local/bin/${name}`,
    ]).then(() => ({ kind: app ? "app" : "cli", path: app ? `/Applications/${title(name)}.app` : `~/.local/bin/${name}` }));
  },

  scan: (): Promise<Found[]> =>
    live
      ? invoke<Found[]>("github_scan")
      : delay(500).then(() => [
          { name: "DockDoor", path: "/Applications/DockDoor.app", version: "1.42.5", repo: "ejbills/DockDoor", via: "homebrew" as const, description: "Window peeking utility app" },
          { name: "Lazygit", path: "/Applications/Lazygit.app", version: "0.40.2", repo: "jesseduffield/lazygit", via: "updater" as const, description: null },
        ]),

  existing: (paths: string[]): Promise<string[]> => (live ? invoke<string[]>("existing_paths", { paths }) : Promise.resolve(paths)),

  remove: (path: string): Promise<void> => (live ? invoke<void>("github_remove", { path }) : delay(300).then(() => {})),

  appVersion: (path: string): Promise<string | null> =>
    live ? invoke<string | null>("app_version", { path }) : Promise.resolve(null),
};

/** Turns "owner/name" links into something to show, without checking it. */
export function repoFromInput(input: string): string | null {
  const m = input.trim().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/^github\.com\//, "").match(/^([\w.-]+)\/([\w.-]+)/);
  return m ? `${m[1]}/${m[2].replace(/\.git$/, "")}` : null;
}

const title = (s: string) => s.replace(/(^|[-_])(\w)/g, (_, __, c: string) => " " + c.toUpperCase()).trim();

// ---------- Sample data ----------

const sampleVersions: Record<string, string> = {};

function sampleRelease(input: string, prerelease: boolean): Release {
  const repo = repoFromInput(input);
  if (!repo) throw "Paste a GitHub repo, like github.com/owner/name.";
  const name = repo.split("/")[1];
  if (name.toLowerCase().includes("missing")) throw `No releases found for ${repo}.`;
  const cli = /grep|fd|bat|cli|jq|lazy/.test(name);
  // Each lookup of a tracked sample bumps the version, so updates show up.
  const v = sampleVersions[repo] ?? (prerelease ? "2.0.0-beta.1" : "1.4.2");
  const version = sampleVersions[repo] ? bump(v) : v;
  sampleVersions[repo] = version;
  const assets: Asset[] = cli
    ? [{ name: `${name}-${version}-aarch64-apple-darwin.tar.gz`, url: "", size: 2_100_000, fits: true, score: 152, note: "macOS · Apple silicon · tar archive" }]
    : [
        { name: `${title(name).replace(/ /g, "")}-${version}.dmg`, url: "", size: 48_000_000, fits: true, score: 130, note: "macOS · disk image" },
        { name: `${title(name).replace(/ /g, "")}-${version}-mac.zip`, url: "", size: 46_000_000, fits: true, score: 125, note: "macOS · zip" },
      ];
  return {
    repo,
    name: title(name),
    description: "Sample release: in the browser preview nothing is fetched or installed.",
    homepage: null,
    tag: `v${version}`,
    version,
    prerelease,
    publishedAt: new Date().toISOString(),
    htmlUrl: `https://github.com/${repo}/releases/tag/v${version}`,
    notes: "Bug fixes and improvements.",
    assets,
    otherCount: 4,
    checksumUrl: cli ? "sample" : null,
  };
}

function bump(v: string) {
  const parts = v.split(".");
  const last = parseInt(parts[parts.length - 1]) || 0;
  parts[parts.length - 1] = String(last + 1);
  return parts.join(".");
}
