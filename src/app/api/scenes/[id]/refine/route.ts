import { NextResponse, type NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { enqueueRefine } from "@/lib/jobs";

export const runtime = "nodejs";

/** Queue a sharpen pass from newly uploaded photos / video. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const body = (await req.json().catch(() => null)) as { assetIds?: unknown } | null;
  const assetIds = Array.isArray(body?.assetIds)
    ? body.assetIds.filter((v): v is string => typeof v === "string")
    : [];

  const result = await enqueueRefine(id, user.id, assetIds);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.code });
  }
  return NextResponse.json({ status: "QUEUED" }, { status: 202 });
}
