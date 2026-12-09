import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Icon } from "../components/Icon";
import { Collapse, Spinner, Switch, SwapText, ease, quick, spring } from "../components/ui";
import { github, repoFromInput, type Release } from "../lib/github";
import type { GithubState } from "../lib/useGithub";

type Lookup = { state: "idle" } | { state: "looking" } | { state: "found"; release: Release } | { state: "error"; message: string };

export function fileSize(bytes: number) {
  if (!bytes) return "";
  const mb = bytes / 1_000_000;
  return mb >= 1 ? `${mb.toFixed(mb >= 10 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`;
}

export function TrackReleaseDialog({ gh, onClose, onTracked }: { gh: GithubState; onClose: () => void; onTracked: () => void }) {
  const [url, setUrl] = useState("");
  const [prerelease, setPrerelease] = useState(false);
  const [verify, setVerify] = useState(true);
  const [lookup, setLookup] = useState<Lookup>({ state: "idle" });
  const [asset, setAsset] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Look the repo up shortly after typing stops, and again when pre-releases are switched.
  const repo = repoFromInput(url);
  useEffect(() => {
    const n = ++seq.current;
    if (!repo) {
      setLookup({ state: "idle" });
      return;
    }
    setLookup({ state: "looking" });
    const t = setTimeout(() => {
      github
        .release(repo, prerelease)
        .then((release) => {
          if (n !== seq.current) return;
          setLookup({ state: "found", release });
          setAsset(release.assets[0]?.name ?? null);
        })
        .catch((e) => n === seq.current && setLookup({ state: "error", message: String(e) }));
    }, 450);
    return () => clearTimeout(t);
  }, [repo, prerelease]);

  const release = lookup.state === "found" ? lookup.release : null;
  const chosen = release?.assets.find((a) => a.name === asset) ?? null;
  const already = release ? gh.tracked.find((t) => t.repo.toLowerCase() === release.repo.toLowerCase()) : undefined;
  const busy = !!gh.job;

  const submit = () => {
    if (!release || !chosen || busy) return;
    gh.add(release, chosen, { verify: verify && !!release.checksumUrl, prerelease });
    onTracked();
    onClose();
  };

  const status =
    lookup.state === "looking"
      ? `Looking up ${repo}…`
      : lookup.state === "error"
        ? lookup.message
        : release
          ? `Found ${release.name} ${release.version}, the latest ${release.prerelease ? "pre-release" : "stable release"}`
          : "";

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
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="track-title"
        initial={{ opacity: 0, y: 24, scale: 0.95 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 10, scale: 0.97, transition: quick }}
        transition={spring}
      >
        <div className="row" style={{ alignItems: "flex-start", gap: 16 }}>
          <div style={{ flex: 1 }}>
            <h2 id="track-title" className="dialog-title">
              Track a release
            </h2>
            <p className="muted" style={{ marginTop: 6, lineHeight: 1.5 }}>
              Paste a GitHub repo. Lutrino picks the download for this Mac, installs it and watches for new versions.
            </p>
          </div>
          <button className="icon-btn" style={{ border: 0, background: "var(--active)" }} aria-label="Close" onClick={onClose}>
            <Icon name="close" size={15} stroke={2.2} />
          </button>
        </div>

        <form
          style={{ display: "flex", flexDirection: "column", gap: 10 }}
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <label htmlFor="repo-url" className="field-label">
            GitHub repo
          </label>
          <div className="search url-field">
            <Icon name="link" />
            <input
              id="repo-url"
              type="text"
              value={url}
              placeholder="github.com/owner/name"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(e) => setUrl(e.target.value)}
              autoFocus
            />
          </div>
          <Collapse show={lookup.state !== "idle"} gap={10}>
            <div className="row lookup-status" data-tone={lookup.state} aria-live="polite">
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span
                  key={lookup.state}
                  className="lookup-icon"
                  initial={{ opacity: 0, scale: 0.6 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.6, transition: quick }}
                  transition={spring}
                >
                  {lookup.state === "looking" ? (
                    <Spinner size={14} />
                  ) : (
                    <Icon name={lookup.state === "error" ? "close" : "check"} size={15} stroke={2.4} />
                  )}
                </motion.span>
              </AnimatePresence>
              <SwapText text={status} />
            </div>
          </Collapse>
          <Collapse show={!!already}>
            <div className="muted" style={{ fontSize: 13 }}>
              You're already tracking this. Installing again replaces {already?.name} {already?.version}.
            </div>
          </Collapse>
        </form>

        <Collapse show={!!release} gap={22}>
          <fieldset>
            <legend>Download to install</legend>
            {release && release.assets.length === 0 && (
              <div className="muted" style={{ padding: "6px 16px", fontSize: 13 }}>
                This release has no download for a Mac.
              </div>
            )}
            {release?.assets.slice(0, 4).map((a, i) => (
              <motion.label key={a.name} className="option" whileTap={{ scale: 0.985 }} transition={spring}>
                <input type="radio" name="asset" className="checkbox" checked={asset === a.name} onChange={() => setAsset(a.name)} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="name truncate">{a.name}</div>
                  <div className="sub">
                    {a.note}
                    {a.size ? ` · ${fileSize(a.size)}` : ""}
                  </div>
                </div>
                {i === 0 && <span className="badge accent">Best match</span>}
              </motion.label>
            ))}
            {release && release.otherCount > 0 && (
              <div style={{ padding: "4px 16px 0", fontSize: 12, color: "var(--faint)" }}>
                {release.otherCount} {release.otherCount === 1 ? "file" : "files"} for other systems hidden
              </div>
            )}
          </fieldset>
        </Collapse>

        <div>
          <div className="kv" style={{ fontSize: 14 }}>
            <div>
              <div style={{ color: "var(--text)" }}>Verify checksum</div>
              <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                {!release
                  ? "When the release publishes one"
                  : release.checksumUrl
                    ? "A checksum file is published with this release"
                    : "This release doesn't publish one"}
              </div>
            </div>
            <Switch checked={verify && (!release || !!release.checksumUrl)} onChange={setVerify} label="Verify checksum" />
          </div>
          <div className="kv" style={{ fontSize: 14 }}>
            <div>
              <div style={{ color: "var(--text)" }}>Include pre-releases</div>
              <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                Betas and release candidates
              </div>
            </div>
            <Switch checked={prerelease} onChange={setPrerelease} label="Include pre-releases" />
          </div>
        </div>

        <div className="row" style={{ justifyContent: "flex-end" }}>
          {busy && (
            <span className="muted grow" style={{ fontSize: 13 }}>
              Another download is running.
            </span>
          )}
          <button className="btn lg" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary lg" disabled={!chosen || busy} onClick={submit}>
            {already ? "Install again" : "Track and install"}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
