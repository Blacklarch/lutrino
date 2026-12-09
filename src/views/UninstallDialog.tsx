import { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { PkgIcon, Switch, ease, quick, spring } from "../components/ui";
import type { Item } from "../lib/useHomebrew";

export function UninstallDialog({
  pkg,
  zapByDefault,
  onConfirm,
  onClose,
}: {
  pkg: Item;
  zapByDefault: boolean;
  onConfirm: (zap: boolean) => void;
  onClose: () => void;
}) {
  const [zap, setZap] = useState(zapByDefault);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const isApp = pkg.kind === "cask";
  const fromGithub = pkg.source === "github";

  useEffect(() => {
    // Cancel has focus, so a stray Enter never uninstalls anything.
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
        aria-labelledby="uninstall-title"
        aria-describedby="uninstall-desc"
        initial={{ opacity: 0, y: 24, scale: 0.95 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 10, scale: 0.97, transition: quick }}
        transition={spring}
      >
        <PkgIcon pkg={pkg} size={56} />
        <div>
          <h2 id="uninstall-title" className="dialog-title">
            Uninstall {pkg.name}?
          </h2>
          <p id="uninstall-desc" className="muted" style={{ marginTop: 6, lineHeight: 1.5 }}>
            {fromGithub
              ? `Lutrino will move ${isApp ? pkg.name : `the ${pkg.name} command-line tool`} to the Trash and stop tracking ${pkg.repo}. You can put it back from the Trash.`
              : isApp
                ? `Homebrew will remove ${pkg.name} from your Applications folder. You can install it again later.`
                : `Homebrew will remove the ${pkg.token} command-line tool. You can install it again later.`}
          </p>
        </div>

        {isApp && !fromGithub && (
          <label className="switch-row">
            <div>
              <div style={{ fontWeight: 600 }}>Also remove its settings and data</div>
              <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>
                Preferences, caches and other files it keeps in your Library folder. This can't be undone.
              </div>
            </div>
            <Switch checked={zap} onChange={setZap} label="Also remove its settings and data" />
          </label>
        )}

        <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
          <button ref={cancelRef} className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn danger" onClick={() => onConfirm(isApp && zap)}>
            Uninstall
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
