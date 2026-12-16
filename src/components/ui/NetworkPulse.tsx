"use client";

import { useEffect, useState } from "react";
import { Check } from "lucide-react";

// Illustrative only: the counter and verdicts cycle locally, they are not live data.
const SAFE_ROUTE = "M60 160 C100 110 120 90 160 84 C205 78 220 140 250 156 C285 172 320 90 362 74 C400 62 420 120 432 152";
const STOP_ROUTE = "M60 160 C100 205 120 232 160 236 C205 240 222 176 250 156 C282 136 322 236 362 240 C398 244 420 190 432 152";

const NODES = [
  { id: "agent", x: 60, y: 160, r: 8, c: "#4f86ff", label: "agent", lx: 38, ly: 188 },
  { id: "x402", x: 160, y: 84, r: 6.5, c: "#38d996", label: "x402", lx: 146, ly: 62 },
  { id: "usdc", x: 160, y: 236, r: 6.5, c: "#f4b860", label: "usdc", lx: 146, ly: 264 },
  { id: "safe", x: 362, y: 74, r: 6.5, c: "#38d996", label: "safe", lx: 350, ly: 52 },
  { id: "stop", x: 362, y: 240, r: 6.5, c: "#ff6b7a", label: "stop", lx: 350, ly: 268 },
  { id: "receipt", x: 432, y: 152, r: 8, c: "#c7d2fe", label: "receipt", lx: 408, ly: 180 },
];

const VERDICTS = [
  { label: "SAFE", color: "#38d996" },
  { label: "CAUTION", color: "#f4b860" },
  { label: "SAFE", color: "#38d996" },
  { label: "AVOID", color: "#ff6b7a" },
];

function useReducedMotion() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduce(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return reduce;
}

export function NetworkPulse() {
  const reduce = useReducedMotion();
  const [calls, setCalls] = useState(1284);
  const [v, setV] = useState(0);

  useEffect(() => {
    if (reduce) return;
    const a = window.setInterval(() => setCalls((n) => n + 1), 1200);
    const b = window.setInterval(() => setV((i) => (i + 1) % VERDICTS.length), 2400);
    return () => {
      window.clearInterval(a);
      window.clearInterval(b);
    };
  }, [reduce]);

  const verdict = VERDICTS[v];

  return (
    <div className="pulse-card">
      <div className="pulse-head">
        <span className="pulse-live"><i aria-hidden="true" />NETWORK PULSE</span>
        <span className="demo-tag">Illustrative · demo</span>
      </div>
      <svg className="pulse-stage" viewBox="0 0 480 300" role="img" aria-label="Illustrative x402 payment and verdict network">
        <defs>
          <pattern id="pg-grid" width="24" height="24" patternUnits="userSpaceOnUse">
            <path d="M24 0H0V24" fill="none" stroke="#ffffff" strokeOpacity=".045" strokeWidth="1" />
          </pattern>
          <radialGradient id="pg-core" cx="50%" cy="50%" r="50%">
            <stop offset="0" stopColor="#2f6bff" stopOpacity=".55" />
            <stop offset=".45" stopColor="#2f6bff" stopOpacity=".12" />
            <stop offset="1" stopColor="#2f6bff" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="pg-safe" x1="0" x2="1">
            <stop stopColor="#4f86ff" stopOpacity=".15" />
            <stop offset=".5" stopColor="#4f86ff" stopOpacity=".85" />
            <stop offset="1" stopColor="#38d996" stopOpacity=".5" />
          </linearGradient>
          <linearGradient id="pg-stop" x1="0" x2="1">
            <stop stopColor="#f4b860" stopOpacity=".12" />
            <stop offset=".5" stopColor="#4f86ff" stopOpacity=".45" />
            <stop offset="1" stopColor="#ff6b7a" stopOpacity=".45" />
          </linearGradient>
          <filter id="pg-glow" x="-100%" y="-100%" width="300%" height="300%">
            <feGaussianBlur stdDeviation="4" result="b" />
            <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
          <filter id="pg-soft" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="2" />
          </filter>
          <path id="pg-route-safe" d={SAFE_ROUTE} />
          <path id="pg-route-stop" d={STOP_ROUTE} />
        </defs>

        <rect width="480" height="300" fill="url(#pg-grid)" />
        <circle cx="250" cy="156" r="120" fill="url(#pg-core)">
          {!reduce && <animate attributeName="r" values="105;128;105" dur="5s" repeatCount="indefinite" />}
        </circle>

        {/* routes: soft glow underlay + crisp line + flowing dashes */}
        <path d={SAFE_ROUTE} fill="none" stroke="#4f86ff" strokeOpacity=".35" strokeWidth="6" filter="url(#pg-soft)" />
        <path d={SAFE_ROUTE} fill="none" stroke="url(#pg-safe)" strokeWidth="1.6" />
        <path d={STOP_ROUTE} fill="none" stroke="url(#pg-stop)" strokeWidth="1.2" />
        <path className="pulse-dash" d={SAFE_ROUTE} />
        <path className="pulse-dash pulse-dash-slow" d={STOP_ROUTE} />
        <g stroke="#ffffff" strokeOpacity=".07" strokeWidth="1" strokeDasharray="2 5">
          <path d="M160 84V236M362 74V240" />
        </g>

        {/* packets travelling the routes */}
        {!reduce &&
          [0, 1.2, 2.4].map((begin) => (
            <g key={`s${begin}`} filter="url(#pg-glow)">
              <circle r="3.2" fill="#dbe6ff">
                <animateMotion dur="3.6s" begin={`${begin}s`} repeatCount="indefinite" rotate="auto">
                  <mpath href="#pg-route-safe" />
                </animateMotion>
              </circle>
              <circle r="7" fill="#4f86ff" opacity=".25">
                <animateMotion dur="3.6s" begin={`${begin + 0.06}s`} repeatCount="indefinite">
                  <mpath href="#pg-route-safe" />
                </animateMotion>
              </circle>
            </g>
          ))}
        {!reduce && (
          <circle r="3" fill="#ff8f9b" filter="url(#pg-glow)">
            <animateMotion dur="5.4s" begin="0.8s" repeatCount="indefinite">
              <mpath href="#pg-route-stop" />
            </animateMotion>
          </circle>
        )}

        {/* outer nodes with ripples */}
        {NODES.map((n, i) => (
          <g key={n.id}>
            {!reduce && (
              <circle cx={n.x} cy={n.y} r={n.r} fill="none" stroke={n.c} strokeWidth="1.2">
                <animate attributeName="r" values={`${n.r};${n.r + 14}`} dur="2.8s" begin={`${i * 0.45}s`} repeatCount="indefinite" />
                <animate attributeName="stroke-opacity" values=".7;0" dur="2.8s" begin={`${i * 0.45}s`} repeatCount="indefinite" />
              </circle>
            )}
            <circle cx={n.x} cy={n.y} r={n.r + 4} fill={n.c} opacity=".14" />
            <circle cx={n.x} cy={n.y} r={n.r} fill={n.c} filter="url(#pg-glow)" />
            <circle cx={n.x} cy={n.y} r={n.r * 0.38} fill="#ffffff" opacity=".85" />
            <text className="pulse-label" x={n.lx} y={n.ly}>{n.label}</text>
          </g>
        ))}

        {/* verdict core: orbit rings + live verdict colour */}
        <g>
          <circle cx="250" cy="156" r="27" fill="none" stroke="#4f86ff" strokeOpacity=".35" strokeWidth="1" strokeDasharray="3 6">
            {!reduce && <animateTransform attributeName="transform" type="rotate" from="0 250 156" to="360 250 156" dur="14s" repeatCount="indefinite" />}
          </circle>
          <circle cx="250" cy="156" r="36" fill="none" stroke={verdict.color} strokeOpacity=".28" strokeWidth="1" strokeDasharray="40 186">
            {!reduce && <animateTransform attributeName="transform" type="rotate" from="360 250 156" to="0 250 156" dur="6s" repeatCount="indefinite" />}
          </circle>
          <circle cx="250" cy="156" r="16" fill="#0b1220" stroke="#4f86ff" strokeWidth="1.5" filter="url(#pg-glow)" />
          <circle className="pulse-verdict-dot" cx="250" cy="156" r="7" fill={verdict.color} filter="url(#pg-glow)" />
          <text className="pulse-label pulse-label-strong" x="250" y="200" textAnchor="middle">verdict</text>
        </g>
      </svg>
      <div className="pulse-foot">
        <div>
          <b className="pulse-num">{calls.toLocaleString("en-US")}</b>
          <span>calls · demo</span>
        </div>
        <div>
          <b>$0.03</b>
          <span>USDC per call</span>
        </div>
        <div>
          <b style={{ color: verdict.color }} className="pulse-verdict">
            <Check size={12} aria-hidden="true" /> {verdict.label}
          </b>
          <span>ed25519 signed</span>
        </div>
      </div>
    </div>
  );
}
