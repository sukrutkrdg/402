"use client";

import { useEffect, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

type Theme = "dark" | "light" | "system";

function apply(theme: Theme) {
  const dark =
    theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("light", !dark);
}

/** Cycles dark → light → system, persists the choice, and follows the OS in system mode. */
export default function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("system");

  useEffect(() => {
    const saved = (localStorage.getItem("theme") as Theme | null) ?? "system";
    setTheme(saved);
    apply(saved);
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if ((localStorage.getItem("theme") as Theme | null ?? "system") === "system") apply("system");
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  function cycle() {
    const next: Theme = theme === "dark" ? "light" : theme === "light" ? "system" : "dark";
    setTheme(next);
    localStorage.setItem("theme", next);
    apply(next);
  }

const icons = { dark: Moon, light: Sun, system: Monitor };
const labels: Record<Theme, string> = { dark: "Dark", light: "Light", system: "System" };
const Icon = icons[theme];

return (
  <button
    type="button"
    onClick={cycle}
    aria-label={`Theme: ${labels[theme]} (click to change)`}
    title={`Theme: ${labels[theme]}`}
    className="icon-button"
  >
    <Icon size={16} aria-hidden="true" />
  </button>
);
}
