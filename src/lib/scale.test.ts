import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  distance3,
  formatLength,
  fromMeters,
  measureMeters,
  metersPerUnitFromCalibration,
  toMeters,
} from "./scale";

describe("scale math", () => {
  it("converts units to metres and back", () => {
    assert.equal(toMeters(10, "cm"), 0.1);
    assert.equal(toMeters(2, "in"), 0.0508);
    assert.equal(fromMeters(0.3048, "ft"), 1);
  });

  it("calibrates metersPerUnit from a known real length", () => {
    const p1: [number, number, number] = [0, 0, 0];
    const p2: [number, number, number] = [2, 0, 0];
    const metersPerUnit = metersPerUnitFromCalibration(p1, p2, 50, "cm");
    assert.equal(metersPerUnit, 0.25);
    assert.equal(measureMeters(p1, p2, metersPerUnit), 0.5);
  });

  it("round-trips the calibration pair", () => {
    const p1: [number, number, number] = [1, 2, 3];
    const p2: [number, number, number] = [1, 2, 5];
    const metersPerUnit = metersPerUnitFromCalibration(p1, p2, 1.2, "m");
    const measured = measureMeters(p1, p2, metersPerUnit)!;
    assert.ok(Math.abs(measured - 1.2) < 1e-9);
    assert.equal(formatLength(measured, "m"), "1.200 m");
  });

  it("measures a second pair after calibration", () => {
    const a: [number, number, number] = [0, 0, 0];
    const b: [number, number, number] = [4, 0, 0];
    const metersPerUnit = metersPerUnitFromCalibration(a, b, 80, "cm");
    const c: [number, number, number] = [0, 0, 0];
    const d: [number, number, number] = [0, 2, 0];
    assert.equal(distance3(c, d), 2);
    assert.equal(measureMeters(c, d, metersPerUnit), 0.4);
    assert.equal(formatLength(0.4, "cm"), "40.00 cm");
  });
});
