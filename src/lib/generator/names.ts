/**
 * Engine identifiers, kept in a dependency-free module so client components and
 * route handlers can import the list and validator without pulling in the
 * generator classes (and their aws-sdk / fflate weight).
 */

/** Engines a user can pick in the UI. */
export const SELECTABLE_GENERATORS = [
  "mock",
  "splat",
  "kiri",
  "atlas",
  "fal",
  "tripo",
  "meshy",
] as const;

export type SelectableGenerator = (typeof SELECTABLE_GENERATORS)[number];

export function isSelectableGenerator(v: unknown): v is SelectableGenerator {
  return (
    typeof v === "string" &&
    (SELECTABLE_GENERATORS as readonly string[]).includes(v)
  );
}

/** How faithfully an engine's output tracks the real capture. */
export type EngineFidelity =
  | "placeholder"
  | "reconstruction"
  | "hybrid"
  | "generative";

export const ENGINE_FIDELITY: Record<SelectableGenerator, EngineFidelity> = {
  mock: "placeholder",
  splat: "reconstruction",
  kiri: "reconstruction",
  atlas: "hybrid",
  fal: "generative",
  tripo: "generative",
  meshy: "generative",
};

/** Env var that must be set before the engine can run. `null` = always available. */
export const ENGINE_REQUIRES: Record<SelectableGenerator, string | null> = {
  mock: null,
  splat: "SPLAT_WORKER_URL",
  kiri: "KIRI_API_KEY",
  atlas: "ATLAS_API_KEY",
  fal: "FAL_KEY",
  tripo: "TRIPO_API_KEY",
  meshy: "MESHY_API_KEY",
};

/** Short labels for the picker. */
export const GENERATOR_LABEL: Record<SelectableGenerator, string> = {
  mock: "Mock — bundled sample (testing)",
  splat: "Splat worker — COLMAP + gsplat (vehicles / objects)",
  kiri: "KIRI — photogrammetry / 3DGS",
  atlas: "Atlas — indoor spaces (World Labs)",
  fal: "TRELLIS.2 — AI preview from 1 photo",
  tripo: "Tripo H3.5 — AI preview from photos",
  meshy: "Meshy — fast, generative (objects)",
};

export const ENGINE_HINT: Record<SelectableGenerator, string> = {
  mock: "Returns a bundled sample, not a reconstruction of your upload.",
  splat:
    "Faithful multi-view reconstruction on a GPU worker. Best for a vehicle or object walk-around.",
  kiri: "Managed reconstruction from a walkthrough video or 20+ photos.",
  atlas:
    "Indoor house / apartment pipeline. Extracts up to 64 frames, then reconstructs splats.",
  fal: "AI-generated preview from a single photo. Unseen sides are invented.",
  tripo:
    "AI-generated preview from 1–4 photos. Unseen sides are invented; not a measurement.",
  meshy: "Generates a mesh from up to 4 photos — fast, best for single objects.",
};

export const FIDELITY_LABEL: Record<EngineFidelity, string> = {
  placeholder: "Placeholder sample",
  reconstruction: "Measured reconstruction",
  hybrid: "Hybrid reconstruction (may fill gaps)",
  generative: "AI-generated preview",
};

export function fidelityFor(name: string): EngineFidelity {
  return isSelectableGenerator(name) ? ENGINE_FIDELITY[name] : "placeholder";
}

/** Engine row handed from the scene page to the generate panel. */
export type EngineInfo = {
  id: SelectableGenerator;
  label: string;
  hint: string;
  fidelity: EngineFidelity;
  configured: boolean;
  requires: string | null;
};
