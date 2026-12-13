import { NextResponse } from "next/server";
import { getPublicServices } from "@/lib/public-services";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const service = getPublicServices().find((item) => item.id === id);
  if (!service) {
    return NextResponse.json({ error: "Service not found" }, { status: 404 });
  }
  return NextResponse.json(service, {
    headers: { "cache-control": "public, max-age=300, s-maxage=3600" },
  });
}