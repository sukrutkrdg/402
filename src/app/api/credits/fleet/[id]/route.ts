/**
 *   PATCH  /api/credits/fleet/<id>   { status: "paused" | "active" } — the kill switch
 *   PATCH  /api/credits/fleet/<id>   { dailyCapUsd?, hourlyCapUsd?, perCallMaxUsd? } — change limits in
 *          place (same token, today's spend kept); null removes hourlyCapUsd / perCallMaxUsd
 *   PATCH  /api/credits/fleet/<id>   { swapPolicy: { minVerdict?, maxTradeUsd?, maxSlippageBps?, allowTokens? } | null }
 *          — trading rules the child cannot loosen (enforced on safe-swap; base-swap refused)
 *   DELETE /api/credits/fleet/<id>   revoke the child for good
 *
 * `<id>` is the child's public id (a hash of its token, returned at creation and
 * by the list) — never the token itself. Authenticated by the PARENT token in
 * `x-credit-token`; a parent can only touch its own children.
 */

import { NextRequest, NextResponse } from "next/server";
import { setChildStatus, deleteChild, setChildSwapPolicy, parseSwapPolicy, setChildLimits, hasLimitsPatch } from "@/lib/fleet";
import { fleetGate, fleetErrorResponse } from "@/lib/fleet-http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const g = await fleetGate(req);
  if ("res" in g) return g.res;
  const { id } = await ctx.params;
  let body: { status?: unknown; swapPolicy?: unknown; dailyCapUsd?: unknown; hourlyCapUsd?: unknown; perCallMaxUsd?: unknown } = {};
  try {
    body = ((await req.json()) as typeof body) ?? {};
    if (typeof body !== "object" || Array.isArray(body)) body = {};
  } catch {
    body = {};
  }
  if (body && "swapPolicy" in body) {
    if (hasLimitsPatch(body as Record<string, unknown>) || "status" in body) {
      return NextResponse.json({ error: "Send swapPolicy on its own; change limits or status in a separate request." }, { status: 400 });
    }
    try {
      const policy = parseSwapPolicy(body.swapPolicy);
      await setChildSwapPolicy(g.parent, id, policy);
      return NextResponse.json({ id, swapPolicy: policy, effective: "on the child's next call" }, { headers: { "cache-control": "no-store" } });
    } catch (err) {
      return fleetErrorResponse(err);
    }
  }
  const status = body?.status;
  if (hasLimitsPatch(body as Record<string, unknown>)) {
    if (status !== undefined && status !== "paused" && status !== "active") {
      return NextResponse.json({ error: 'status must be "paused" or "active".' }, { status: 400 });
    }
    try {
      const limits = await setChildLimits(g.parent, id, body);
      if (status === "paused" || status === "active") await setChildStatus(g.parent, id, status);
      return NextResponse.json(
        { id, ...limits, ...(status ? { status } : {}), effective: "on the child's next call" },
        { headers: { "cache-control": "no-store" } },
      );
    } catch (err) {
      return fleetErrorResponse(err);
    }
  }
  if (status !== "paused" && status !== "active") {
    return NextResponse.json(
      { error: 'Send { "status": "paused" | "active" }, limits { "dailyCapUsd", "hourlyCapUsd", "perCallMaxUsd" }, or { "swapPolicy": {...} | null }.' },
      { status: 400 },
    );
  }
  try {
    await setChildStatus(g.parent, id, status);
    return NextResponse.json({ id, status, effective: "on the child's next call" }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return fleetErrorResponse(err);
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  const g = await fleetGate(req);
  if ("res" in g) return g.res;
  const { id } = await ctx.params;
  try {
    await deleteChild(g.parent, id);
    return NextResponse.json({ id, deleted: true }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return fleetErrorResponse(err);
  }
}
