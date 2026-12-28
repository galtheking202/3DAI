/**
 * Minimal glTF 2.0 binaries used by {@link MockGenerator}. The first run is a
 * blue triangle; a sharpen pass writes a green one so before/after is obvious.
 */

function glbWithColor(rgb: [number, number, number]): string {
  const json = {
    asset: { version: "2.0", generator: "3DAI MockGenerator sample" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: "sample" }],
    meshes: [
      {
        name: "sample",
        primitives: [{ attributes: { POSITION: 0 }, mode: 4, material: 0 }],
      },
    ],
    materials: [
      {
        name: "sample",
        pbrMetallicRoughness: {
          baseColorFactor: [...rgb, 1],
          metallicFactor: 0.1,
          roughnessFactor: 0.45,
        },
        doubleSided: true,
      },
    ],
    buffers: [{ byteLength: 36 }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [1, 1, 0],
      },
    ],
  };
  const jsonBuf = Buffer.from(JSON.stringify(json), "utf8");
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  const jsonChunk = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
  const bin = Buffer.alloc(36);
  bin.writeFloatLE(0, 0);
  bin.writeFloatLE(0, 4);
  bin.writeFloatLE(0, 8);
  bin.writeFloatLE(1, 12);
  bin.writeFloatLE(0, 16);
  bin.writeFloatLE(0, 20);
  bin.writeFloatLE(0, 24);
  bin.writeFloatLE(1, 28);
  bin.writeFloatLE(0, 32);
  const total = 12 + 8 + jsonChunk.length + 8 + bin.length;
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonChunk.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonChunk.copy(out, 20);
  const binHeader = 20 + jsonChunk.length;
  out.writeUInt32LE(bin.length, binHeader);
  out.writeUInt32LE(0x004e4942, binHeader + 4);
  bin.copy(out, binHeader + 8);
  return out.toString("base64");
}

export const SAMPLE_GLB_BASE64 = glbWithColor([0.12, 0.38, 0.82]);
export const SHARPENED_GLB_BASE64 = glbWithColor([0.15, 0.62, 0.32]);

/** The decoded sample as bytes. */
export function sampleGlb(): Buffer {
  return Buffer.from(SAMPLE_GLB_BASE64, "base64");
}

export function sharpenedGlb(): Buffer {
  return Buffer.from(SHARPENED_GLB_BASE64, "base64");
}
