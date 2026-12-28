"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { GenerationState } from "@/lib/jobs";
import {
  FILE_INPUT_ACCEPT,
  checkFile,
  resolveMime,
  type SceneAsset,
} from "@/lib/upload";

const POLL_MS = 2000;
const ACTIVE = new Set(["QUEUED", "PROCESSING"]);

const STEPS = [
  { key: "align", label: "Aligning new angles", match: /align/i },
  { key: "mask", label: "Masking", match: /mask/i },
  { key: "tune", label: "Fine-tuning", match: /fine-tun|train/i },
  { key: "update", label: "Updating model", match: /updat|cleanup|done/i },
];

function putWithProgress(
  url: string,
  file: File,
  contentType: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(`Storage rejected the upload (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("Network error during upload"));
    xhr.send(file);
  });
}

export default function SharpenPanel({
  sceneId,
  initialState,
}: {
  sceneId: string;
  initialState: GenerationState;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState(initialState);
  const inputRef = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const sharpening =
    ACTIVE.has(state.status) && state.job?.type === "REFINE_3D";

  useEffect(() => {
    setState(initialState);
  }, [initialState]);

  useEffect(() => {
    if (!ACTIVE.has(state.status)) {
      if (timer.current) {
        clearInterval(timer.current);
        timer.current = null;
      }
      return;
    }
    if (timer.current) return;
    timer.current = setInterval(async () => {
      try {
        const res = await fetch(`/api/scenes/${sceneId}/status`, {
          cache: "no-store",
        });
        if (!res.ok) return;
        const next = (await res.json()) as GenerationState;
        setState(next);
        if (!ACTIVE.has(next.status)) {
          if (timer.current) clearInterval(timer.current);
          timer.current = null;
          router.refresh();
        }
      } catch {
        // transient
      }
    }, POLL_MS);
    return () => {
      if (timer.current) clearInterval(timer.current);
      timer.current = null;
    };
  }, [state.status, sceneId, router]);

  const uploadOne = useCallback(
    async (file: File): Promise<SceneAsset> => {
      const contentType = resolveMime(file.name, file.type);
      const problem = checkFile({ type: contentType, size: file.size });
      if (problem) throw new Error(`${file.name}: ${problem}`);
      const presignRes = await fetch(`/api/scenes/${sceneId}/assets/presign`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: file.name,
          contentType,
          sizeBytes: file.size,
        }),
      });
      if (!presignRes.ok) {
        throw new Error(
          (await presignRes.json().catch(() => null))?.error ??
            "Could not start upload",
        );
      }
      const { key, uploadUrl } = (await presignRes.json()) as {
        key: string;
        uploadUrl: string;
      };
      await putWithProgress(uploadUrl, file, contentType);
      const confirmRes = await fetch(`/api/scenes/${sceneId}/assets`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key,
          filename: file.name,
          contentType,
          sizeBytes: file.size,
        }),
      });
      if (!confirmRes.ok) {
        throw new Error(
          (await confirmRes.json().catch(() => null))?.error ??
            "Could not save file",
        );
      }
      const { asset } = (await confirmRes.json()) as { asset: SceneAsset };
      return asset;
    },
    [sceneId],
  );

  const start = useCallback(async () => {
    if (files.length === 0) {
      setError("Add at least one photo or a short video");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const uploaded: SceneAsset[] = [];
      for (const file of files) uploaded.push(await uploadOne(file));
      const res = await fetch(`/api/scenes/${sceneId}/refine`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assetIds: uploaded.map((a) => a.id) }),
      });
      const body = (await res.json().catch(() => null)) as
        | { error?: string }
        | null;
      if (!res.ok) {
        setError(body?.error ?? "Could not start sharpening");
        return;
      }
      setOpen(false);
      setFiles([]);
      setState((s) => ({
        ...s,
        status: "QUEUED",
        job: {
          status: "PENDING",
          attempts: 0,
          error: null,
          progress: "queued",
          type: "REFINE_3D",
          startedAt: null,
          finishedAt: null,
        },
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setBusy(false);
    }
  }, [files, sceneId, uploadOne]);

  if (state.status !== "READY" && !sharpening) return null;

  const progress = state.job?.progress ?? "";
  const activeStep = STEPS.findIndex((s) => s.match.test(progress));

  return (
    <div className="mt-6 border-t border-neutral-200 pt-4 dark:border-neutral-800">
      {sharpening ? (
        <div>
          <p className="text-sm font-medium">Sharpening the model…</p>
          <ol className="mt-3 space-y-1 text-xs text-neutral-500">
            {STEPS.map((step, i) => (
              <li
                key={step.key}
                className={
                  i <= activeStep
                    ? "text-neutral-900 dark:text-neutral-100"
                    : undefined
                }
              >
                {i < activeStep ? "✓ " : i === activeStep ? "… " : ""}
                {step.label}
              </li>
            ))}
          </ol>
        </div>
      ) : (
        <>
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
          >
            Add photos / video to sharpen
          </button>
          <p className="mt-2 text-xs text-neutral-400">
            Camera angles are aligned automatically — start at medium distance
            and move closer in similar lighting.
          </p>
        </>
      )}

      {open ? (
        <div className="fixed inset-0 z-20 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-lg bg-white p-5 shadow-lg dark:bg-neutral-900">
            <h3 className="text-sm font-medium">Add photos / video to sharpen</h3>
            <p className="mt-2 text-xs text-neutral-500">
              Camera angles are aligned automatically — start at medium distance
              and move closer in similar lighting.
            </p>
            <input
              ref={inputRef}
              type="file"
              accept={FILE_INPUT_ACCEPT}
              multiple
              className="mt-4 block w-full text-sm"
              onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
            />
            {files.length > 0 ? (
              <p className="mt-2 text-xs text-neutral-500">
                {files.length} file{files.length === 1 ? "" : "s"} selected
              </p>
            ) : null}
            {error ? (
              <p className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>
            ) : null}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setError(null);
                }}
                className="rounded-md px-3 py-1.5 text-sm text-neutral-600 hover:text-neutral-900 dark:text-neutral-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={start}
                disabled={busy}
                className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40 dark:bg-white dark:text-neutral-900"
              >
                {busy ? "Uploading…" : "Sharpen model"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
