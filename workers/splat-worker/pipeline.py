"""
Multi-view Gaussian splatting pipeline for vehicles and objects.

Steps:
  1. Download the scene's walkthrough video and photos.
  2. Extract frames with ffmpeg and drop blurry / near-duplicate stills.
  3. Optional background masks (rembg if installed).
  4. COLMAP structure-from-motion.
  5. gsplat training (Apache-2.0) and PLY export.
  6. Convert PLY -> SPZ when splat-transform or the spz Python package is present.
  7. Optional GLB is left to a later mesh stage; Spark can render the splat now.

COLMAP is BSD, gsplat is Apache-2.0. Do not drop in Inria 3DGS / FastGS —
those licences are non-commercial.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Callable
from urllib.parse import urlparse

import httpx
import numpy as np
from PIL import Image

Log = Callable[[str], None]


def _run(cmd: list[str], cwd: Path | None = None, log: Log | None = None) -> None:
    if log:
        log(" ".join(cmd))
    proc = subprocess.run(
        cmd,
        cwd=cwd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        tail = (proc.stdout or "")[-800:]
        raise RuntimeError(f"{cmd[0]} failed ({proc.returncode}): {tail}")


def download(url: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    with httpx.stream("GET", url, follow_redirects=True, timeout=120.0) as res:
        res.raise_for_status()
        with dest.open("wb") as f:
            for chunk in res.iter_bytes():
                f.write(chunk)


def _laplacian_var(path: Path) -> float:
    img = Image.open(path).convert("L").resize((320, 240))
    arr = np.asarray(img, dtype=np.float32)
    # 3x3 Laplacian kernel via finite differences.
    lap = (
        -4 * arr[1:-1, 1:-1]
        + arr[:-2, 1:-1]
        + arr[2:, 1:-1]
        + arr[1:-1, :-2]
        + arr[1:-1, 2:]
    )
    return float(lap.var())


def extract_frames(video: Path, out_dir: Path, fps: float, log: Log) -> list[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    pattern = str(out_dir / "vid-%04d.jpg")
    _run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(video),
            "-vf",
            f"fps={fps},scale='min(1600,iw)':-2",
            "-q:v",
            "3",
            pattern,
        ],
        log=log,
    )
    return sorted(out_dir.glob("vid-*.jpg"))


def select_sharp(frames: list[Path], keep: int, log: Log) -> list[Path]:
    if not frames:
        return []
    scored = sorted(((_laplacian_var(p), p) for p in frames), reverse=True)
    # Drop the blurriest quartile, then even-sample down to `keep`.
    cutoff = max(1, int(len(scored) * 0.75))
    sharp = [p for _, p in scored[:cutoff]]
    sharp.sort()
    if len(sharp) <= keep:
        log(f"kept {len(sharp)} sharp frame(s)")
        return sharp
    idxs = [round(i * (len(sharp) - 1) / (keep - 1)) for i in range(keep)]
    picked = []
    for i in idxs:
        if not picked or picked[-1] != sharp[i]:
            picked.append(sharp[i])
    log(f"kept {len(picked)} / {len(frames)} frame(s) after sharpness filter")
    return picked


def maybe_mask(images_dir: Path, log: Log) -> None:
    if os.environ.get("SPLAT_MASK", "1") != "1":
        return
    try:
        from rembg import remove  # type: ignore
    except Exception:
        log("rembg not installed — training without object masks")
        return
    masks = images_dir.parent / "masks"
    masks.mkdir(exist_ok=True)
    for img_path in sorted(images_dir.glob("*")):
        if img_path.suffix.lower() not in {".jpg", ".jpeg", ".png"}:
            continue
        src = Image.open(img_path).convert("RGBA")
        cut = remove(src)
        alpha = cut.split()[-1]
        alpha.save(masks / (img_path.stem + ".png"))
    log(f"wrote masks for {len(list(masks.glob('*.png')))} image(s)")


def run_colmap(images_dir: Path, work: Path, log: Log) -> Path:
    db = work / "colmap.db"
    sparse = work / "sparse"
    sparse.mkdir(exist_ok=True)
    _run(
        [
            "colmap",
            "feature_extractor",
            "--database_path",
            str(db),
            "--image_path",
            str(images_dir),
            "--ImageReader.single_camera",
            "1",
            "--ImageReader.camera_model",
            "OPENCV",
        ],
        log=log,
    )
    _run(
        [
            "colmap",
            "exhaustive_matcher",
            "--database_path",
            str(db),
        ],
        log=log,
    )
    _run(
        [
            "colmap",
            "mapper",
            "--database_path",
            str(db),
            "--image_path",
            str(images_dir),
            "--output_path",
            str(sparse),
        ],
        log=log,
    )
    models = sorted(p for p in sparse.iterdir() if p.is_dir())
    if not models:
        raise RuntimeError(
            "COLMAP could not register the capture — need more overlap, sharper frames, or a slower walk-around"
        )
    log(f"COLMAP registered model {models[0].name}")
    return models[0]


def train_gsplat(data_dir: Path, result_dir: Path, log: Log) -> Path:
    trainer = os.environ.get(
        "GSPLAT_TRAINER",
        "/opt/gsplat/examples/simple_trainer.py",
    )
    steps = os.environ.get("GSPLAT_STEPS", "7000")
    cmd = [
        sys.executable,
        trainer,
        "default",
        "--data_dir",
        str(data_dir),
        "--result_dir",
        str(result_dir),
        "--save_ply",
        "--max_steps",
        steps,
        "--ply_steps",
        steps,
        "--disable_viewer",
    ]
    _run(cmd, log=log)
    plys = sorted(result_dir.glob("ply/*.ply"))
    if not plys:
        raise RuntimeError("gsplat finished but wrote no PLY")
    return plys[-1]


def ply_to_spz(ply: Path, dest: Path, log: Log) -> Path | None:
    transform = shutil.which("splat-transform")
    if transform:
        _run([transform, str(ply), str(dest)], log=log)
        return dest if dest.exists() else None
    try:
        import spz  # type: ignore

        cloud = spz.load_splat_from_ply(str(ply))
        spz.save_spz(cloud, str(dest))
        return dest if dest.exists() else None
    except Exception as err:
        log(f"SPZ conversion unavailable ({err}); shipping PLY")
        return None


def reconstruct(
    assets: list[dict],
    work: Path,
    kind: str,
    log: Log,
) -> list[dict]:
    raw = work / "raw"
    images = work / "images"
    raw.mkdir(parents=True, exist_ok=True)
    images.mkdir(parents=True, exist_ok=True)

    frames: list[Path] = []
    photo_i = 0
    for asset in assets:
        url = asset["url"]
        mime = asset.get("mimeType") or ""
        suffix = Path(urlparse(url).path).suffix or (
            ".mp4" if asset.get("type") == "VIDEO" else ".jpg"
        )
        dest = raw / f"asset-{photo_i:03d}{suffix}"
        log(f"download {asset.get('type')} {mime}")
        download(url, dest)
        if asset.get("type") == "VIDEO" or mime.startswith("video/"):
            frames.extend(extract_frames(dest, raw / "video-frames", fps=2.0, log=log))
        elif mime in {"image/jpeg", "image/png", "image/webp"} or suffix.lower() in {
            ".jpg",
            ".jpeg",
            ".png",
            ".webp",
        }:
            jpg = images / f"photo-{photo_i:03d}.jpg"
            Image.open(dest).convert("RGB").save(jpg, quality=92)
            frames.append(jpg)
        photo_i += 1

    keep = 80 if kind == "VEHICLE" else 120
    chosen = select_sharp(frames, keep=keep, log=log)
    if len(chosen) < 8:
        raise RuntimeError(
            f"Need at least 8 usable frames for reconstruction; got {len(chosen)}"
        )

    # COLMAP wants every training image in one folder.
    for i, src in enumerate(chosen):
        target = images / f"frame-{i:03d}.jpg"
        if src.resolve() != target.resolve():
            Image.open(src).convert("RGB").save(target, quality=92)

    maybe_mask(images, log)
    sparse_model = run_colmap(images, work, log)

    data_dir = work / "dataset"
    (data_dir / "sparse" / "0").mkdir(parents=True, exist_ok=True)
    shutil.copytree(images, data_dir / "images", dirs_exist_ok=True)
    for item in sparse_model.iterdir():
        shutil.copy2(item, data_dir / "sparse" / "0" / item.name)

    result_dir = work / "train"
    ply = train_gsplat(data_dir, result_dir, log)
    outputs: list[dict] = []
    spz_path = work / "out" / "scene.spz"
    spz_path.parent.mkdir(exist_ok=True)
    converted = ply_to_spz(ply, spz_path, log)
    if converted:
        outputs.append({"format": "SPZ", "path": str(converted)})
    ply_dest = work / "out" / "scene.ply"
    shutil.copy2(ply, ply_dest)
    outputs.append({"format": "PLY", "path": str(ply_dest)})
    (work / "out" / "manifest.json").write_text(json.dumps(outputs, indent=2))
    return outputs
