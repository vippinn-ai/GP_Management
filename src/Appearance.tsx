import { useLayoutEffect, useState } from "react";
import "./appearance.css";

const themes = [
  { id: "brand", label: "Break Perfect", rail: "#123b30", action: "#b89558", canvas: "#f5f0e7" },
  { id: "linen", label: "Linen", rail: "#fffcf7", action: "#875035", canvas: "#faf6ef" },
  { id: "ocean", label: "Ocean", rail: "#123056", action: "#1d5bc2", canvas: "#eff4fb" },
  { id: "slate", label: "Slate", rail: "#202d3b", action: "#08746b", canvas: "#eef2f4" }
] as const;

type Theme = (typeof themes)[number]["id"];
function validTheme(value: string | null): Theme {
  return themes.find(theme => theme.id === value)?.id ?? "brand";
}

function readPreference(key: string | null) {
  try {
    return { key, theme: validTheme(key && localStorage.getItem(key)), temporary: false };
  } catch {
    return { key, theme: "brand" as const, temporary: true };
  }
}

export function useAppearance(userId?: string, organizationId?: string) {
  const key = userId ? "bp.theme.v1/" + JSON.stringify([organizationId ?? null, userId]) : null;
  const [preference, setPreference] = useState(() => readPreference(key));
  // Reset before paint when people share a till, including after logout.
  if (preference.key !== key) setPreference(readPreference(key));

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = preference.theme;
    return () => { delete document.documentElement.dataset.theme; };
  }, [preference.theme]);

  useLayoutEffect(() => {
    if (!key) return;
    const refresh = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setPreference(readPreference(key));
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [key]);

  function choose(theme: Theme) {
    if (!key) return;
    try {
      localStorage.setItem(key, theme);
      setPreference({ key, theme, temporary: false });
    } catch {
      setPreference({ key, theme, temporary: true });
    }
  }
  return { theme: preference.theme, temporary: preference.temporary, choose };
}

export type Appearance = ReturnType<typeof useAppearance>;

export function AppearancePanel({ theme, choose, temporary }: Appearance) {
  return (
    <section className="panel field-span-full appearance-panel" aria-labelledby="appearance-title">
      <div className="panel-header">
        <div>
          <h2 id="appearance-title">Appearance</h2>
          <p role="status">{temporary ? "Browser storage is unavailable. This theme applies only to this session." : "Your theme applies immediately and is saved for you in this browser."}</p>
        </div>
      </div>
      <div className="appearance-options" role="radiogroup" aria-label="Theme">
        {themes.map(option => (
          <label key={option.id}>
            <span aria-hidden="true" className="appearance-sample" style={{ background: option.canvas }}>
              <span style={{ background: option.rail }} />
              <span style={{ background: option.action }} />
            </span>
            {option.label}
            <input type="radio" name="appearance" value={option.id} checked={theme === option.id}
              onChange={() => choose(option.id)} />
          </label>
        ))}
      </div>
    </section>
  );
}

export function SidebarAppearance({ theme, choose, temporary }: Appearance) {
  return (
    <label className="sidebar-appearance">
      Appearance
      <select value={theme} onChange={event => choose(validTheme(event.target.value))}>
        {themes.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>
      {temporary && <small role="status">Only for this session</small>}
    </label>
  );
}
