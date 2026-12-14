"use client";

import { Check } from "lucide-react";

export function NetworkPulse() {
  return (
    <div className="pulse-card">
      <div className="pulse-head">
        <span>NETWORK PULSE</span>
        <span className="demo-tag">Illustrative · demo</span>
      </div>
      <svg viewBox="0 0 480 285" role="img" aria-label="Illustrative x402 payment and verdict network">
        <defs>
          <linearGradient id="pulse-line" x1="0" x2="1">
            <stop stopColor="#2f6bff" stopOpacity=".08" />
            <stop offset=".5" stopColor="#2f6bff" stopOpacity=".7" />
            <stop offset="1" stopColor="#38d996" stopOpacity=".1" />
          </linearGradient>
        </defs>
        <g stroke="url(#pulse-line)" strokeWidth="1" fill="none">
          <path d="M52 148 L154 75 L257 142 L366 64 L434 136" />
          <path d="M52 148 L154 220 L257 142 L366 224 L434 136" />
          <path d="M154 75 L154 220 M257 142 L366 224 M366 64 L366 224" opacity=".45" />
        </g>
        <path className="pulse-packet" d="M52 148 L154 75 L257 142 L366 64 L434 136" />
        <g className="pulse-nodes">
          <circle cx="52" cy="148" r="7" fill="#2f6bff" />
          <circle cx="154" cy="75" r="6" fill="#38d996" />
          <circle cx="154" cy="220" r="6" fill="#f4b860" />
          <circle cx="257" cy="142" r="10" fill="#2f6bff" />
          <circle cx="366" cy="64" r="6" fill="#38d996" />
          <circle cx="366" cy="224" r="6" fill="#ff6b7a" />
          <circle cx="434" cy="136" r="7" fill="#98a2b3" />
        </g>
        <g className="pulse-labels">
          <text x="30" y="172">agent</text><text x="126" y="55">x402</text><text x="122" y="246">usdc</text>
          <text x="228" y="169">verdict</text><text x="342" y="45">safe</text><text x="340" y="249">stop</text>
          <text x="410" y="162">receipt</text>
        </g>
      </svg>
      <div className="pulse-foot"><div><b>01</b><span>call</span></div><div><b>402</b><span>price</span></div><div><b><Check size={12} aria-hidden="true" /></b><span>proof</span></div></div>
    </div>
  );
}