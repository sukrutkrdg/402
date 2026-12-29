"use client";

import { useEffect, useRef, useState } from "react";
import { NEW_YEAR_ENDS_AT, isNewYearSeason } from "@/lib/new-year";

const STORE_KEY = "new-year-snow";

/**
 * Seasonal decoration. Drawn only in the browser, because pages are cached and the
 * date must be the visitor's own. It never takes clicks, and there is no snow for a
 * visitor who asked their system for less motion.
 */
export default function NewYear() {
  const [on, setOn] = useState(false);
  const [snow, setSnow] = useState(false);
  const [canSnow, setCanSnow] = useState(false);

  useEffect(() => {
    const now = Date.now();
    if (!isNewYearSeason(now)) return;
    const motionOk = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    let stopped = false;
    try {
      stopped = localStorage.getItem(STORE_KEY) === "off";
    } catch {
      // Storage is blocked: the choice is just not remembered.
    }
    setOn(true);
    setCanSnow(motionOk);
    setSnow(motionOk && !stopped);
    // A tab left open turns it off too. setTimeout cannot count past about 24 days.
    const end = setTimeout(() => setOn(false), Math.min(NEW_YEAR_ENDS_AT - now, 2 ** 31 - 1));
    return () => clearTimeout(end);
  }, []);

  if (!on) return null;

  const toggle = () => {
    setSnow(!snow);
    try {
      localStorage.setItem(STORE_KEY, snow ? "off" : "on");
    } catch {
      // Same as above.
    }
  };

  return (
    <>
      {snow && <Snow />}
      <div className="new-year">
        <Scene />
        {canSnow && (
          <button type="button" className="new-year-toggle" onClick={toggle}>
            {snow ? "Stop snow" : "Let it snow"}
          </button>
        )}
      </div>
    </>
  );
}

const SPRITE = 64;

/** One flake picture, drawn once and then only copied: a soft dot, or a six-armed crystal in one of two shapes. */
function sprite(kind: 0 | 1 | 2, light: boolean): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = c.height = SPRITE * 2;
  const g = c.getContext("2d");
  if (!g) return c;
  g.scale(2, 2);
  g.translate(SPRITE / 2, SPRITE / 2);
  const color = light ? "#5b8fe6" : "#ffffff";
  if (kind === 0) {
    const glow = g.createRadialGradient(0, 0, 0, 0, 0, SPRITE / 2);
    glow.addColorStop(0, color);
    glow.addColorStop(0.35, light ? "rgba(91,143,230,.75)" : "rgba(255,255,255,.8)");
    glow.addColorStop(1, light ? "rgba(91,143,230,0)" : "rgba(255,255,255,0)");
    g.fillStyle = glow;
    g.fillRect(-SPRITE / 2, -SPRITE / 2, SPRITE, SPRITE);
    return c;
  }
  g.strokeStyle = color;
  g.lineWidth = 3;
  g.lineCap = "round";
  g.shadowColor = light ? "rgba(60,110,210,.35)" : "rgba(150,190,255,.9)";
  g.shadowBlur = 8;
  g.beginPath();
  for (let arm = 0; arm < 6; arm++) {
    const at = (r: number, side: number): [number, number] => {
      const t = (arm * Math.PI) / 3;
      return [r * Math.cos(t) - side * Math.sin(t), r * Math.sin(t) + side * Math.cos(t)];
    };
    g.moveTo(0, 0);
    g.lineTo(...at(26, 0));
    for (const [from, len] of kind === 1 ? [[11, 6], [18, 6]] : [[15, 9]]) {
      g.moveTo(...at(from + len, len));
      g.lineTo(...at(from, 0));
      g.lineTo(...at(from + len, -len));
    }
  }
  g.stroke();
  return c;
}

type Flake = { x: number; y: number; size: number; v: number; sway: number; phase: number; spin: number; kind: 0 | 1 | 2; alpha: number };

function newFlake(w: number, h: number): Flake {
  const depth = Math.random(); // 0 far, 1 near: near flakes are bigger, brighter and faster
  const crystal = Math.random() < 0.5;
  return {
    x: Math.random() * w,
    y: Math.random() * h,
    size: crystal ? 12 + depth * 16 : 5 + depth * 8,
    v: 22 + depth * 38,
    sway: 10 + depth * 16,
    phase: Math.random() * 6.283,
    spin: (Math.random() - 0.5) * 0.9,
    kind: crystal ? (Math.random() < 0.5 ? 1 : 2) : 0,
    alpha: 0.5 + depth * 0.45,
  };
}

function Snow() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    let w = 0, h = 0, frame = 0, last = performance.now();
    let flakes: Flake[] = [];
    const looks = [false, true].map((light) => ([0, 1, 2] as const).map((kind) => sprite(kind, light)));

    const resize = () => {
      const dpr = Math.min(devicePixelRatio || 1, 2);
      w = innerWidth;
      h = innerHeight;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.max(28, Math.min(90, Math.round(w / 17)));
      flakes = Array.from({ length: count }, (_, i) => flakes[i] ?? newFlake(w, h));
    };

    const draw = (t: number) => {
      const dt = Math.min(t - last, 60) / 1000;
      last = t;
      ctx.clearRect(0, 0, w, h);
      const look = looks[document.documentElement.classList.contains("light") ? 1 : 0];
      for (const f of flakes) {
        f.y += f.v * dt;
        f.x += Math.sin(t / 1500 + f.phase) * f.sway * dt;
        if (f.y > h + f.size) {
          f.y = -f.size;
          f.x = Math.random() * w;
        }
        ctx.save();
        ctx.globalAlpha = f.alpha;
        ctx.translate(f.x, f.y);
        if (f.kind) ctx.rotate(f.phase + (t / 1000) * f.spin);
        ctx.drawImage(look[f.kind], -f.size / 2, -f.size / 2, f.size, f.size);
        ctx.restore();
      }
      frame = requestAnimationFrame(draw);
    };

    resize();
    addEventListener("resize", resize);
    frame = requestAnimationFrame(draw); // paused by the browser while the tab is hidden
    return () => {
      cancelAnimationFrame(frame);
      removeEventListener("resize", resize);
    };
  }, []);

  return <canvas ref={ref} className="new-year-snow" aria-hidden="true" />;
}

const LIGHTS: [number, number, string][] = [
  [62, 50, "#ffd34d"], [76, 58, "#ff5a5f"], [54, 76, "#4d8dff"], [70, 82, "#ffd34d"], [86, 88, "#ff5a5f"],
  [46, 106, "#ff5a5f"], [62, 112, "#ffd34d"], [80, 114, "#4d8dff"], [95, 112, "#ffd34d"],
];

function Scene() {
  return (
    <svg viewBox="0 0 240 160" aria-hidden="true" focusable="false">
      <ellipse cx="120" cy="150" rx="116" ry="9" className="new-year-ground" />
      <rect x="64" y="122" width="12" height="26" rx="2" fill="#7a4b2a" />
      <path d="M70 22 96 64H84l22 32H92l24 32H24l24-32H34l22-32H44Z" fill="#1f8a55" />
      <path d="M70 22 96 64H84l22 32H92l24 32H70Z" fill="#17704a" />
      <path d="m70 8 3.6 8 8.7.8-6.6 5.7 2 8.5-7.7-4.5-7.7 4.5 2-8.5-6.6-5.7 8.7-.8Z" fill="#ffd34d" />
      {LIGHTS.map(([x, y, fill], i) => (
        <circle key={i} cx={x} cy={y} r="3" fill={fill} className="new-year-light" style={{ animationDelay: `${(i % 3) * 0.7}s` }} />
      ))}
      <g stroke="#8a5a34" strokeWidth="5" strokeLinecap="round">
        <path d="M158 116v32M167 118v30M192 118v30M200 114v34" />
      </g>
      <ellipse cx="179" cy="108" rx="27" ry="15" fill="#a8703f" />
      <path d="M204 98c4-1 7 1 7 5-3 1-7 1-9-1Z" fill="#fff" />
      <path d="m154 108-9-32 14-4 12 28Z" fill="#a8703f" />
      <path d="m148 90 18-6 2.5 7-18 6.5Z" fill="#e5484d" />
      <ellipse cx="145" cy="72" rx="14" ry="9" fill="#a8703f" transform="rotate(-12 145 72)" />
      <path d="m156 66 11-5-5 10Z" fill="#8a5a34" />
      <g stroke="#c99a6b" strokeWidth="3" strokeLinecap="round" fill="none">
        <path d="M150 64c-2-10-8-14-9-24M146 52l-10-4M143 45l5-7M155 63c2-10 9-13 12-23M160 53l11-1M165 45l-3-8" />
      </g>
      <circle cx="142" cy="70" r="1.8" fill="#1b120b" />
      <circle cx="131" cy="76" r="4" fill="#ff3b42" />
    </svg>
  );
}
