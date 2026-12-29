import React, { useEffect, useState } from "react";
import { useFinanceLanguage } from "./FinanceLanguageLayer.jsx";

// Visual-only, per-browser preference. Never sent to Supabase or any account setting.
export const FINANCE_VISUAL_THEME_KEY = "mh-finance-visual-theme-v1";
const COSMIC = "cosmic";
const EDITORIAL = "editorial";

export function readFinanceVisualTheme(storage) {
  try { return storage?.getItem(FINANCE_VISUAL_THEME_KEY) === EDITORIAL ? EDITORIAL : COSMIC; }
  catch { return COSMIC; }
}
function applyTheme(theme) {
  if (typeof document === "undefined") return;
  if (theme === EDITORIAL) document.documentElement.dataset.mhVisualTheme = EDITORIAL;
  else delete document.documentElement.dataset.mhVisualTheme;
}
// Apply on initial module load so signed-out/login and portal layers get the saved
// palette before their first paint. The existing cosmic theme is the untouched default.
if (typeof window !== "undefined") applyTheme(readFinanceVisualTheme(window.localStorage));

export default function FinanceVisualThemeButton({ className = "", compactOnMobile = false }) {
  const { language } = useFinanceLanguage();
  const [theme, setTheme] = useState(() => readFinanceVisualTheme(
    typeof window !== "undefined" ? window.localStorage : null
  ));
  const zh = language === "zh";
  const isEditorial = theme === EDITORIAL;
  const title = zh
    ? (isEditorial ? "切换到蒸汽宇宙主题" : "切换到黑白编辑主题")
    : (isEditorial ? "Switch to Steam Cosmos theme" : "Switch to Monochrome Editorial theme");

  const changeTheme = () => {
    const next = isEditorial ? COSMIC : EDITORIAL;
    // Update CSS only. No rerender of the dashboard and no finance data writes.
    applyTheme(next);
    try { window.localStorage.setItem(FINANCE_VISUAL_THEME_KEY, next); } catch { /* storage optional */ }
    setTheme(next);
  };
  useEffect(() => {
    const syncTabs = (event) => {
      if (event.key !== FINANCE_VISUAL_THEME_KEY && event.key !== null) return;
      const next = readFinanceVisualTheme(window.localStorage);
      applyTheme(next);
      setTheme(next);
    };
    window.addEventListener("storage", syncTabs);
    return () => window.removeEventListener("storage", syncTabs);
  }, []);
  return <button type="button" onClick={changeTheme}
    title={title} aria-label={title} aria-pressed={isEditorial}
    className={"mh-visual-theme-toggle mh-dashboard-action rounded-xl px-2.5 py-2 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 sm:px-3 " + className}>
    <span aria-hidden="true">{isEditorial ? "◨" : "◩"}</span>
    <span className={compactOnMobile ? "hidden sm:inline" : "inline"}> {isEditorial ? (zh ? "黑白" : "Mono") : (zh ? "宇宙" : "Cosmos")}</span>
  </button>;
}
