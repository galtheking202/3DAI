"""
HTTP front-end for the COLMAP + gsplat worker.

POST /v1/jobs                    start a reconstruction
POST /v1/jobs/{id}/refine        sharpen with extra photos / video
GET  /v1/jobs/{id}               poll status
GET  /v1/jobs/{id}/files/{name}  download an output
GET  /health
"""

from __future__ import annotations

import os
import threading
import traceback
import uuid
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from pipeline import RefineError, reconstruct, refine

ROOT = Path(os.environ.get("SPLAT_WORK_DIR", "/tmp/3dai-splat"))
SECRET = os.environ.get("SPLAT_WORKER_SECRET", "")
ROOT.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="3DAI splat worker")
jobs: dict[str, dict[str, Any]] = {}
lock = threading.Lock()


class AssetIn(BaseModel):
    type: str
    mimeType: str = ""
    url: str
    sizeBytes: int = 0


class JobIn(BaseModel):
    sceneId: str
    kind: str = "OBJECT"
    assets: list[AssetIn] = Field(min_length=1)


class RefineIn(BaseModel):
    assets: list[AssetIn] = Field(min_length=1)


def _auth(authorization: str | None) -> None:
    if not SECRET:
        return
    if authorization != f"Bearer {SECRET}":
        raise HTTPException(status_code=401, detail="unauthorized")


def _set(job_id: str, **fields: Any) -> None:
    with lock:
        jobs[job_id].update(fields)


def _public_outputs(job_id: str, outputs: list[dict]) -> list[dict]:
    public = []
    for item in outputs:
        name = Path(item["path"]).name
        public.append(
            {
                "format": item["format"],
                "url": f"/v1/jobs/{job_id}/files/{name}",
                "bytes": Path(item["path"]).stat().st_size,
                "revision": item.get("revision", 0),
            }
        )
    return public


def _run_job(job_id: str, payload: JobIn) -> None:
    work = ROOT / job_id
    work.mkdir(parents=True, exist_ok=True)

    def log(message: str) -> None:
        _set(job_id, progress=message)
        print(f"[{job_id}] {message}", flush=True)

    try:
        _set(job_id, status="running", progress="starting")
        outputs = reconstruct(
            [a.model_dump() for a in payload.assets],
            work,
            payload.kind,
            log,
        )
        _set(
            job_id,
            status="succeeded",
            progress="done",
            outputs=_public_outputs(job_id, outputs),
            workDir=str(work),
        )
    except Exception as err:
        traceback.print_exc()
        _set(job_id, status="failed", error=str(err), progress="failed")


def _run_refine(job_id: str, parent_id: str, payload: RefineIn) -> None:
    work = ROOT / parent_id
    work.mkdir(parents=True, exist_ok=True)

    def log(message: str) -> None:
        _set(job_id, progress=message)
        print(f"[{job_id}] {message}", flush=True)

    try:
        _set(job_id, status="running", progress="aligning new angles")
        result = refine([a.model_dump() for a in payload.assets], work, log)
        _set(
            job_id,
            status="succeeded",
            progress="done",
            outputs=_public_outputs(parent_id, result["outputs"]),
            stats=result["stats"],
            warning=result.get("warning"),
            revision=result.get("revision"),
        )
    except RefineError as err:
        _set(job_id, status="failed", error=str(err), progress="failed")
    except Exception as err:
        traceback.print_exc()
        _set(job_id, status="failed", error=str(err), progress="failed")


@app.get("/health")
def health() -> dict[str, str]:
    return {"ok": "true"}


@app.post("/v1/jobs")
def create_job(
    payload: JobIn, authorization: str | None = Header(default=None)
) -> dict[str, Any]:
    _auth(authorization)
    job_id = uuid.uuid4().hex
    with lock:
        jobs[job_id] = {
            "id": job_id,
            "status": "queued",
            "progress": "queued",
            "sceneId": payload.sceneId,
        }
    thread = threading.Thread(target=_run_job, args=(job_id, payload), daemon=True)
    thread.start()
    return jobs[job_id]


@app.post("/v1/jobs/{job_id}/refine")
def refine_job(
    job_id: str,
    payload: RefineIn,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    _auth(authorization)
    parent = jobs.get(job_id)
    work = ROOT / job_id
    if parent is None and not (work / "info.json").exists():
        raise HTTPException(status_code=404, detail="job not found")
    refine_id = uuid.uuid4().hex
    with lock:
        jobs[refine_id] = {
            "id": refine_id,
            "parentId": job_id,
            "status": "queued",
            "progress": "queued",
        }
    thread = threading.Thread(
        target=_run_refine, args=(refine_id, job_id, payload), daemon=True
    )
    thread.start()
    return jobs[refine_id]


@app.get("/v1/jobs/{job_id}")
def get_job(
    job_id: str, authorization: str | None = Header(default=None)
) -> dict[str, Any]:
    _auth(authorization)
    job = jobs.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="job not found")
    return job


@app.get("/v1/jobs/{job_id}/files/{name}")
def get_file(
    job_id: str, name: str, authorization: str | None = Header(default=None)
) -> FileResponse:
    _auth(authorization)
    if "/" in name or ".." in name:
        raise HTTPException(status_code=400, detail="bad name")
    job = jobs.get(job_id) or {}
    parent = job.get("parentId") or job_id
    candidates = [
        ROOT / job_id / "out" / name,
        ROOT / parent / "out" / name,
        ROOT / parent / "revisions" / name,
    ]
    for path in candidates:
        if path.is_file():
            return FileResponse(path)
    raise HTTPException(status_code=404, detail="file not found")
