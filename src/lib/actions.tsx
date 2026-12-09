import { createContext, useContext } from "react";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import type { MenuItem } from "../components/ContextMenu";
import { brew, live } from "./homebrew";
import type { Homebrew, Item } from "./useHomebrew";

/** Things you can do to a package from anywhere in the app. */
export interface PackageActions {
  isFavourite: (id: string) => boolean;
  toggleFavourite: (pkg: Item) => void;
  /** Asks first when the setting says to. */
  askUninstall: (pkg: Item) => void;
  /** Go to the Library with this package selected. */
  reveal: (id: string) => void;
  /** The right-click menu for a package. */
  menuFor: (pkg: Item, opts?: { reveal?: boolean }) => MenuItem[];
}

export const ActionsContext = createContext<PackageActions | null>(null);

export function useActions() {
  const ctx = useContext(ActionsContext);
  if (!ctx) throw new Error("useActions needs an ActionsContext");
  return ctx;
}

/** The right-click menu for a package. */
export function packageMenu(pkg: Item, hb: Homebrew, actions: Omit<PackageActions, "menuFor">, opts: { reveal?: boolean } = {}): MenuItem[] {
  const busy = !!hb.job;
  const canOpen = pkg.kind === "cask" && !!pkg.path?.endsWith(".app");
  const fav = actions.isFavourite(pkg.id);
  const items: MenuItem[] = [];

  if (opts.reveal) items.push({ label: "Show in Library", icon: "grid", onSelect: () => actions.reveal(pkg.id) });
  if (canOpen) items.push({ label: `Open ${pkg.name}`, icon: "open", onSelect: () => live && brew.openApp(pkg.path!) });
  if (pkg.latest && !pkg.pinned)
    items.push({ label: `Update to ${pkg.latest}`, icon: "download", disabled: busy, onSelect: () => hb.upgrade([pkg.id]) });
  if (items.length) items.push("separator");

  items.push({
    label: fav ? "Unpin from top" : "Pin to top",
    icon: fav ? "unpin" : "pin",
    onSelect: () => actions.toggleFavourite(pkg),
  });
  items.push(
    pkg.pinned
      ? { label: "Let it update again", icon: "unlock", onSelect: () => hb.hold(pkg, false) }
      : { label: `Hold at ${pkg.version}`, icon: "lock", disabled: busy && pkg.kind === "formula", onSelect: () => hb.hold(pkg, true) },
  );

  const extra: MenuItem[] = [];
  if (pkg.path) extra.push({ label: "Show in Finder", icon: "folder", onSelect: () => live && revealItemInDir(pkg.path!) });
  if (pkg.homepage) extra.push({ label: "Open homepage", icon: "globe", onSelect: () => live && openUrl(pkg.homepage!) });
  if (extra.length) items.push("separator", ...extra);

  items.push("separator", {
    label: `Uninstall ${pkg.name}…`,
    icon: "trash",
    danger: true,
    disabled: busy,
    onSelect: () => actions.askUninstall(pkg),
  });
  return items;
}
