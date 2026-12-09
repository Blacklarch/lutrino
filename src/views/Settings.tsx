import { LayoutGroup, motion } from "motion/react";
import { useEffect, useState, type ReactNode } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { version as buildVersion } from "../../src-tauri/tauri.conf.json";
import { Switch, spring } from "../components/ui";
import { live } from "../lib/homebrew";
import { useSettings, type Settings as S } from "../lib/settings";
import type { Homebrew } from "../lib/useHomebrew";

const isMac = /Mac/.test(navigator.platform);

export function Settings({ hb }: { hb: Homebrew }) {
  const { settings, set, reset } = useSettings();
  const [version, setVersion] = useState(buildVersion);

  useEffect(() => {
    if (!live) return;
    let active = true;
    void getVersion().then((installedVersion) => {
      if (active) setVersion(installedVersion);
    }, () => {});
    return () => { active = false; };
  }, []);

  return (
    <main className="panel main">
      <div className="main-scroll">
        <div className="settings">
          <header className="page-head" data-tauri-drag-region>
            <div>
              <h1 className="page-title">Settings</h1>
              <p className="page-sub">Changes apply straight away.</p>
            </div>
          </header>

          <Section title="Appearance">
            <Row title="Motion" desc="Follow your Mac's Reduce Motion setting, or choose for Lutrino.">
              <Choice
                id="motion"
                value={settings.motion}
                // Let the pill finish sliding before motion is turned down.
                onChange={(v) => setTimeout(() => set("motion", v), 320)}
                options={[
                  { value: "system", label: "System" },
                  { value: "reduced", label: "Reduced" },
                  { value: "full", label: "Full" },
                ]}
              />
            </Row>
            <Toggle
              k="webIcons"
              title="Icons for tools and dependencies"
              desc="Fetched once from each project's website or GitHub and kept on this Mac. Apps always use their own icon."
            />
          </Section>

          <Section title="Library">
            <Row title="Default view" desc="How the Library opens.">
              <Choice
                id="layout"
                value={settings.defaultLayout}
                onChange={(v) => set("defaultLayout", v)}
                options={[
                  { value: "grid", label: "Grid" },
                  { value: "list", label: "List" },
                ]}
              />
            </Row>
            <Row title="Sort by" desc="The order the Library starts in.">
              <Choice
                id="sort"
                value={settings.defaultSort}
                onChange={(v) => set("defaultSort", v)}
                options={[
                  { value: "name", label: "Name" },
                  { value: "recent", label: "Recent" },
                ]}
              />
            </Row>
            <Toggle k="showDependencies" title="Show dependencies" desc="Packages Homebrew installed for other packages, not ones you asked for." />
          </Section>

          <Section title="Updates">
            {isMac && <Toggle k="autoUpdateLutrino" title="Automatically update Lutrino" desc="Checks for and installs signed updates to the GitHub build of Lutrino." />}
            <Toggle k="checkOnLaunch" title="Check for updates when Lutrino opens" desc="Checks Homebrew and your tracked GitHub releases in the background each time you open Lutrino." />
            <Toggle k="cleanup" title="Remove old versions after updating" desc="Frees disk space. Turn off to keep the previous version around." />
          </Section>

          <Section title="Uninstalling">
            <Toggle k="confirmUninstall" title="Ask before uninstalling" desc="Show a confirmation before anything is removed." />
            <Toggle k="zapByDefault" title="Remove app settings and data too" desc="Start with this on in the uninstall dialog. Apps only." />
          </Section>

          <Section title="About">
            <Row title="Homebrew" desc={hb.status?.path ?? "Not found"}>
              <span className="muted">{hb.status?.version ?? "—"}</span>
            </Row>
            <Row title="Lutrino" desc={live ? "Using your Homebrew install." : "Showing sample data in a browser."}>
              <span className="muted">{version}</span>
            </Row>
            <Row title="Keyboard shortcuts" desc={`Search ${isMac ? "⌘" : "Ctrl+"}K · Sidebar ${isMac ? "⌘" : "Ctrl+"}B · Settings ${isMac ? "⌘" : "Ctrl+"},`}>
              <span />
            </Row>
          </Section>

          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button className="btn soft sm" onClick={reset}>
              Reset to defaults
            </button>
          </div>
        </div>
      </div>
    </main>
  );

}

type BoolKey = { [K in keyof S]: S[K] extends boolean ? K : never }[keyof S];

/** Its own component (not one made inside Settings), so the switch keeps its
 *  identity between renders and its knob slides instead of jumping. */
function Toggle({ k, title, desc }: { k: BoolKey; title: string; desc: string }) {
  const { settings, set } = useSettings();
  return (
    <Row title={title} desc={desc}>
      <Switch checked={settings[k]} onChange={(v) => set(k, v)} label={title} />
    </Row>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="section-title">{title}</h2>
      <div className="settings-card">{children}</div>
    </section>
  );
}

function Row({ title, desc, children }: { title: string; desc?: string; children: ReactNode }) {
  return (
    <div className="settings-row">
      <div style={{ minWidth: 0 }}>
        <div className="settings-row-title">{title}</div>
        {desc && <div className="settings-row-desc">{desc}</div>}
      </div>
      {children}
    </div>
  );
}

/** A segmented control with a sliding pill. */
function Choice<T extends string>({
  id,
  value,
  onChange,
  options,
}: {
  id: string;
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
}) {
  // Shown straight away, even if the parent applies the change a moment later.
  const [shown, setShown] = useState(value);
  useEffect(() => setShown(value), [value]);
  return (
    <LayoutGroup id={`choice-${id}`}>
      <div className="segmented text" role="radiogroup">
        {options.map((o) => (
          <button
            key={o.value}
            role="radio"
            aria-checked={shown === o.value}
            aria-pressed={shown === o.value}
            onClick={() => {
              setShown(o.value);
              onChange(o.value);
            }}
          >
            {shown === o.value && <motion.span layoutId="choice-pill" className="seg-pill" transition={spring} />}
            {o.label}
          </button>
        ))}
      </div>
    </LayoutGroup>
  );
}
