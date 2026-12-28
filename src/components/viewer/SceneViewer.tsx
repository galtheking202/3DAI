"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useState } from "react";
import CopyShareLink from "@/components/CopyShareLink";
import {
  OUTPUT_LABEL,
  outputCaption,
  sparkFileTypeFor,
  viewerKindFor,
  type ViewableOutput,
} from "@/lib/outputs";
import { FIDELITY_LABEL } from "@/lib/generator/names";
import {
  SCALE_UNITS,
  distance3,
  formatDimensions,
  formatLength,
  fromMeters,
  measureMeters,
  metersPerUnitFromCalibration,
  type ScaleCalibration,
  type ScaleUnit,
  type Vec3,
} from "@/lib/scale";

// Three.js and Spark are large and only needed once a scene is READY, so they
// stay out of the dashboard bundle and off the server render entirely.
const MeshCanvas = dynamic(() => import("./MeshCanvas"), { ssr: false });
const SplatCanvas = dynamic(() => import("./SplatCanvas"), { ssr: false });

type LoadState =
  | { phase: "loading"; progress: number }
  | { phase: "ready" }
  | { phase: "error"; message: string };

export default function SceneViewer({
  sceneId,
  outputs,
  allowDownload = true,
  fill = false,
  share = null,
  sceneKind = "OBJECT",
  metersPerUnit = null,
  scaleCalibration = null,
  canCalibrate = false,
}: {
  sceneId: string;
  outputs: ViewableOutput[];
  /**
   * Off for share-link visitors: they are being shown an item, not handed the
   * asset. The model still reaches their browser to be rendered at all, so this
   * removes the obvious affordance rather than protecting the bytes.
   */
  allowDownload?: boolean;
  /**
   * Fill the parent flex column instead of a fixed aspect ratio — the share
   * page uses this so the whole view fits one screen with nothing to scroll.
   */
  fill?: boolean;
  /** Owner-only "copy link" control shown below the model. Omit for share-link visitors. */
  share?: { initialUrl: string | null } | null;
  sceneKind?: string;
  metersPerUnit?: number | null;
  scaleCalibration?: ScaleCalibration | null;
  /** Owner can apply / clear scale. Share viewers can still measure. */
  canCalibrate?: boolean;
}) {
  const [activeId, setActiveId] = useState(outputs[0]?.id ?? "");
  const [compareId, setCompareId] = useState<string | null>(null);
  const [state, setState] = useState<LoadState>({ phase: "loading", progress: 0 });
  const [compareState, setCompareState] = useState<LoadState>({
    phase: "loading",
    progress: 0,
  });
  const [resetSignal, setResetSignal] = useState(0);
  const indoor = sceneKind === "APARTMENT";
  const [navigation, setNavigation] = useState<"orbit" | "walk">(
    indoor ? "walk" : "orbit",
  );
  const [measureOn, setMeasureOn] = useState(false);
  const [p1, setP1] = useState<Vec3 | null>(scaleCalibration?.p1 ?? null);
  const [p2, setP2] = useState<Vec3 | null>(scaleCalibration?.p2 ?? null);
  const [hint, setHint] = useState<string | null>(null);
  const [unit, setUnit] = useState<ScaleUnit>(scaleCalibration?.unit ?? "cm");
  const [realInput, setRealInput] = useState(
    scaleCalibration
      ? String(fromMeters(scaleCalibration.realMeters, scaleCalibration.unit))
      : "",
  );
  const [scale, setScale] = useState<number | null>(metersPerUnit);
  const [bounds, setBounds] = useState<Vec3 | null>(null);
  const [saving, setSaving] = useState(false);

  const active = useMemo(
    () => outputs.find((o) => o.id === activeId) ?? outputs[0],
    [outputs, activeId],
  );
  const compare = useMemo(
    () => (compareId ? outputs.find((o) => o.id === compareId) : null),
    [outputs, compareId],
  );

  const onProgress = useCallback((progress: number) => {
    setState((s) => (s.phase === "loading" ? { phase: "loading", progress } : s));
  }, []);
  const onReady = useCallback(() => setState({ phase: "ready" }), []);
  const onError = useCallback(
    (message: string) => setState({ phase: "error", message }),
    [],
  );

  const select = useCallback((id: string) => {
    setActiveId(id);
    setState({ phase: "loading", progress: 0 });
  }, []);

  // After a sharpen pass the server refresh hands us a new newest output.
  // Keep the viewer on that revision instead of the stale first-mount id.
  const newestId = outputs[0]?.id ?? "";
  useEffect(() => {
    if (newestId) {
      setActiveId(newestId);
      setState({ phase: "loading", progress: 0 });
    }
  }, [newestId]);

  if (!active) return null;

  const comparing = Boolean(compare && compare.id !== active.id);
  const refined = outputs.find((o) => o.refine);
  const previous = refined
    ? outputs.find((o) => o.id !== refined.id)
    : null;

  return (
    <section
      className={
        fill
          ? "mt-4 flex min-h-0 flex-1 flex-col"
          : "mt-10 border-t border-neutral-200 pt-6 dark:border-neutral-800"
      }
    >
      <div className="flex shrink-0 items-baseline justify-between gap-4">
        <h2 className="text-sm font-medium uppercase tracking-widest text-neutral-500">
          3D view
        </h2>
        <div className="flex items-center gap-3 text-xs">
          {indoor ? (
            <button
              type="button"
              onClick={() =>
                setNavigation((n) => (n === "walk" ? "orbit" : "walk"))
              }
              className="text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-200"
            >
              {navigation === "walk" ? "Orbit view" : "Walk view"}
            </button>
          ) : null}
          {refined && previous ? (
            <>
              <button
                type="button"
                onClick={() => select(previous.id)}
                className={
                  active.id === previous.id
                    ? "font-medium text-neutral-900 dark:text-neutral-100"
                    : "text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-200"
                }
              >
                Before
              </button>
              <button
                type="button"
                onClick={() => select(refined.id)}
                className={
                  active.id === refined.id
                    ? "font-medium text-neutral-900 dark:text-neutral-100"
                    : "text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-200"
                }
              >
                After
              </button>
            </>
          ) : null}
          {outputs.length > 1 ? (
            <button
              type="button"
              onClick={() => {
                if (comparing) {
                  setCompareId(null);
                  return;
                }
                const other = outputs.find((o) => o.id !== active.id);
                if (other) {
                  setCompareId(other.id);
                  setCompareState({ phase: "loading", progress: 0 });
                }
              }}
              className="text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-200"
            >
              {comparing ? "Single view" : "Compare"}
            </button>
          ) : null}
          {state.phase === "ready" ? (
            <button
              type="button"
              onClick={() => setMeasureOn((v) => !v)}
              className={
                measureOn
                  ? "font-medium text-neutral-900 dark:text-neutral-100"
                  : "text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-200"
              }
            >
              Measure / Set Scale
            </button>
          ) : null}
          {state.phase === "ready" ? (
            <button
              type="button"
              onClick={() => setResetSignal((n) => n + 1)}
              className="text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-200"
            >
              Reset view
            </button>
          ) : null}
          {allowDownload ? (
            <a
              href={`/api/scenes/${sceneId}/outputs/${active.id}`}
              aria-label="Download"
              title="Download"
              className="text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-200"
            >
              ⬇️
            </a>
          ) : null}
        </div>
      </div>

      {outputs.length > 1 ? (
        <div className="mt-3 flex shrink-0 flex-wrap gap-2">
          {outputs.map((o) => (
            <button
              key={o.id}
              type="button"
              onClick={() => select(o.id)}
              className={`rounded-full border px-3 py-1 text-xs transition-colors ${
                o.id === active.id
                  ? "border-neutral-900 bg-neutral-900 text-white dark:border-neutral-100 dark:bg-neutral-100 dark:text-neutral-900"
                  : "border-neutral-300 text-neutral-600 hover:border-neutral-500 dark:border-neutral-700 dark:text-neutral-400"
              }`}
            >
              {outputCaption({
                format: o.format,
                generator: o.generator ?? null,
                fidelity: o.fidelity ?? null,
                runtimeMs: o.runtimeMs ?? null,
                createdAt: o.createdAt,
              })}
            </button>
          ))}
        </div>
      ) : null}

      {comparing ? (
        <label className="mt-2 block text-xs text-neutral-500">
          Compare with
          <select
            value={compare!.id}
            onChange={(e) => {
              setCompareId(e.target.value);
              setCompareState({ phase: "loading", progress: 0 });
            }}
            className="mt-1 block w-full max-w-md rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-sm text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
          >
            {outputs
              .filter((o) => o.id !== active.id)
              .map((o) => (
                <option key={o.id} value={o.id}>
                  {outputCaption({
                    format: o.format,
                    generator: o.generator ?? null,
                    fidelity: o.fidelity ?? null,
                    runtimeMs: o.runtimeMs ?? null,
                    createdAt: o.createdAt,
                  })}
                </option>
              ))}
          </select>
        </label>
      ) : null}

      <div
        className={
          comparing
            ? "mt-3 grid min-h-0 flex-1 grid-cols-1 gap-3 md:grid-cols-2"
            : "mt-3 min-h-0 flex-1"
        }
      >
        <ViewerPane
          output={active}
          fill={fill}
          comparing={comparing}
          navigation={navigation}
          resetSignal={resetSignal}
          state={state}
          onProgress={onProgress}
          onReady={onReady}
          onError={onError}
          measureMode={measureOn && !comparing}
          measurePoints={{ p1, p2 }}
          measureLabel={measureLabel(p1, p2, scale, unit)}
          onMeasurePick={(point) => {
            if (!point) {
              setHint("Click on the object");
              return;
            }
            setHint(null);
            if (!p1 || (p1 && p2)) {
              setP1(point);
              setP2(null);
              return;
            }
            setP2(point);
          }}
          onBounds={setBounds}
        />
        {comparing && compare ? (
          <ViewerPane
            output={compare}
            fill={fill}
            comparing
            navigation={navigation}
            resetSignal={resetSignal}
            state={compareState}
            onProgress={(progress) =>
              setCompareState((s) =>
                s.phase === "loading" ? { phase: "loading", progress } : s,
              )
            }
            onReady={() => setCompareState({ phase: "ready" })}
            onError={(message) => setCompareState({ phase: "error", message })}
          />
        ) : null}
      </div>

      {measureOn ? (
        <MeasureBar
          p1={p1}
          p2={p2}
          hint={hint}
          unit={unit}
          setUnit={setUnit}
          realInput={realInput}
          setRealInput={setRealInput}
          scale={scale}
          bounds={bounds}
          canCalibrate={canCalibrate}
          saving={saving}
          onClear={() => {
            setP1(null);
            setP2(null);
            setHint(null);
          }}
          onApply={async () => {
            if (!p1 || !p2) return;
            const realDistance = Number(realInput);
            if (!(realDistance > 0)) {
              setHint("Enter the real-life distance between the two points");
              return;
            }
            setSaving(true);
            try {
              setScale(metersPerUnitFromCalibration(p1, p2, realDistance, unit));
              const res = await fetch(`/api/scenes/${sceneId}/scale`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ p1, p2, realDistance, unit }),
              });
              const body = (await res.json().catch(() => null)) as
                | { metersPerUnit?: number; error?: string }
                | null;
              if (!res.ok) {
                setHint(body?.error ?? "Could not save scale");
                return;
              }
              setScale(body?.metersPerUnit ?? null);
              setHint(null);
            } finally {
              setSaving(false);
            }
          }}
          onResetScale={async () => {
            setSaving(true);
            try {
              const res = await fetch(`/api/scenes/${sceneId}/scale`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ clear: true }),
              });
              if (res.ok) setScale(null);
            } finally {
              setSaving(false);
            }
          }}
        />
      ) : null}

      <p className="mt-2 shrink-0 text-xs text-neutral-400">
        {measureOn
          ? "Click two points on the object · drag to orbit"
          : navigation === "walk"
            ? "Drag to look · WASD or arrows to move"
            : "Drag to orbit · scroll or pinch to zoom · two fingers or right-drag to pan"}
      </p>

      {share ? (
        <div className="mt-3 shrink-0">
          <CopyShareLink sceneId={sceneId} initialUrl={share.initialUrl} showLink />
        </div>
      ) : null}
    </section>
  );
}

function ViewerPane({
  output,
  fill,
  comparing,
  navigation,
  resetSignal,
  state,
  onProgress,
  onReady,
  onError,
  measureMode = false,
  measurePoints = null,
  measureLabel = null,
  onMeasurePick,
  onBounds,
}: {
  output: ViewableOutput;
  fill: boolean;
  comparing: boolean;
  navigation: "orbit" | "walk";
  resetSignal: number;
  state: LoadState;
  onProgress: (fraction: number) => void;
  onReady: () => void;
  onError: (message: string) => void;
  measureMode?: boolean;
  measurePoints?: { p1: Vec3 | null; p2: Vec3 | null } | null;
  measureLabel?: string | null;
  onMeasurePick?: (point: Vec3 | null) => void;
  onBounds?: (size: Vec3) => void;
}) {
  const kind = viewerKindFor(output.format);
  const canvasKey = `${output.id}:${navigation}`;
  const preview = output.fidelity === "generative";

  return (
    <div className="flex min-h-0 flex-col">
      {comparing ? (
        <p className="mb-1 truncate text-xs text-neutral-500">
          {outputCaption({
            format: output.format,
            generator: output.generator ?? null,
            fidelity: output.fidelity ?? null,
            runtimeMs: output.runtimeMs ?? null,
            createdAt: output.createdAt,
          })}
        </p>
      ) : null}
      {preview ? (
        <p className="mb-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          {FIDELITY_LABEL.generative}: unseen sides are invented and may differ
          from the actual item.
        </p>
      ) : output.fidelity === "hybrid" ? (
        <p className="mb-2 rounded-md border border-neutral-300 bg-neutral-50 px-3 py-2 text-xs text-neutral-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">
          3D visualization, not a measurement. Uncaptured areas may be filled in.
        </p>
      ) : null}
      <div
        className={
          fill
            ? "relative w-full min-h-0 flex-1 overflow-hidden rounded-lg border border-neutral-200 bg-neutral-100 dark:border-neutral-800 dark:bg-neutral-900"
            : "relative aspect-[4/3] w-full overflow-hidden rounded-lg border border-neutral-200 bg-neutral-100 sm:aspect-video dark:border-neutral-800 dark:bg-neutral-900"
        }
      >
        {kind === "mesh" ? (
          <MeshCanvas
            key={canvasKey}
            url={output.url}
            sizeBytes={output.sizeBytes}
            onProgress={onProgress}
            onReady={onReady}
            onError={onError}
            resetSignal={resetSignal}
            navigation={navigation}
            measureMode={measureMode}
            measurePoints={measurePoints}
            measureLabel={measureLabel}
            onMeasurePick={onMeasurePick}
            onBounds={onBounds}
          />
        ) : (
          <SplatCanvas
            key={canvasKey}
            url={output.url}
            fileType={sparkFileTypeFor(output.format)}
            sizeBytes={output.sizeBytes}
            onProgress={onProgress}
            onReady={onReady}
            onError={onError}
            resetSignal={resetSignal}
            navigation={navigation}
            measureMode={measureMode}
            measurePoints={measurePoints}
            measureLabel={measureLabel}
            onMeasurePick={onMeasurePick}
            onBounds={onBounds}
          />
        )}

        {state.phase === "loading" ? (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 bg-neutral-100/80 backdrop-blur-sm dark:bg-neutral-900/80">
            <div className="h-1 w-40 overflow-hidden rounded-full bg-neutral-300 dark:bg-neutral-700">
              <div
                className="h-full bg-neutral-900 transition-[width] duration-150 dark:bg-neutral-100"
                style={{ width: `${Math.round(state.progress * 100)}%` }}
              />
            </div>
            <p className="text-xs text-neutral-500">
              {state.progress > 0
                ? `Loading ${OUTPUT_LABEL[output.format]} — ${Math.round(state.progress * 100)}%`
                : `Loading ${OUTPUT_LABEL[output.format]}…`}
            </p>
          </div>
        ) : null}

        {state.phase === "error" ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center">
            <p className="text-sm font-medium text-red-700 dark:text-red-400">
              Could not display this output
            </p>
            <p className="text-xs text-neutral-500">{state.message}</p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function measureLabel(
  p1: Vec3 | null,
  p2: Vec3 | null,
  scale: number | null,
  unit: ScaleUnit,
): string | null {
  if (!p1 || !p2) return null;
  const meters = measureMeters(p1, p2, scale);
  if (meters != null) return formatLength(meters, unit);
  return `${distance3(p1, p2).toFixed(3)} u`;
}

function MeasureBar({
  p1,
  p2,
  hint,
  unit,
  setUnit,
  realInput,
  setRealInput,
  scale,
  bounds,
  canCalibrate,
  saving,
  onClear,
  onApply,
  onResetScale,
}: {
  p1: Vec3 | null;
  p2: Vec3 | null;
  hint: string | null;
  unit: ScaleUnit;
  setUnit: (unit: ScaleUnit) => void;
  realInput: string;
  setRealInput: (v: string) => void;
  scale: number | null;
  bounds: Vec3 | null;
  canCalibrate: boolean;
  saving: boolean;
  onClear: () => void;
  onApply: () => void;
  onResetScale: () => void;
}) {
  const raw = p1 && p2 ? distance3(p1, p2) : null;
  const meters = p1 && p2 ? measureMeters(p1, p2, scale) : null;
  return (
    <div className="mt-3 rounded-md border border-neutral-200 px-3 py-2 text-xs dark:border-neutral-800">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-neutral-500">
          {!p1
            ? "Click the first point on the object"
            : !p2
              ? "Click the second point"
              : meters != null
                ? formatLength(meters, unit)
                : `${raw!.toFixed(3)} model units`}
        </span>
        <label className="ml-auto flex items-center gap-1 text-neutral-500">
          Unit
          <select
            value={unit}
            onChange={(e) => setUnit(e.target.value as ScaleUnit)}
            className="rounded border border-neutral-300 bg-white px-1 py-0.5 text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
          >
            {SCALE_UNITS.map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={onClear}
          className="text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-200"
        >
          Clear
        </button>
      </div>
      {hint ? <p className="mt-1 text-amber-700 dark:text-amber-300">{hint}</p> : null}
      {canCalibrate && p1 && p2 ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input
            type="number"
            min="0"
            step="any"
            value={realInput}
            onChange={(e) => setRealInput(e.target.value)}
            placeholder="Real distance"
            className="w-28 rounded border border-neutral-300 bg-white px-2 py-1 text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
          />
          <button
            type="button"
            onClick={onApply}
            disabled={saving}
            className="rounded bg-neutral-900 px-2 py-1 font-medium text-white disabled:opacity-40 dark:bg-white dark:text-neutral-900"
          >
            Apply Scale
          </button>
          {scale != null ? (
            <button
              type="button"
              onClick={onResetScale}
              disabled={saving}
              className="text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-200"
            >
              Reset scale
            </button>
          ) : null}
        </div>
      ) : null}
      {scale != null && bounds ? (
        <p className="mt-2 text-neutral-500">
          Size {formatDimensions(bounds, scale, unit)}
        </p>
      ) : null}
    </div>
  );
}
