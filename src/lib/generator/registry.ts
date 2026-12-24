/**
 * Server-side engine registry: which providers exist and whether the current
 * process has the env they need. Client components must not import this —
 * they get the same list as props from the scene page.
 */
import { env } from "@/lib/env";
import {
  ENGINE_FIDELITY,
  ENGINE_HINT,
  ENGINE_REQUIRES,
  GENERATOR_LABEL,
  SELECTABLE_GENERATORS,
  type EngineInfo,
  type SelectableGenerator,
} from "./names";

export type { EngineInfo };

function has(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/** True when this process can actually run `id` (key / worker URL present). */
export function engineConfigured(id: SelectableGenerator): boolean {
  switch (id) {
    case "mock":
      return true;
    case "meshy":
      return has(env.MESHY_API_KEY);
    case "kiri":
      return has(env.KIRI_API_KEY);
    case "fal":
      return has(env.FAL_KEY);
    case "tripo":
      return has(env.TRIPO_API_KEY);
    case "atlas":
      return has(env.ATLAS_API_KEY);
    case "splat":
      return has(env.SPLAT_WORKER_URL);
  }
}

/** Snapshot for the generate panel: every engine, configured or not. */
export function listEngines(): EngineInfo[] {
  return SELECTABLE_GENERATORS.map((id) => ({
    id,
    label: GENERATOR_LABEL[id],
    hint: ENGINE_HINT[id],
    fidelity: ENGINE_FIDELITY[id],
    configured: engineConfigured(id),
    requires: ENGINE_REQUIRES[id],
  }));
}
