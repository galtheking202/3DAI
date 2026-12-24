"""
HTTP front-end for the COLMAP + gsplat worker.

POST /v1/jobs          start a reconstruction
GET  /v1/jobs/{id}     poll status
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

from pipeline import reconstruct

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


def _auth(authorization: str | None) -> None:
    if not SECRET:
        return
    if authorization != f"Bearer {SECRET}":
        raise HTTPException(status_code=401, detail="unauthorized")


def _set(job_id: str, **fields: Any) -> None:
    with lock:
        jobs[job_id].update(fields)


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
        public = []
        for item in outputs:
            name = Path(item["path"]).name
            public.append(
                {
                    "format": item["format"],
                    "url": f"/v1/jobs/{job_id}/files/{name}",
                    "bytes": Path(item["path"]).stat().st_size,
                }
            )
        _set(job_id, status="succeeded", progress="done", outputs=public)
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
    path = ROOT / job_id / "out" / name
    if not path.is_file():
        raise HTTPException(status_code=404, detail="file not found")
    return FileResponse(path)
