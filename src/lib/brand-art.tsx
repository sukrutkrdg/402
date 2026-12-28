/**
 * Brand artwork rendered to PNG via `next/og` (Satori). Used by:
 *  - /icon and /opengraph-image (site favicon + social card)
 *  - /brand/icon (1024²) and /brand/thumbnail (1200×630) for Base App uploads
 *
 * Keep styles within Satori's flexbox subset and use ASCII text so the default
 * font renders cleanly.
 */

/** Square app icon. `px` keeps the type/effects scaling with the canvas size. */
export function iconArt(px: number) {
  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "linear-gradient(140deg, #0a3cff 0%, #0052ff 46%, #2b7bff 100%)",
      }}
    >
      {/* top-left light sheen */}
      <div
        style={{
          position: "absolute",
          top: -px * 0.26,
          left: -px * 0.22,
          width: px * 0.85,
          height: px * 0.85,
          borderRadius: 9999,
          display: "flex",
          background:
            "radial-gradient(circle at center, rgba(255,255,255,0.5), rgba(255,255,255,0) 62%)",
        }}
      />
      {/* bottom-right depth shadow */}
      <div
        style={{
          position: "absolute",
          bottom: -px * 0.3,
          right: -px * 0.3,
          width: px * 0.9,
          height: px * 0.9,
          borderRadius: 9999,
          display: "flex",
          background:
            "radial-gradient(circle at center, rgba(0,18,70,0.55), rgba(0,18,70,0) 60%)",
        }}
      />
      {/* coin medallion */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: px * 0.66,
          height: px * 0.66,
          borderRadius: 9999,
          background: "linear-gradient(160deg, #ffffff 0%, #cfddff 100%)",
          border: `${px * 0.022}px solid rgba(255,255,255,0.85)`,
          boxShadow: `0 ${px * 0.03}px ${px * 0.07}px rgba(0,0,30,0.45), inset 0 ${px * 0.016}px ${px * 0.03}px rgba(255,255,255,0.95), inset 0 -${px * 0.022}px ${px * 0.045}px rgba(0,42,150,0.28)`,
        }}
      >
        <div
          style={{
            display: "flex",
            fontSize: px * 0.3,
            fontWeight: 800,
            color: "#0046e6",
            letterSpacing: -px * 0.008,
          }}
        >
          402
        </div>
      </div>
    </div>
  );
}

// ─── 1284×2778 App-Store-style promo screens ───────────────────────────────

const SCREEN_BG = {
  width: "100%",
  height: "100%",
  display: "flex",
  flexDirection: "column" as const,
  padding: 96,
  background: "#07080a",
  backgroundImage: "radial-gradient(1300px 1000px at 50% -8%, rgba(0,82,255,0.42), transparent 60%)",
  color: "#e7eaf0",
};

function brandRow() {
  return (
    <div style={{ display: "flex", alignItems: "center", marginBottom: 28 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: 92,
          height: 92,
          borderRadius: 24,
          marginRight: 26,
          background: "linear-gradient(135deg, #0052ff, #0036aa)",
          fontSize: 40,
          fontWeight: 800,
          color: "#fff",
        }}
      >
        402
      </div>
      <div style={{ display: "flex", fontSize: 46, fontWeight: 700 }}>x402 Bazaar</div>
    </div>
  );
}

/** Screen 1 — hero. */
export function screenHero() {
  return (
    <div style={SCREEN_BG}>
      {brandRow()}
      <div style={{ display: "flex", flexGrow: 1 }} />
      <div style={{ display: "flex", justifyContent: "center", marginBottom: 80 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: 560,
            height: 560,
            borderRadius: 9999,
            background: "linear-gradient(160deg, #ffffff, #cfddff)",
            boxShadow:
              "0 34px 90px rgba(0,36,150,0.55), inset 0 16px 32px rgba(255,255,255,0.9), inset 0 -22px 52px rgba(0,42,150,0.3)",
          }}
        >
          <div style={{ display: "flex", fontSize: 196, fontWeight: 800, color: "#0046e6", letterSpacing: -4 }}>
            x402
          </div>
        </div>
      </div>
      <div style={{ display: "flex", fontSize: 94, fontWeight: 800, lineHeight: 1.07 }}>
        Guard every agent swap on Base before signing.
      </div>
      <div style={{ display: "flex", fontSize: 44, color: "#aab4c5", marginTop: 36, lineHeight: 1.32 }}>
        Pre-sign honeypot &amp; B20 checks, live EVM bundle simulation, decoded 0x + LCX calldata, and Fleet spend caps over x402.
      </div>
      <div style={{ display: "flex", flexGrow: 1 }} />
      <div style={{ display: "flex" }}>
        {["safe-swap", "ERC-5792 batch", "ERC-8021 Builder Codes"].map((t) => (
          <div
            key={t}
            style={{
              display: "flex",
              marginRight: 20,
              border: "1px solid #1f232b",
              background: "rgba(255,255,255,0.05)",
              borderRadius: 999,
              padding: "18px 30px",
              fontSize: 33,
              color: "#cdd5e0",
            }}
          >
            {t}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Screen 2 — flagship guards. */
export function screenMarket() {
  const items = [
    { tag: "Swap", name: "safe-swap", price: "$0.04", desc: "Check token + simulate bundle + verify 0x / LCX calldata.", c: "#0052ff" },
    { tag: "Safety", name: "token-verdict", price: "$0.03", desc: "SAFE / CAUTION / AVOID + Ed25519 signed decision receipt.", c: "#16a34a" },
    { tag: "Equities", name: "stock-safe-swap", price: "$0.05", desc: "Coinbase B20 tokenized stocks & Chainlink/NAV band guard.", c: "#a855f7" },
    { tag: "B20", name: "b20-safety", price: "$0.02", desc: "Base native precompile freeze, burnBlocked & Cobalt seize check.", c: "#f59e0b" },
  ];
  return (
    <div style={SCREEN_BG}>
      {brandRow()}
      <div style={{ display: "flex", flexGrow: 1 }} />
      <div style={{ display: "flex", fontSize: 30, fontWeight: 700, letterSpacing: 6, color: "#7e8aa0", marginTop: 20 }}>
        PRE-SIGN WALLET GUARD
      </div>
      <div style={{ display: "flex", fontSize: 84, fontWeight: 800, lineHeight: 1.08, marginTop: 14 }}>
        GO with verified tx, or STOP.
      </div>
      <div style={{ display: "flex", fontSize: 42, color: "#aab4c5", marginTop: 22 }}>
        Non-custodial: funds never leave your agent wallet.
      </div>
      <div style={{ display: "flex", flexDirection: "column", marginTop: 56 }}>
        {items.map((it) => (
          <div
            key={it.name}
            style={{
              display: "flex",
              alignItems: "center",
              border: "1px solid #1f232b",
              background: "rgba(17,19,23,0.8)",
              borderRadius: 32,
              padding: 44,
              marginBottom: 30,
            }}
          >
            <div style={{ display: "flex", width: 84, height: 84, borderRadius: 22, marginRight: 36, background: it.c }} />
            <div style={{ display: "flex", flexDirection: "column", flexGrow: 1 }}>
              <div style={{ display: "flex", fontSize: 50, fontWeight: 700 }}>{it.name}</div>
              <div style={{ display: "flex", fontSize: 36, color: "#8b95a7", marginTop: 8 }}>{it.desc}</div>
            </div>
            <div style={{ display: "flex", fontSize: 50, fontWeight: 800, color: "#34d399", marginLeft: 24 }}>
              {it.price}
            </div>
          </div>
        ))}
      </div>
      <div style={{ display: "flex", flexGrow: 1 }} />
      <div style={{ display: "flex", fontSize: 34, color: "#6b7484" }}>
        No API keys. No sign-ups. Pay only for what you call.
      </div>
    </div>
  );
}

/** Screen 3 — onchain attribution. */
export function screenAttribution() {
  const rows = [
    { k: "a", label: "App (your endpoint)", v: "bc_pa0gqlv1" },
    { k: "w", label: "Wallet (facilitator)", v: "cdp_facil1" },
    { k: "s", label: "Service (client)", v: "bc_pa0gqlv1" },
  ];
  return (
    <div style={SCREEN_BG}>
      {brandRow()}
      <div style={{ display: "flex", flexGrow: 1 }} />
      <div style={{ display: "flex", fontSize: 30, fontWeight: 700, letterSpacing: 6, color: "#7e8aa0", marginTop: 20 }}>
        ONCHAIN ATTRIBUTION
      </div>
      <div style={{ display: "flex", fontSize: 84, fontWeight: 800, lineHeight: 1.08, marginTop: 14 }}>
        Every payment, attributed onchain.
      </div>
      <div style={{ display: "flex", fontSize: 42, color: "#aab4c5", marginTop: 22 }}>
        Builder Codes (ERC-8021) are written into the settlement calldata.
      </div>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          marginTop: 64,
          border: "1px solid #1f232b",
          background: "rgba(17,19,23,0.85)",
          borderRadius: 36,
          padding: 56,
        }}
      >
        {rows.map((r) => (
          <div key={r.k} style={{ display: "flex", alignItems: "center", marginBottom: 40 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                width: 80,
                height: 80,
                borderRadius: 18,
                marginRight: 34,
                background: "rgba(0,82,255,0.18)",
                color: "#4d8bff",
                fontSize: 44,
                fontWeight: 800,
              }}
            >
              {r.k}
            </div>
            <div style={{ display: "flex", fontSize: 40, color: "#aab4c5", flexGrow: 1 }}>{r.label}</div>
            <div
              style={{
                display: "flex",
                fontSize: 40,
                fontWeight: 700,
                color: "#7dd3fc",
                background: "rgba(0,0,0,0.4)",
                border: "1px solid #1f232b",
                borderRadius: 14,
                padding: "10px 22px",
              }}
            >
              {r.v}
            </div>
          </div>
        ))}
        <div style={{ display: "flex", alignItems: "center", marginTop: 16 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              borderRadius: 999,
              padding: "16px 30px",
              background: "rgba(16,185,129,0.14)",
              border: "1px solid rgba(16,185,129,0.4)",
              color: "#34d399",
              fontSize: 36,
              fontWeight: 700,
            }}
          >
            Verified on Base mainnet
          </div>
        </div>
      </div>

      <div style={{ display: "flex", flexGrow: 1 }} />
      <div style={{ display: "flex", fontSize: 34, color: "#6b7484" }}>
        Paste any settlement tx hash in the dashboard to decode a / w / s — no trust, all onchain.
      </div>
    </div>
  );
}

// ─── token-verdict share card ──────────────────────────────────────────────

export type VerdictName = "SAFE" | "CAUTION" | "AVOID" | "UNKNOWN";

const VERDICT_THEME: Record<VerdictName, { accent: string; glow: string; tint: string; tag: string }> = {
  SAFE: { accent: "#16c784", glow: "rgba(22,199,132,0.40)", tint: "rgba(22,199,132,0.12)", tag: "CLEAR TO TRADE" },
  CAUTION: { accent: "#f5a623", glow: "rgba(245,166,35,0.36)", tint: "rgba(245,166,35,0.12)", tag: "TRADE WITH CARE" },
  AVOID: { accent: "#ff4d4f", glow: "rgba(255,77,79,0.40)", tint: "rgba(255,77,79,0.12)", tag: "DO NOT TRADE" },
  UNKNOWN: { accent: "#8b95a7", glow: "rgba(139,149,167,0.32)", tint: "rgba(139,149,167,0.12)", tag: "NOT VERIFIED" },
};

function chip(label: string, value: string, accent?: string) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        border: "1px solid #1f232b",
        background: "rgba(17,19,23,0.8)",
        borderRadius: 18,
        padding: "16px 26px",
        marginRight: 18,
      }}
    >
      <div style={{ display: "flex", fontSize: 20, letterSpacing: 2, color: "#6b7484" }}>{label}</div>
      <div style={{ display: "flex", fontSize: 30, fontWeight: 700, color: accent ?? "#e7eaf0", marginTop: 6 }}>
        {value}
      </div>
    </div>
  );
}

/**
 * 1200×630 shareable verdict card for token-verdict. A PURE RENDERER — it draws
 * whatever verdict it is handed, it never computes one, so it is free to serve
 * and safe to link. Called with no params it shows the product itself.
 */
export function verdictArt(opts: {
  verdict: VerdictName;
  address?: string;
  confidence?: string;
  reason?: string;
  size?: string | null;
}) {
  const t = VERDICT_THEME[opts.verdict] ?? VERDICT_THEME.UNKNOWN;
  const short =
    opts.address && /^0x[0-9a-fA-F]{40}$/.test(opts.address)
      ? `${opts.address.slice(0, 6)}…${opts.address.slice(-4)}`
      : "any Base token";
  const reason = (opts.reason || "One call distils the full pre-trade stack into one answer.").slice(0, 96);
  const size = opts.size && Number(opts.size) > 0 ? `$${Number(opts.size).toLocaleString("en-US")}` : "—";

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        padding: 60,
        background: "#07080a",
        backgroundImage: `radial-gradient(1100px 620px at 84% -16%, ${t.glow}, transparent 62%)`,
        color: "#e7eaf0",
      }}
    >
      {/* header */}
      <div style={{ display: "flex", alignItems: "center" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: 72,
            height: 72,
            borderRadius: 18,
            marginRight: 22,
            background: "linear-gradient(135deg, #0052ff, #0036aa)",
            fontSize: 30,
            fontWeight: 800,
            color: "#ffffff",
          }}
        >
          402
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", fontSize: 32, fontWeight: 800 }}>x402 Bazaar</div>
          <div style={{ display: "flex", fontSize: 22, letterSpacing: 5, color: "#7e8aa0" }}>TOKEN VERDICT</div>
        </div>
        <div style={{ display: "flex", flexGrow: 1 }} />
        <div style={{ display: "flex", fontSize: 30, fontWeight: 700, color: "#6b7484" }}>{short}</div>
      </div>

      <div style={{ display: "flex", flexGrow: 1 }} />

      {/* verdict hero */}
      <div style={{ display: "flex", alignItems: "center" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 32,
            padding: "26px 56px",
            background: t.tint,
            border: `2px solid ${t.accent}`,
            fontSize: 132,
            fontWeight: 800,
            color: t.accent,
            letterSpacing: -2,
          }}
        >
          {opts.verdict}
        </div>
        <div style={{ display: "flex", flexDirection: "column", marginLeft: 44 }}>
          <div style={{ display: "flex", fontSize: 40, fontWeight: 800, letterSpacing: 4, color: t.accent }}>
            {t.tag}
          </div>
          <div style={{ display: "flex", fontSize: 30, color: "#aab4c5", marginTop: 12, maxWidth: 560 }}>
            {reason}
          </div>
        </div>
      </div>

      <div style={{ display: "flex", flexGrow: 1 }} />

      {/* facts */}
      <div style={{ display: "flex", alignItems: "center" }}>
        {chip("CONFIDENCE", (opts.confidence || "—").toUpperCase(), t.accent)}
        {chip("MAX SAFE SIZE", size)}
        {chip("CHECKS", "honeypot · tax · owner")}
        <div style={{ display: "flex", flexGrow: 1 }} />
        <div style={{ display: "flex", fontSize: 28, fontWeight: 600, color: "#6b7484" }}>402.com.tr/app</div>
      </div>
    </div>
  );
}

/** 1200×630 thumbnail / social card. */
export function thumbArt() {
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        padding: 80,
        background: "#07080a",
        backgroundImage:
          "radial-gradient(1000px 520px at 82% -18%, rgba(0,82,255,0.38), transparent 60%)",
        color: "#e7eaf0",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", marginBottom: 34 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: 84,
            height: 84,
            borderRadius: 20,
            marginRight: 24,
            background: "linear-gradient(135deg, #0052ff, #0036aa)",
            fontSize: 34,
            fontWeight: 800,
            color: "#ffffff",
          }}
        >
          402
        </div>
        <div style={{ display: "flex", fontSize: 26, fontWeight: 600, color: "#7e8aa0", letterSpacing: 4 }}>
          BASE · ETHEREUM · ARBITRUM · SOLANA
        </div>
      </div>

      <div style={{ display: "flex", fontSize: 82, fontWeight: 800, lineHeight: 1.05 }}>x402 Bazaar</div>
      <div style={{ display: "flex", fontSize: 36, color: "#aab4c5", marginTop: 20 }}>
        Pre-Sign Swap Guard &amp; Spend Firewall for Base AI Agents.
      </div>

      <div style={{ display: "flex", marginTop: 42 }}>
        {["safe-swap (0x + LCX)", "B20 & Stock Guard", "ERC-8021 Builder Codes"].map((t) => (
          <div
            key={t}
            style={{
              display: "flex",
              marginRight: 16,
              border: "1px solid #1f232b",
              background: "rgba(255,255,255,0.05)",
              borderRadius: 999,
              padding: "12px 22px",
              fontSize: 26,
              color: "#cdd5e0",
            }}
          >
            {t}
          </div>
        ))}
      </div>
    </div>
  );
}
