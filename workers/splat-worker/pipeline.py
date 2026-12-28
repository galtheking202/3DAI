"""
Object-only multi-view Gaussian splatting for vehicles and objects.

The object is the only thing that should be modeled. Every job:

  1. Extracts sharp frames.
  2. Masks the background with BiRefNet and tightens the masks.
  3. Runs COLMAP, then visual-hull-refines the masks.
  4. Composites training images onto a solid background and filters /
     densifies the COLMAP points3D cloud to the object.
  5. Trains with bilateral-grid appearance correction and pose optimisation.
  6. Runs cross-view mask cleanup + ground-plane clipping and exports .spz.
  7. Persists reusable state (COLMAP DB, sparse model, masks, checkpoint).

COLMAP is BSD, gsplat is Apache-2.0. Do not drop in Inria 3DGS / FastGS.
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

from cleanup import (
    cleanup_ply,
    convert_model_to_bin,
    convert_model_to_txt,
    filter_points_to_object,
    visual_hull_refine,
)
from masking import composite_on_background, load_mask, write_object_masks

Log = Callable[[str], None]


class RefineError(RuntimeError):
    """User-facing refine failure (too few registered close-ups, missing state)."""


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


def ingest_assets(assets: list[dict], raw: Path, log: Log) -> list[Path]:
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
            frames.extend(extract_frames(dest, raw / f"video-{photo_i:03d}", fps=2.0, log=log))
        elif mime in {"image/jpeg", "image/png", "image/webp"} or suffix.lower() in {
            ".jpg",
            ".jpeg",
            ".png",
            ".webp",
        }:
            jpg = raw / f"photo-{photo_i:03d}.jpg"
            Image.open(dest).convert("RGB").save(jpg, quality=92)
            frames.append(jpg)
        photo_i += 1
    return frames


def run_colmap(images_dir: Path, colmap_dir: Path, log: Log) -> Path:
    colmap_dir.mkdir(parents=True, exist_ok=True)
    db = colmap_dir / "database.db"
    sparse = colmap_dir / "sparse"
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
    _run(["colmap", "exhaustive_matcher", "--database_path", str(db)], log=log)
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
    models = sorted(p for p in sparse.iterdir() if p.is_dir() and p.name != "txt")
    preferred = sparse / "0"
    model = preferred if preferred.is_dir() else (models[0] if models else None)
    if model is None:
        raise RuntimeError(
            "COLMAP could not register the capture — need more overlap, sharper frames, or a slower walk-around"
        )
    log(f"COLMAP registered model {model.name}")
    return model


def trainer_flags() -> list[str]:
    trainer = os.environ.get("GSPLAT_TRAINER", "/opt/gsplat/examples/simple_trainer.py")
    flags = ["--pose_opt"]
    try:
        help_txt = subprocess.run(
            [sys.executable, trainer, "--help"],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            check=False,
        ).stdout
    except Exception:
        help_txt = ""
    if "use-bilateral-grid" in help_txt or "use_bilateral_grid" in help_txt:
        flags.append("--use-bilateral-grid")
    else:
        flags.extend(["--post_processing", "bilateral_grid"])
    return flags


def train_gsplat(data_dir: Path, result_dir: Path, log: Log, steps: str | None = None) -> Path:
    trainer = os.environ.get("GSPLAT_TRAINER", "/opt/gsplat/examples/simple_trainer.py")
    steps = steps or os.environ.get("GSPLAT_STEPS", "7000")
    cmd = [
        sys.executable,
        trainer,
        "mcmc",
        "--data_dir",
        str(data_dir),
        "--data_factor",
        "1",
        "--result_dir",
        str(result_dir),
        "--save_ply",
        "--max_steps",
        steps,
        "--ply_steps",
        steps,
        "--save_steps",
        steps,
        "--disable_viewer",
        *trainer_flags(),
    ]
    _run(cmd, log=log)
    plys = sorted(result_dir.glob("ply/*.ply"))
    if not plys:
        raise RuntimeError("gsplat finished but wrote no PLY")
    return plys[-1]


def latest_checkpoint(result_dir: Path) -> Path | None:
    ckpts = sorted(result_dir.glob("ckpts/*.pt"))
    return ckpts[-1] if ckpts else None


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


def persist_state(work: Path, sparse_model: Path, result_dir: Path, info: dict) -> None:
    state = work / "state"
    state.mkdir(exist_ok=True)
    db = work / "colmap" / "database.db"
    if db.exists():
        shutil.copy2(db, state / "database.db")
    dest_sparse = state / "sparse" / "0"
    dest_sparse.mkdir(parents=True, exist_ok=True)
    for item in sparse_model.iterdir():
        if item.is_file():
            shutil.copy2(item, dest_sparse / item.name)
    masks = work / "masks"
    if masks.exists():
        shutil.copytree(masks, state / "masks", dirs_exist_ok=True)
    ckpt = latest_checkpoint(result_dir)
    if ckpt:
        shutil.copy2(ckpt, state / "checkpoint.pt")
        shutil.copy2(ckpt, work / "checkpoint.pt")
    (state / "info.json").write_text(json.dumps(info, indent=2))
    (work / "info.json").write_text(json.dumps(info, indent=2))


def prepare_training_images(
    src_images: Path, masks_dir: Path, dest_images: Path, log: Log
) -> None:
    dest_images.mkdir(parents=True, exist_ok=True)
    for path in sorted(src_images.iterdir()):
        if path.suffix.lower() not in {".jpg", ".jpeg", ".png"}:
            continue
        mask_path = masks_dir / f"{path.stem}.png"
        image = Image.open(path)
        if mask_path.exists():
            mask = load_mask(mask_path)
            image = composite_on_background(image, mask)
        image.convert("RGB").save(dest_images / f"{path.stem}.jpg", quality=92)
    log(f"composited {len(list(dest_images.glob('*.jpg')))} training image(s) onto a solid background")


def export_outputs(work: Path, ply: Path, revision: int, log: Log) -> list[dict]:
    out = work / "out"
    out.mkdir(exist_ok=True)
    rev_dir = work / "revisions"
    rev_dir.mkdir(exist_ok=True)
    outputs: list[dict] = []
    spz_path = rev_dir / f"scene-r{revision}.spz"
    converted = ply_to_spz(ply, spz_path, log)
    latest_spz = out / "scene.spz"
    latest_ply = out / "scene.ply"
    if converted:
        shutil.copy2(converted, latest_spz)
        outputs.append({"format": "SPZ", "path": str(latest_spz), "revision": revision})
    shutil.copy2(ply, latest_ply)
    shutil.copy2(ply, rev_dir / f"scene-r{revision}.ply")
    outputs.append({"format": "PLY", "path": str(latest_ply), "revision": revision})
    (out / "manifest.json").write_text(json.dumps(outputs, indent=2))
    return outputs


def reconstruct(assets: list[dict], work: Path, kind: str, log: Log) -> list[dict]:
    raw = work / "raw"
    images = work / "images"
    masks_dir = work / "masks"
    raw.mkdir(parents=True, exist_ok=True)
    images.mkdir(parents=True, exist_ok=True)

    log("extracting frames")
    frames = ingest_assets(assets, raw, log)
    keep = 80 if kind == "VEHICLE" else 120
    chosen = select_sharp(frames, keep=keep, log=log)
    if len(chosen) < 8:
        raise RuntimeError(
            f"Need at least 8 usable frames for reconstruction; got {len(chosen)}"
        )

    for i, src in enumerate(chosen):
        target = images / f"frame-{i:03d}.jpg"
        Image.open(src).convert("RGB").save(target, quality=92)

    log("masking")
    masks = write_object_masks(images, masks_dir, log)

    log("aligning cameras")
    sparse_model = run_colmap(images, work / "colmap", log)
    convert_model_to_txt(sparse_model, lambda cmd: _run(cmd, log=log))
    masks = visual_hull_refine(sparse_model / "txt", masks, masks_dir, log)
    filter_points_to_object(sparse_model / "txt", masks, log)
    convert_model_to_bin(sparse_model, lambda cmd: _run(cmd, log=log))

    data_dir = work / "dataset"
    prepare_training_images(images, masks_dir, data_dir / "images", log)
    (data_dir / "sparse" / "0").mkdir(parents=True, exist_ok=True)
    for item in sparse_model.iterdir():
        if item.is_file():
            shutil.copy2(item, data_dir / "sparse" / "0" / item.name)
    masks_train = data_dir / "masks"
    masks_train.mkdir(exist_ok=True)
    for mask_path in masks_dir.glob("*.png"):
        shutil.copy2(mask_path, masks_train / mask_path.name)

    log("training")
    result_dir = work / "train"
    ply = train_gsplat(data_dir, result_dir, log)
    cleaned = work / "out" / "scene-clean.ply"
    cleaned.parent.mkdir(exist_ok=True)
    log("cleanup")
    cleanup_ply(ply, sparse_model / "txt", masks, cleaned, log)

    persist_state(
        work,
        sparse_model,
        result_dir,
        {
            "kind": kind,
            "revision": 0,
            "imageCount": len(list(images.glob("*.jpg"))),
            "objectOnly": True,
        },
    )
    return export_outputs(work, cleaned, 0, log)


def _registered_names(sparse_txt: Path) -> set[str]:
    names: set[str] = set()
    images = sparse_txt / "images.txt"
    if not images.exists():
        return names
    lines = [ln for ln in images.read_text().splitlines() if ln and not ln.startswith("#")]
    for i in range(0, len(lines), 2):
        names.add(lines[i].split()[9])
    return names


def refine(assets: list[dict], work: Path, log: Log) -> dict:
    info_path = work / "info.json"
    if not info_path.exists():
        raise RefineError("No saved reconstruction state for this model — generate it again first")
    info = json.loads(info_path.read_text())
    images = work / "images"
    masks_dir = work / "masks"
    colmap_dir = work / "colmap"
    sparse_model = colmap_dir / "sparse" / "0"
    db = colmap_dir / "database.db"
    if not sparse_model.is_dir() or not db.exists():
        raise RefineError("Saved COLMAP state is missing — generate the model again first")

    raw = work / "refine-raw"
    raw.mkdir(exist_ok=True)
    log("aligning new angles")
    frames = ingest_assets(assets, raw, log)
    chosen = select_sharp(frames, keep=40, log=log)
    if not chosen:
        raise RefineError("No usable frames in the new photos or video")

    existing = {p.name for p in images.glob("*.jpg")}
    new_names: list[str] = []
    start = len(existing)
    for i, src in enumerate(chosen):
        name = f"refine-{start + i:03d}.jpg"
        Image.open(src).convert("RGB").save(images / name, quality=92)
        new_names.append(name)

    list_path = work / "refine-images.txt"
    list_path.write_text("\n".join(new_names) + "\n")
    _run(
        [
            "colmap",
            "feature_extractor",
            "--database_path",
            str(db),
            "--image_path",
            str(images),
            "--image_list_path",
            str(list_path),
            "--ImageReader.single_camera",
            "1",
            "--ImageReader.camera_model",
            "OPENCV",
        ],
        log=log,
    )
    _run(["colmap", "exhaustive_matcher", "--database_path", str(db)], log=log)
    registered_out = colmap_dir / "sparse" / "registered"
    if registered_out.exists():
        shutil.rmtree(registered_out)
    registered_out.mkdir(parents=True)
    _run(
        [
            "colmap",
            "image_registrator",
            "--database_path",
            str(db),
            "--input_path",
            str(sparse_model),
            "--output_path",
            str(registered_out),
        ],
        log=log,
    )
    _run(
        [
            "colmap",
            "bundle_adjuster",
            "--input_path",
            str(registered_out),
            "--output_path",
            str(sparse_model),
        ],
        log=log,
    )

    convert_model_to_txt(sparse_model, lambda cmd: _run(cmd, log=log))
    registered = _registered_names(sparse_model / "txt")
    newly = [n for n in new_names if n in registered]
    stats = {
        "submittedFrames": len(new_names),
        "registeredFrames": len(newly),
    }
    if len(newly) < 3:
        raise RefineError(
            f"Only {len(newly)} of {len(new_names)} new frames aligned. "
            "Start at medium distance so the new photos share context with the original capture, then move closer."
        )

    log("masking")
    write_object_masks(images, masks_dir, log)
    masks = {}
    for img in images.glob("*.jpg"):
        mp = masks_dir / f"{img.stem}.png"
        if mp.exists():
            masks[img.name] = load_mask(mp)
    masks = visual_hull_refine(sparse_model / "txt", masks, masks_dir, log)
    filter_points_to_object(sparse_model / "txt", masks, log)
    convert_model_to_bin(sparse_model, lambda cmd: _run(cmd, log=log))

    data_dir = work / "dataset"
    prepare_training_images(images, masks_dir, data_dir / "images", log)
    (data_dir / "sparse" / "0").mkdir(parents=True, exist_ok=True)
    for item in sparse_model.iterdir():
        if item.is_file():
            shutil.copy2(item, data_dir / "sparse" / "0" / item.name)

    log("fine-tuning")
    ckpt = work / "checkpoint.pt"
    result_dir = work / "train-refine"
    steps = int(os.environ.get("GSPLAT_REFINE_STEPS", "2800"))
    trainer = os.environ.get("GSPLAT_TRAINER", "/opt/gsplat/examples/simple_trainer.py")
    if ckpt.exists():
        try:
            _run(
                [
                    sys.executable,
                    str(Path(__file__).with_name("finetune.py")),
                    "--trainer",
                    trainer,
                    "--data-dir",
                    str(data_dir),
                    "--result-dir",
                    str(result_dir),
                    "--ckpt",
                    str(ckpt),
                    "--steps",
                    str(steps),
                ],
                log=log,
            )
        except Exception as err:
            log(f"checkpoint fine-tune failed ({err}); training a short continuation")
            train_gsplat(data_dir, result_dir, log, steps=str(steps))
    else:
        train_gsplat(data_dir, result_dir, log, steps=str(steps))

    plys = sorted(result_dir.glob("ply/*.ply"))
    if not plys:
        raise RuntimeError("fine-tune finished but wrote no PLY")
    cleaned = work / "out" / "scene-clean.ply"
    log("updating model")
    cleanup_ply(plys[-1], sparse_model / "txt", masks, cleaned, log)

    revision = int(info.get("revision", 0)) + 1
    persist_state(
        work,
        sparse_model,
        result_dir,
        {
            **info,
            "revision": revision,
            "imageCount": len(list(images.glob("*.jpg"))),
            **stats,
        },
    )
    outputs = export_outputs(work, cleaned, revision, log)
    warning = None
    if len(newly) < max(3, len(new_names) // 3):
        warning = (
            f"Only {len(newly)} of {len(new_names)} new frames aligned. "
            "Close-ups without surrounding context are hard to place."
        )
    return {"outputs": outputs, "stats": stats, "warning": warning, "revision": revision}
