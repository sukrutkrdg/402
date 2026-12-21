"use client";

import { useState } from "react";
import { Check, Copy, KeyRound, Pause, Pencil, Play, RefreshCw, Trash2 } from "lucide-react";

interface Child {
  id: string;
  label: string;
  status: "active" | "paused";
  dailyCapUsd: number;
  hourlyCapUsd: number | null;
  perCallMaxUsd: number | null;
  allow: string[] | null;
  createdAt: string;
  spentTodayUsd: number;
  spentThisHourUsd: number;
}

const TOKEN_SHAPE = /^ck_[0-9a-f]{36}$/;

/**
 * Manages a fleet against the real endpoints. The parent token lives in React
 * state only — not localStorage, not sessionStorage, not the URL — and goes out
 * only as the `x-credit-token` header to our own /api/credits/fleet.
 */
export default function FleetClient({ serviceIds }: { serviceIds: string[] }) {
  const [token, setToken] = useState("");
  const [children, setChildren] = useState<Child[] | null>(null);
  const [day, setDay] = useState<string>("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<{ token: string; label: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const [label, setLabel] = useState("");
  const [cap, setCap] = useState("1.00");
  const [hourCap, setHourCap] = useState("");
  const [perCall, setPerCall] = useState("");
  const [allow, setAllow] = useState("");

  async function api(path: string, init: { method?: string; body?: unknown } = {}) {
    const res = await fetch(path, {
      method: init.method ?? "GET",
      headers: { "x-credit-token": token.trim(), ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      cache: "no-store",
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((json as { error?: string }).error || `Request failed (${res.status})`);
    return json;
  }

  async function load() {
    setBusy("load");
    setError(null);
    try {
      const j = (await api("/api/credits/fleet")) as { children: Child[]; day: string };
      setChildren(j.children);
      setDay(j.day);
    } catch (e) {
      setChildren(null);
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy("create");
    setError(null);
    try {
      // Send what was typed: the server rejects "0,5" with a 400. Number("0,5") is NaN,
      // which JSON turns into null = "no limit", silently dropping the cap.
      const body: Record<string, unknown> = { label: label.trim(), dailyCapUsd: cap.trim() };
      if (hourCap.trim()) body.hourlyCapUsd = hourCap.trim();
      if (perCall.trim()) body.perCallMaxUsd = perCall.trim();
      const ids = allow.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
      if (ids.length) body.allow = ids;
      const j = (await api("/api/credits/fleet", { method: "POST", body })) as { childToken: string; child: Child };
      setIssued({ token: j.childToken, label: j.child.label });
      setCopied(false);
      setLabel("");
      setHourCap("");
      setPerCall("");
      setAllow("");
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function setStatus(c: Child, status: "active" | "paused") {
    setBusy(c.id);
    setError(null);
    try {
      await api(`/api/credits/fleet/${c.id}`, { method: "PATCH", body: { status } });
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  /** Change a child's limits in place: same token, today's spend kept. An empty answer removes an optional limit. */
  async function editLimits(c: Child) {
    const daily = window.prompt(`Daily cap for "${c.label}" (USD)`, c.dailyCapUsd.toFixed(3));
    if (daily === null) return;
    const hourly = window.prompt("Hourly cap (USD) — empty for none", c.hourlyCapUsd === null ? "" : c.hourlyCapUsd.toFixed(3));
    if (hourly === null) return;
    const perCallMax = window.prompt("Max price per call (USD) — empty for none", c.perCallMaxUsd === null ? "" : c.perCallMaxUsd.toFixed(3));
    if (perCallMax === null) return;
    setBusy(c.id);
    setError(null);
    try {
      await api(`/api/credits/fleet/${c.id}`, {
        method: "PATCH",
        body: {
          dailyCapUsd: daily.trim(),
          hourlyCapUsd: hourly.trim() ? hourly.trim() : null,
          perCallMaxUsd: perCallMax.trim() ? perCallMax.trim() : null,
        },
      });
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function remove(c: Child) {
    if (!window.confirm(`Delete "${c.label}"? Its token stops working on its next call and cannot be restored.`)) return;
    setBusy(c.id);
    setError(null);
    try {
      await api(`/api/credits/fleet/${c.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const tokenOk = TOKEN_SHAPE.test(token.trim());

  return (
    <div className="flex flex-col gap-6">
      <section className="page-panel flex flex-col gap-3">
        <h2 className="page-section-title"><KeyRound size={17} aria-hidden="true" /> Your parent credit token</h2>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={token}
            onChange={(e) => {
              setToken(e.target.value);
              setChildren(null);
              setIssued(null);
            }}
            placeholder="ck_…"
            className="page-input flex-1 font-mono"
            aria-label="Parent credit token"
          />
          <button
            onClick={load}
            disabled={!tokenOk || busy !== null}
            className="btn btn-primary"
          >
            {busy === "load" ? "Loading…" : "Open fleet"}
          </button>
        </div>
        {token && !tokenOk && <p className="page-small text-[color:var(--warning)]">A credit token looks like ck_ followed by 36 hex characters.</p>}
      </section>

      {error && <p className="page-panel page-small text-[color:var(--danger)]">{error}</p>}

      {issued && (
        <section className="page-panel flex flex-col gap-2">
          <h2 className="page-section-title">Token for “{issued.label}” — shown once</h2>
          <code className="page-code break-all">{issued.token}</code>
          <div className="flex gap-2">
            <button
              onClick={() => {
                navigator.clipboard?.writeText(issued.token).then(() => setCopied(true), () => setCopied(false));
              }}
              className="btn btn-secondary btn-sm"
            >
              {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              {copied ? "Copied" : "Copy"}
            </button>
            <button onClick={() => setIssued(null)} className="btn btn-ghost btn-sm">I saved it</button>
          </div>
          <p className="page-small page-muted">
            Only a hash is stored. Give it to the agent as its <code>x-credit-token</code> header.
          </p>
        </section>
      )}

      {children && (
        <>
          <section className="page-panel flex flex-col gap-3">
            <h2 className="page-section-title">Children</h2>
            {children.length === 0 ? (
              <p className="page-small page-muted">No child tokens yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="page-table">
                  <thead>
                    <tr>
                      <th>Label</th><th>Status</th><th>Spent today / cap</th><th>This hour / cap</th><th>Per call</th><th>Allowed</th><th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {children.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <div className="font-medium">{c.label}</div>
                          <div className="font-mono text-[10px] page-muted">{c.id}</div>
                        </td>
                        <td className={c.status === "paused" ? "text-[color:var(--warning)]" : "text-[color:var(--success)]"}>{c.status}</td>
                        <td className="font-mono">${c.spentTodayUsd.toFixed(3)} / ${c.dailyCapUsd.toFixed(3)}</td>
                        <td className="font-mono">{c.hourlyCapUsd === null ? `$${c.spentThisHourUsd.toFixed(3)} / none` : `$${c.spentThisHourUsd.toFixed(3)} / $${c.hourlyCapUsd.toFixed(3)}`}</td>
                        <td className="font-mono">{c.perCallMaxUsd === null ? "any" : `≤ $${c.perCallMaxUsd.toFixed(3)}`}</td>
                        <td className="page-small page-muted">{c.allow ? c.allow.join(", ") : "all services"}</td>
                        <td>
                          <div className="flex gap-2">
                            <button
                              disabled={busy !== null}
                              onClick={() => setStatus(c, c.status === "active" ? "paused" : "active")}
                              className="btn btn-secondary btn-sm"
                            >
                              {c.status === "active" ? <Pause size={12} aria-hidden="true" /> : <Play size={12} aria-hidden="true" />}
                              {c.status === "active" ? "Pause" : "Resume"}
                            </button>
                            <button
                              disabled={busy !== null}
                              onClick={() => editLimits(c)}
                              className="btn btn-secondary btn-sm"
                            >
                              <Pencil size={12} aria-hidden="true" /> Limits
                            </button>
                            <button
                              disabled={busy !== null}
                              onClick={() => remove(c)}
                              className="btn btn-ghost btn-sm text-[color:var(--danger)]"
                            >
                              <Trash2 size={12} aria-hidden="true" /> Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3 page-small page-muted">
              <span>Spend is for {day} (UTC). Daily caps reset at 00:00 UTC, hourly caps at the top of each hour.</span>
              <button onClick={load} disabled={busy !== null} className="page-link inline-flex items-center gap-1">
                <RefreshCw size={12} aria-hidden="true" /> Refresh
              </button>
            </div>
          </section>

          <form onSubmit={create} className="page-panel flex flex-col gap-3">
            <h2 className="page-section-title">New child token</h2>
            <label className="page-label">
              Label
              <input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                maxLength={60}
                required
                placeholder="research-agent-3"
                className="page-input"
              />
            </label>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="page-label">
                Daily cap (USD, required)
                <input
                  value={cap}
                  onChange={(e) => setCap(e.target.value)}
                  inputMode="decimal"
                  required
                  className="page-input font-mono"
                />
              </label>
              <label className="page-label">
                Hourly cap (USD, optional — stops a stuck loop)
                <input
                  value={hourCap}
                  onChange={(e) => setHourCap(e.target.value)}
                  inputMode="decimal"
                  placeholder="no limit"
                  className="page-input font-mono"
                />
              </label>
              <label className="page-label">
                Max price per call (USD, optional)
                <input
                  value={perCall}
                  onChange={(e) => setPerCall(e.target.value)}
                  inputMode="decimal"
                  placeholder="no limit"
                  className="page-input font-mono"
                />
              </label>
            </div>
            <label className="page-label">
              Allowed services (optional, comma-separated ids — empty means all)
              <input
                value={allow}
                onChange={(e) => setAllow(e.target.value)}
                list="fleet-service-ids"
                placeholder="web-search, hash"
                className="page-input font-mono"
              />
              <datalist id="fleet-service-ids">
                {serviceIds.map((id) => <option key={id} value={id} />)}
              </datalist>
            </label>
            <button type="submit" disabled={busy !== null || !label.trim()} className="btn btn-primary w-fit">
              {busy === "create" ? "Creating…" : "Create child token"}
            </button>
          </form>
        </>
      )}
    </div>
  );
}
