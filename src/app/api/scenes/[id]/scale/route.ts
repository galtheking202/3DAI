import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { getOwnedScene } from "@/lib/scenes";
import { SCALE_UNITS } from "@/lib/scale";
import { scaleStateFromScene, updateSceneScale } from "@/lib/scale-scene";

export const runtime = "nodejs";

const vec3 = z.tuple([z.number(), z.number(), z.number()]);

const patchSchema = z.union([
  z.object({ clear: z.literal(true) }),
  z.object({
    p1: vec3,
    p2: vec3,
    realDistance: z.number().positive(),
    unit: z.enum(SCALE_UNITS),
  }),
]);

/** Current calibration for the owner. Share pages read the scene row directly. */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const { user, scene } = await getOwnedScene(id);
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  if (!scene) return NextResponse.json({ error: "Scene not found" }, { status: 404 });
  return NextResponse.json(scaleStateFromScene(scene));
}

/** Save, update, or clear the scene's real-world scale. Owner only. */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const result = await updateSceneScale(id, user.id, parsed.data);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.code });
  }
  return NextResponse.json(result.value);
}
