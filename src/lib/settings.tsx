import { createContext, useContext, useEffect, type ReactNode } from "react";
import { useStored } from "./useStored";

export interface Settings {
  /** "system" follows macOS's Reduce Motion setting. */
  motion: "system" | "reduced" | "full";
  defaultLayout: "grid" | "list";
  defaultSort: "name" | "recent";
  showDependencies: boolean;
  autoUpdateLutrino: boolean;
  checkOnLaunch: boolean;
  /** Let Homebrew remove old versions after an update. */
  cleanup: boolean;
  confirmUninstall: boolean;
  /** Also remove an app's settings and data when uninstalling it. */
  zapByDefault: boolean;
  /** Fetch icons for tools and dependencies from their project's website. */
  webIcons: boolean;
}

export const defaultSettings: Settings = {
  motion: "system",
  defaultLayout: "grid",
  defaultSort: "name",
  showDependencies: false,
  autoUpdateLutrino: true,
  checkOnLaunch: false,
  cleanup: true,
  confirmUninstall: true,
  zapByDefault: false,
  webIcons: true,
};

type Ctx = { settings: Settings; set: <K extends keyof Settings>(key: K, value: Settings[K]) => void; reset: () => void };
const SettingsContext = createContext<Ctx | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [stored, setStored] = useStored<Partial<Settings>>("lutrino.settings", {});
  // Settings added in later versions fall back to their defaults.
  const settings = { ...defaultSettings, ...stored };

  // CSS transitions follow the motion setting too, not only motion's springs.
  useEffect(() => {
    const os = matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      const reduce = settings.motion === "reduced" || (settings.motion === "system" && os.matches);
      document.documentElement.dataset.motion = reduce ? "reduced" : "full";
    };
    apply();
    os.addEventListener("change", apply);
    return () => os.removeEventListener("change", apply);
  }, [settings.motion]);

  const value: Ctx = {
    settings,
    set: (key, v) => setStored((s) => ({ ...s, [key]: v })),
    reset: () => setStored({}),
  };
  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings() {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error("useSettings needs a SettingsProvider");
  return ctx;
}
