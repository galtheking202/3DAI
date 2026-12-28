import { unzipSync } from "fflate";

export type KiriFile = {
  format: "GLB" | "PLY" | "SPZ" | "SPLAT";
  ext: string;
  bytes: Buffer;
};

/** Pull viewable artifacts out of KIRI's result zip (mesh and/or splat). */
export function extractKiriOutputs(zip: Buffer): KiriFile[] {
  const entries = unzipSync(new Uint8Array(zip));
  const names = Object.keys(entries);
  const found: KiriFile[] = [];
  const take = (suffix: string, format: KiriFile["format"], ext: string) => {
    const name = names.find((n) => n.toLowerCase().endsWith(suffix));
    if (name) found.push({ format, ext, bytes: Buffer.from(entries[name]!) });
  };
  take(".spz", "SPZ", "spz");
  take(".ply", "PLY", "ply");
  take(".splat", "SPLAT", "splat");
  take(".glb", "GLB", "glb");
  return found;
}
