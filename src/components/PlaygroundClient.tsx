"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import { ArrowLeft, BookOpen, Check, Copy, FlaskConical, LoaderCircle, Zap } from "lucide-react";
import { PageHero } from "@/components/ui/PageHero";
import { ServiceIcon } from "./ServiceIcon";
import type { ServiceMeta } from "./service-types";

export default function PlaygroundClient({ services }: { services: ServiceMeta[] }) {
  const [selectedId, setSelectedId] = useState<string>("polymarket-odds");
  const [search, setSearch] = useState("");
  const [activeCodeTab, setActiveCodeTab] = useState<"json" | "curl" | "python" | "typescript">("json");
  const [params, setParams] = useState<Record<string, string>>({ query: "fed" });
  const [loading, setLoading] = useState(false);
  const [response, setResponse] = useState<unknown>(null);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);

  // Filter services by search
  const filtered = useMemo(() => {
    if (!search) return services;
    const s = search.toLowerCase();
    return services.filter(
      (svc) =>
        svc.name.toLowerCase().includes(s) ||
        svc.id.toLowerCase().includes(s) ||
        svc.category.toLowerCase().includes(s)
    );
  }, [services, search]);

  const selected = useMemo(() => {
    return services.find((s) => s.id === selectedId) || services[0];
  }, [services, selectedId]);

  // Handle service change
  const handleSelectService = (svc: ServiceMeta) => {
    setSelectedId(svc.id);
    // Initialize default params from placeholders
    const defaults: Record<string, string> = {};
    for (const p of svc.params) {
      defaults[p.name] = p.placeholder && !p.placeholder.includes("…") ? p.placeholder : "";
    }
    // Specific real defaults for common services
    if (svc.id === "polymarket-odds") defaults.query = "fed";
    if (svc.id === "token-risk" || svc.id === "deep-dd") defaults.address = "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed";
    if (svc.id === "farcaster-social-velocity") defaults.query = "HIGHER";
    setParams(defaults);
    setResponse(null);
    setStatusText(null);
    setLatencyMs(null);
  };

  const executeCall = async () => {
    if (!selected) return;
    setLoading(true);
    setResponse(null);
    setStatusText("Running on Base mainnet...");
    const started = Date.now();

    try {
      let res = await fetch("/api/buy", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ serviceId: selected.id, params }),
      });
      let json = await res.json().catch(() => ({}));

      // If server buyer is disabled or gated, fall back to free trial
      if (!res.ok && (res.status === 403 || res.status === 401)) {
        const qs = new URLSearchParams({ ...params, free: "1" }).toString();
        const freeRes = await fetch(`/api/x402/${selected.id}?${qs}`);
        if (freeRes.ok) {
          res = freeRes;
          json = await freeRes.json().catch(() => ({}));
        }
      }

      const ms = Date.now() - started;
      setLatencyMs(ms);
      if (!res.ok) {
        setStatusText(`HTTP ${res.status}: ${json.error || "Execution failed"}`);
        setResponse(json);
      } else {
        setStatusText(`HTTP 200 OK (${ms}ms)`);
        setResponse(json.result?.data ?? json.data ?? json);
      }
    } catch (e) {
      setLatencyMs(Date.now() - started);
      setStatusText(`Error: ${(e as Error).message}`);
      setResponse({ error: (e as Error).message });
    } finally {
      setLoading(false);
    }
  };

  // Generate snippets
  const queryStr = new URLSearchParams(params).toString();
  const fullUrl = `https://402.com.tr/api/x402/${selected?.id}${queryStr ? `?${queryStr}` : ""}`;

  const curlCode = `curl -X GET "${fullUrl}" \\
  -H "Accept: application/json"`;

  const pythonCode = `import requests

url = "${fullUrl}"
headers = {"Accept": "application/json"}

# For unlimited paid calls, pass an x-credit-token or pay over x402:
# headers["x-credit-token"] = "your_credit_token"

res = requests.get(url, headers=headers)
data = res.json()
print(data)`;

  const tsCode = `import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";

const account = privateKeyToAccount(process.env.BUYER_PRIVATE_KEY as \`0x\${string}\`);
const client = new x402Client();
client.register("eip155:8453", new ExactEvmScheme(account));

const payingFetch = wrapFetchWithPayment(fetch, client);
const res = await payingFetch("${fullUrl}");
const data = await res.json();
console.log(data);`;

  const copyCode = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="playground-shell">
      <PageHero
        icon={FlaskConical}
        eyebrow="Developer console"
        title="Interactive API Playground"
        description="Test any x402 Bazaar micro-service live, inspect output schemas, and generate production code snippets."
      >
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="badge badge-info">{services.length} services</span>
          <Link href="/agents" className="btn btn-secondary btn-sm"><BookOpen size={14} aria-hidden="true" /> Agent docs</Link>
          <Link href="/" className="btn btn-ghost btn-sm"><ArrowLeft size={14} aria-hidden="true" /> Marketplace</Link>
        </div>
      </PageHero>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-5">
          {/* Service Search & Picker */}
          <div className="playground-panel">
            <label className="label mb-2 block">Select Service</label>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={`Search ${services.length} services (e.g. polymarket, risk, swap)...`}
              className="page-input"
              aria-label="Search services"
            />
            <div className="playground-service-list mt-2 space-y-1 pr-1">
              {filtered.slice(0, 30).map((svc) => (
                <button
                  key={svc.id}
                  onClick={() => handleSelectService(svc)}
                  className={`playground-service-item ${
                    selected?.id === svc.id ? "is-active" : ""
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <ServiceIcon category={svc.category} id={svc.id} size={14} />
                    <span className="truncate">{svc.name}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-[color:var(--success)]">{svc.price}</span>
                </button>
              ))}
            </div>
            {filtered.length === 0 && (
              <div className="page-small page-muted flex flex-col gap-2 py-3">
                <span>No services found.</span>
                <button type="button" className="page-link w-fit" onClick={() => setSearch("")}>Clear search</button>
              </div>
            )}
          </div>

          {/* Parameters Form */}
          {selected && (
            <div className="playground-panel space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="flex items-center gap-1.5 text-sm font-semibold">
                    <ServiceIcon category={selected.category} id={selected.id} size={16} />
                    <span className="truncate">{selected.name}</span>
                  </h2>
                  <p className="mt-0.5 line-clamp-1 text-xs page-muted">{selected.tagline}</p>
                </div>
                <span className="badge badge-success">{selected.price}</span>
              </div>

              {selected.params.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[color:var(--line)] py-3 text-center text-xs page-muted">
                  No parameters required for this endpoint.
                </div>
              ) : (
                <div className="space-y-2.5 border-t border-[color:var(--line)] pt-2">
                  {selected.params.map((p) => (
                    <label key={p.name} className="page-label">
                      <span className="flex items-center justify-between">
                        <span>{p.label}</span>
                        {p.required && <span className="text-[10px] text-[color:var(--accent)]">required</span>}
                      </span>
                      <input
                        type="text"
                        value={params[p.name] ?? ""}
                        onChange={(e) => setParams({ ...params, [p.name]: e.target.value })}
                        placeholder={p.placeholder || p.name}
                        className="page-input"
                      />
                    </label>
                  ))}
                </div>
              )}

              <button onClick={executeCall} disabled={loading} className="btn btn-primary w-full">
                {loading ? (
                  <><LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> Executing on Base…</>
                ) : (
                  <><Zap size={14} aria-hidden="true" /> Run Live Query</>
                )}
              </button>
            </div>
          )}
        </div>

        {/* Right Column: Console / Output Viewer */}
        <div className="playground-console lg:col-span-7">
          <div className="playground-console-head">
            <div className="flex flex-wrap items-center gap-1">
              {(["json", "curl", "python", "typescript"] as const).map((tab) => (
                <button
                  key={tab}
                  onClick={() => setActiveCodeTab(tab)}
                  className={`playground-tab ${activeCodeTab === tab ? "is-active" : ""}`}
                >
                  {tab === "json" ? "JSON Response" : tab === "curl" ? "cURL" : tab === "python" ? "Python" : "TypeScript"}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2.5">
              {statusText && (
                <span className={`font-mono text-[11px] ${statusText.includes("200") ? "text-[color:var(--success)]" : "text-[color:var(--warning)]"}`}>
                  {statusText}
                </span>
              )}
              {latencyMs !== null && <span className="font-mono text-[10px] page-muted">{latencyMs}ms</span>}
              <button
                onClick={() =>
                  copyCode(
                    activeCodeTab === "json"
                      ? JSON.stringify(response ?? {}, null, 2)
                      : activeCodeTab === "curl"
                      ? curlCode
                      : activeCodeTab === "python"
                      ? pythonCode
                      : tsCode
                  )
                }
                className="btn btn-ghost btn-sm"
              >
                {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
          </div>

          <div className="playground-console-body">
            {activeCodeTab === "json" && (
              response ? (
                <pre className="whitespace-pre-wrap">{JSON.stringify(response, null, 2)}</pre>
              ) : (
                <div className="flex h-full items-center justify-center text-center page-muted">
                  <div>
                    <Zap size={22} className="mx-auto mb-2" aria-hidden="true" />
                    <span>Click &quot;Run Live Query&quot; on the left to execute.</span>
                  </div>
                </div>
              )
            )}
            {activeCodeTab === "curl" && <pre className="whitespace-pre-wrap">{curlCode}</pre>}
            {activeCodeTab === "python" && <pre className="whitespace-pre-wrap">{pythonCode}</pre>}
            {activeCodeTab === "typescript" && <pre className="whitespace-pre-wrap">{tsCode}</pre>}
          </div>
        </div>
      </div>
    </div>
  );
}
