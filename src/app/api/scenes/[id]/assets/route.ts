import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getOwnedScene, serializeAsset } from "@/lib/scenes";
import { confirmSceneAsset } from "@/lib/assets";

export const runtime = "nodejs";

/** List a scene's assets in upload order. */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const { user, scene } = await getOwnedScene(id);
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  if (!scene) return NextResponse.json({ error: "Scene not found" }, { status: 404 });

  const assets = await db.asset.findMany({
    where: { sceneId: scene.id },
    orderBy: { position: "asc" },
  });
  return NextResponse.json({ assets: assets.map(serializeAsset) });
}

const schema = z.object({
  key: z.string().trim().min(1).max(512),
  filename: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(255),
  sizeBytes: z.number().int().positive(),
});

/**
 * Record an Asset after its file has been PUT to storage. We HEAD the object to
 * confirm it landed and to trust storage's size over the client's claim.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const { user, scene } = await getOwnedScene(id);
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  if (!scene) return NextResponse.json({ error: "Scene not found" }, { status: 404 });
  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const result = await confirmSceneAsset(scene, {
    key: parsed.data.key,
    contentType: parsed.data.contentType,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.code });
  }
  return NextResponse.json({ asset: result.value }, { status: 201 });
}
