/**
 * Output-format metadata shared by the server (scene page) and the client
 * viewer. Keep this file free of server-only imports.
 */
import type { OutputFormat } from "@prisma/client";
import {
  FIDELITY_LABEL,
  GENERATOR_LABEL,
  isSelectableGenerator,
  type EngineFidelity,
} from "@/lib/generator/names";

/** Which renderer an output needs. `mesh` = glTF, `splat` = Gaussian splat. */
export type ViewerKind = "mesh" | "splat";

export const OUTPUT_LABEL: Record<OutputFormat, string> = {
  GLB: "glTF mesh",
  SPLAT: "Splat",
  SPZ: "Splat (SPZ)",
  SOG: "Splat (SOG)",
  PLY: "Splat (PLY)",
};

const VIEWER_KIND: Record<OutputFormat, ViewerKind> = {
  GLB: "mesh",
  SPLAT: "splat",
  SPZ: "splat",
  SOG: "splat",
  PLY: "splat",
};

export function viewerKindFor(format: OutputFormat): ViewerKind {
  return VIEWER_KIND[format];
}

/**
 * Spark's own file-type tag for a splat format. Spark calls the SOG family
 * "pcsogs"; ours is the zipped bundle. Meshes are not Spark's concern.
 */
const SPARK_FILE_TYPE: Partial<Record<OutputFormat, string>> = {
  SPLAT: "splat",
  SPZ: "spz",
  SOG: "pcsogszip",
  PLY: "ply",
};

export function sparkFileTypeFor(format: OutputFormat): string | undefined {
  return SPARK_FILE_TYPE[format];
}

/** File extension used for storage keys and downloads. */
export const OUTPUT_EXT: Record<OutputFormat, string> = {
  GLB: "glb",
  SPLAT: "splat",
  SPZ: "spz",
  SOG: "sog",
  PLY: "ply",
};

export const OUTPUT_MIME: Record<OutputFormat, string> = {
  GLB: "model/gltf-binary",
  SPLAT: "application/octet-stream",
  SPZ: "application/octet-stream",
  SOG: "application/octet-stream",
  PLY: "application/octet-stream",
};

export type ParsedOutputMeta = {
  bytes: number | null;
  generator: string | null;
  fidelity: EngineFidelity | null;
  runtimeMs: number | null;
  refine: boolean;
  revision: number | null;
  warning: string | null;
};

/** Pull viewer-facing fields out of SceneOutput.meta. */
export function parseOutputMeta(meta: unknown): ParsedOutputMeta {
  if (!meta || typeof meta !== "object") {
    return {
      bytes: null,
      generator: null,
      fidelity: null,
      runtimeMs: null,
      refine: false,
      revision: null,
      warning: null,
    };
  }
  const m = meta as Record<string, unknown>;
  const fidelity =
    m.fidelity === "placeholder" ||
    m.fidelity === "reconstruction" ||
    m.fidelity === "hybrid" ||
    m.fidelity === "generative"
      ? m.fidelity
      : null;
  return {
    bytes: typeof m.bytes === "number" ? m.bytes : Number(m.bytes) || null,
    generator: typeof m.generator === "string" ? m.generator : null,
    fidelity,
    runtimeMs:
      typeof m.runtimeMs === "number"
        ? m.runtimeMs
        : Number(m.runtimeMs) || null,
    refine: m.refine === true,
    revision: typeof m.revision === "number" ? m.revision : null,
    warning: typeof m.warning === "string" ? m.warning : null,
  };
}

export function outputCaption(opts: {
  format: OutputFormat;
  generator: string | null;
  fidelity: EngineFidelity | null;
  runtimeMs: number | null;
  createdAt?: string | null;
}): string {
  const parts = [OUTPUT_LABEL[opts.format]];
  if (opts.generator && isSelectableGenerator(opts.generator)) {
    parts.push(GENERATOR_LABEL[opts.generator].split(" — ")[0]!);
  } else if (opts.generator) {
    parts.push(opts.generator);
  }
  if (opts.fidelity) parts.push(FIDELITY_LABEL[opts.fidelity]);
  if (opts.runtimeMs && opts.runtimeMs > 0) {
    const sec = Math.round(opts.runtimeMs / 1000);
    parts.push(sec < 60 ? `${sec}s` : `${Math.round(sec / 60)} min`);
  }
  if (opts.createdAt) {
    const d = new Date(opts.createdAt);
    if (!Number.isNaN(d.getTime())) {
      parts.push(
        d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      );
    }
  }
  return parts.join(" · ");
}

/** One viewable artifact, as handed from the scene page to the viewer. */
export type ViewableOutput = {
  id: string;
  format: OutputFormat;
  /** Short-lived presigned GET URL. */
  url: string;
  /** Bytes, when storage reported a size — drives the load progress bar. */
  sizeBytes: number | null;
  generator?: string | null;
  fidelity?: EngineFidelity | null;
  runtimeMs?: number | null;
  createdAt?: string | null;
  refine?: boolean;
  revision?: number | null;
  warning?: string | null;
};

export function toViewableOutput(row: {
  id: string;
  format: OutputFormat;
  url: string;
  meta: unknown;
  createdAt?: Date | string | null;
}): ViewableOutput {
  const parsed = parseOutputMeta(row.meta);
  return {
    id: row.id,
    format: row.format,
    url: row.url,
    sizeBytes: parsed.bytes,
    generator: parsed.generator,
    fidelity: parsed.fidelity,
    runtimeMs: parsed.runtimeMs,
    createdAt:
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : (row.createdAt ?? null),
    refine: parsed.refine,
    revision: parsed.revision,
    warning: parsed.warning,
  };
}
