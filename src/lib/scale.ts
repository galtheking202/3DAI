/**
 * Real-world scale math shared by the viewer and the API. Keep this file free
 * of server-only imports so the client can convert units without a round trip.
 */

export const SCALE_UNITS = ["mm", "cm", "m", "in", "ft"] as const;
export type ScaleUnit = (typeof SCALE_UNITS)[number];

export const METERS_PER_UNIT: Record<ScaleUnit, number> = {
  mm: 0.001,
  cm: 0.01,
  m: 1,
  in: 0.0254,
  ft: 0.3048,
};

export type Vec3 = [number, number, number];

export type ScaleCalibration = {
  p1: Vec3;
  p2: Vec3;
  realMeters: number;
  unit: ScaleUnit;
};

export function isScaleUnit(v: unknown): v is ScaleUnit {
  return typeof v === "string" && (SCALE_UNITS as readonly string[]).includes(v);
}

export function toMeters(value: number, unit: ScaleUnit): number {
  return value * METERS_PER_UNIT[unit];
}

export function fromMeters(meters: number, unit: ScaleUnit): number {
  return meters / METERS_PER_UNIT[unit];
}

export function distance3(a: Vec3, b: Vec3): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return Math.hypot(dx, dy, dz);
}

/** metersPerUnit = realDistanceInMeters / rawModelDistance */
export function metersPerUnitFromCalibration(
  p1: Vec3,
  p2: Vec3,
  realDistance: number,
  unit: ScaleUnit,
): number {
  const raw = distance3(p1, p2);
  if (!(raw > 0) || !(realDistance > 0)) {
    throw new Error("Calibration needs two distinct points and a positive length");
  }
  return toMeters(realDistance, unit) / raw;
}

export function measureMeters(
  p1: Vec3,
  p2: Vec3,
  metersPerUnit: number | null,
): number | null {
  if (metersPerUnit == null || !(metersPerUnit > 0)) return null;
  return distance3(p1, p2) * metersPerUnit;
}

export function formatLength(meters: number, unit: ScaleUnit): string {
  const value = fromMeters(meters, unit);
  const digits = unit === "mm" ? 1 : unit === "m" || unit === "ft" ? 3 : 2;
  return `${value.toFixed(digits)} ${unit}`;
}

export function formatDimensions(
  size: Vec3,
  metersPerUnit: number,
  unit: ScaleUnit,
): string {
  return size
    .map((axis) => fromMeters(axis * metersPerUnit, unit).toFixed(unit === "mm" ? 0 : 2))
    .join(" × ") + ` ${unit}`;
}

export function parseCalibration(raw: unknown): ScaleCalibration | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  const p1 = parseVec3(m.p1);
  const p2 = parseVec3(m.p2);
  const realMeters = typeof m.realMeters === "number" ? m.realMeters : Number(m.realMeters);
  if (!p1 || !p2 || !(realMeters > 0) || !isScaleUnit(m.unit)) return null;
  return { p1, p2, realMeters, unit: m.unit };
}

function parseVec3(v: unknown): Vec3 | null {
  if (!Array.isArray(v) || v.length !== 3) return null;
  const nums = v.map((n) => (typeof n === "number" ? n : Number(n)));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return [nums[0]!, nums[1]!, nums[2]!];
}
