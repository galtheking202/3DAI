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

      <p className="mt-2 shrink-0 text-xs text-neutral-400">
        {navigation === "walk"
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
