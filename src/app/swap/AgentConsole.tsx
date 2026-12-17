"use client";

import { useEffect, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";

// Replays a real run of scripts/agent-swap-test.mjs on 17 Dec 2026 (Base mainnet):
// a honeypot gets STOP, then 1 USDC → ETH passes every check and lands on-chain.
type Tone = "ok" | "bad" | "dim" | "acc" | "fee";
type Seg = string | [Tone, string];
type Line = { wait: number; segs: Seg[] };

const APPROVE_TX = "0xe3a0287c5bb5053e6a450ae0eb65eaad8faf0c607ca1317d4f3484457eec6089";
const SWAP_TX = "0xf444f1dfe70df38dfb440d8ac44e52cc86ab61faf6d5279d404d51be5481d77a";

const LINES: Line[] = [
  { wait: 0, segs: [["dim", "$ "], "safe_swap sell ", ["acc", "1 USDC"], " → buy ", ["acc", "0x0000…0001"]] },
  { wait: 800, segs: [["dim", "HTTP 200 · paid $0.04 over x402"]] },
  { wait: 450, segs: ["verdict:  ", ["bad", "AVOID"], " (low)"] },
  { wait: 350, segs: ["  ", ["bad", "✗"], " verdict at least CAUTION"] },
  { wait: 450, segs: ["decision: ", ["bad", "STOP"], " — nothing to sign"] },
  { wait: 1200, segs: [""] },
  { wait: 0, segs: [["dim", "$ "], "safe_swap sell ", ["acc", "1 USDC"], " → buy ", ["acc", "ETH"]] },
  { wait: 800, segs: [["dim", "HTTP 200 · paid $0.04 over x402"]] },
  { wait: 400, segs: ["verdict:  ", ["ok", "SAFE"], " (high)"] },
  { wait: 240, segs: ["  ", ["ok", "✓"], " known swap contract (LCX Liberty DEX)"] },
  { wait: 240, segs: ["  ", ["ok", "✓"], " Base mainnet · sent from your wallet"] },
  { wait: 240, segs: ["  ", ["ok", "✓"], " pays out to your wallet (in calldata)"] },
  { wait: 240, segs: ["  ", ["ok", "✓"], " approval only for the router + token sold"] },
  { wait: 240, segs: ["  ", ["ok", "✓"], " sells exactly the amount asked"] },
  { wait: 400, segs: ["decision: ", ["ok", "GO"], " — every check passed"] },
  { wait: 900, segs: ["approve exactly 1 USDC  ", ["ok", "✓"]] },
  { wait: 900, segs: ["swap ", ["ok", "success"], " · block 71470919"] },
  { wait: 600, segs: ["received ", ["ok", "0.000713 ETH"], " · min 0.000707 · gas ≈ $0.005"] },
];

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const m = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(m.matches);
    const on = () => setReduced(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return reduced;
}

export default function AgentConsole() {
  const reduced = useReducedMotion();
  const box = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(0);
  const [run, setRun] = useState(0); // bump to replay
  const [visible, setVisible] = useState(false);

  // Start only once the console scrolls into view.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setVisible(true), { threshold: 0.35 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (reduced) { setShown(LINES.length); return; }
    if (!visible) return;
    setShown(0);
    const timers: number[] = [];
    let t = 300;
    LINES.forEach((l, i) => {
      t += l.wait;
      timers.push(window.setTimeout(() => setShown(i + 1), t));
    });
    return () => timers.forEach(clearTimeout);
  }, [visible, run, reduced]);

  const done = shown >= LINES.length;

  return (
    <div className="agent-console" ref={box}>
      <div className="agent-console-bar" aria-hidden="true">
        <i /><i /><i />
        <span>agent@base ~ safe_swap</span>
      </div>
      <pre className="agent-console-out" aria-label="A real agent run: a honeypot is stopped, then 1 USDC to ETH passes every check and is swapped on Base">
        {LINES.slice(0, shown).map((l, i) => (
          <div key={`${run}-${i}`} className={reduced ? undefined : "agent-console-line"}>
            {l.segs.map((s, j) => (typeof s === "string" ? <span key={j}>{s || " "}</span> : <span key={j} className={`ac-${s[0]}`}>{s[1]}</span>))}
          </div>
        ))}
        {!done && <span className="agent-console-caret" aria-hidden="true" />}
      </pre>
      <div className="agent-console-foot">
        <span>
          Real run · 17 Dec 2026 ·{" "}
          <a href={`https://basescan.org/tx/${APPROVE_TX}`} target="_blank" rel="noopener noreferrer">approve tx</a> ·{" "}
          <a href={`https://basescan.org/tx/${SWAP_TX}`} target="_blank" rel="noopener noreferrer">swap tx</a>
        </span>
        {!reduced && (
          <button type="button" className="agent-console-replay" onClick={() => setRun((r) => r + 1)} disabled={!done} aria-label="Replay the agent run">
            <RotateCcw size={13} aria-hidden="true" /> Replay
          </button>
        )}
      </div>
    </div>
  );
}
