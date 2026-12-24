import { env } from "@/lib/env";
import { MockGenerator } from "./mock";
import { AtlasGenerator } from "./atlas";
import { MeshyGenerator } from "./meshy";
import { KiriGenerator } from "./kiri";
import { FalGenerator } from "./fal";
import { TripoGenerator } from "./tripo";
import { SplatGenerator } from "./splat";
import { isSelectableGenerator, type SelectableGenerator } from "./names";
import type { Generator3D } from "./types";

export type {
  Generator3D,
  GeneratorAsset,
  GeneratorContext,
  GeneratorInput,
  GeneratorOutput,
} from "./types";
export { PermanentError, isPermanentError } from "./types";
export {
  SELECTABLE_GENERATORS,
  GENERATOR_LABEL,
  isSelectableGenerator,
  type SelectableGenerator,
} from "./names";
export { listEngines, engineConfigured, type EngineInfo } from "./registry";

const cache = new Map<string, Generator3D>();

function build(name: SelectableGenerator): Generator3D {
  switch (name) {
    case "atlas":
      return new AtlasGenerator();
    case "meshy":
      return new MeshyGenerator();
    case "kiri":
      return new KiriGenerator();
    case "fal":
      return new FalGenerator();
    case "tripo":
      return new TripoGenerator();
    case "splat":
      return new SplatGenerator();
    default:
      return new MockGenerator();
  }
}

/**
 * The generator for `name`, or the `GENERATOR` env default when `name` is
 * missing or unknown. Unknown names fall back to mock so a stale scene row
 * never breaks a deploy. Instances are stateless, so they're memoized per
 * name for the life of the process.
 */
export function getGenerator(name?: string | null): Generator3D {
  const key: SelectableGenerator = isSelectableGenerator(name)
    ? name
    : isSelectableGenerator(env.GENERATOR)
      ? env.GENERATOR
      : "mock";
  let g = cache.get(key);
  if (!g) {
    g = build(key);
    cache.set(key, g);
  }
  return g;
}
