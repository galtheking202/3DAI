import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ENGINE_FIDELITY,
  ENGINE_REQUIRES,
  fidelityFor,
  isSelectableGenerator,
  SELECTABLE_GENERATORS,
} from "./names";
import { pickEvenly, atlasGridFor } from "./frames";
import { parseOutputMeta, sparkFileTypeFor, viewerKindFor } from "../outputs";
import { extractKiriOutputs } from "./kiri-zip";
import { zipSync } from "fflate";

describe("engine registry names", () => {
  it("keeps mock as a selectable safe default", () => {
    assert.equal(isSelectableGenerator("mock"), true);
    assert.equal(ENGINE_REQUIRES.mock, null);
    assert.equal(ENGINE_FIDELITY.mock, "placeholder");
  });

  it("lists the comparison engines", () => {
    for (const id of ["splat", "kiri", "atlas", "fal", "tripo", "meshy"]) {
      assert.equal(isSelectableGenerator(id), true);
    }
    assert.equal(SELECTABLE_GENERATORS.includes("fal"), true);
  });

  it("flags generative engines as AI previews", () => {
    assert.equal(fidelityFor("fal"), "generative");
    assert.equal(fidelityFor("tripo"), "generative");
    assert.equal(fidelityFor("meshy"), "generative");
    assert.equal(fidelityFor("splat"), "reconstruction");
    assert.equal(fidelityFor("kiri"), "reconstruction");
    assert.equal(fidelityFor("atlas"), "hybrid");
  });
});

describe("frame helpers", () => {
  it("picks evenly spaced items", () => {
    assert.deepEqual(pickEvenly([1, 2, 3, 4, 5], 3), [1, 3, 5]);
    assert.deepEqual(pickEvenly([1, 2], 8), [1, 2]);
  });

  it("maps aspect ratios onto Atlas grids", () => {
    assert.deepEqual(atlasGridFor(1920, 1080), [1280, 720]);
    assert.deepEqual(atlasGridFor(1080, 1920), [720, 1280]);
    assert.deepEqual(atlasGridFor(1600, 1200), [960, 720]);
  });
});

describe("output formats", () => {
  it("routes PLY and SPZ through Spark", () => {
    assert.equal(viewerKindFor("PLY"), "splat");
    assert.equal(viewerKindFor("SPZ"), "splat");
    assert.equal(viewerKindFor("GLB"), "mesh");
    assert.equal(sparkFileTypeFor("PLY"), "ply");
    assert.equal(sparkFileTypeFor("SPZ"), "spz");
  });

  it("parses comparison metadata", () => {
    const parsed = parseOutputMeta({
      bytes: 1200,
      generator: "fal",
      fidelity: "generative",
      runtimeMs: 4500,
    });
    assert.equal(parsed.bytes, 1200);
    assert.equal(parsed.generator, "fal");
    assert.equal(parsed.fidelity, "generative");
    assert.equal(parsed.runtimeMs, 4500);
  });

  it("parses sharpen revision metadata", () => {
    const parsed = parseOutputMeta({
      refine: true,
      revision: 2,
      warning: "Only 3 of 10 new frames aligned.",
    });
    assert.equal(parsed.refine, true);
    assert.equal(parsed.revision, 2);
    assert.equal(parsed.warning, "Only 3 of 10 new frames aligned.");
  });
});

describe("KIRI zip extraction", () => {
  it("pulls splat and mesh files out of a result zip", () => {
    const zip = zipSync({
      "model.ply": new Uint8Array([1, 2, 3]),
      "mesh.glb": new Uint8Array([4, 5]),
      "readme.txt": new Uint8Array([6]),
    });
    const files = extractKiriOutputs(Buffer.from(zip));
    assert.deepEqual(
      files.map((f) => f.format),
      ["PLY", "GLB"],
    );
  });
});
