"""Cross-view mask cleanup, visual-hull tightening, and ground-plane clipping."""

from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image

from colmap_io import (
    camera_up,
    project_point,
    read_cameras,
    read_images,
    read_points3d,
    write_points3d,
)
from masking import dilate, load_mask, save_mask, tighten_mask


def convert_model_to_txt(sparse_dir: Path, run) -> None:
    txt = sparse_dir / "txt"
    txt.mkdir(exist_ok=True)
    run(
        [
            "colmap",
            "model_converter",
            "--input_path",
            str(sparse_dir),
            "--output_path",
            str(txt),
            "--output_type",
            "TXT",
        ]
    )


def convert_model_to_bin(sparse_dir: Path, run) -> None:
    txt = sparse_dir / "txt"
    run(
        [
            "colmap",
            "model_converter",
            "--input_path",
            str(txt),
            "--output_path",
            str(sparse_dir),
            "--output_type",
            "BIN",
        ]
    )


def visual_hull_refine(
    sparse_txt: Path,
    masks: dict[str, np.ndarray],
    masks_dir: Path,
    log,
    grid: int = 48,
    min_agree: float = 0.6,
) -> dict[str, np.ndarray]:
    """Drop mask pixels that fall outside the multi-view visual hull."""
    cameras = read_cameras(sparse_txt / "cameras.txt")
    images = read_images(sparse_txt / "images.txt")
    points = read_points3d(sparse_txt / "points3D.txt")
    if not points or not images:
        return masks

    xyz = np.stack([p.xyz for p in points], axis=0)
    lo = np.percentile(xyz, 2, axis=0)
    hi = np.percentile(xyz, 98, axis=0)
    pad = 0.08 * np.maximum(hi - lo, 1e-3)
    lo -= pad
    hi += pad
    xs = np.linspace(lo[0], hi[0], grid)
    ys = np.linspace(lo[1], hi[1], grid)
    zs = np.linspace(lo[2], hi[2], grid)
    occupied: list[np.ndarray] = []
    for x in xs:
        for y in ys:
            for z in zs:
                pt = np.array([x, y, z], dtype=np.float64)
                seen = 0
                inside = 0
                for im in images.values():
                    cam = cameras[im.camera_id]
                    uv = project_point(pt, im, cam)
                    if uv is None:
                        continue
                    mask = masks.get(im.name)
                    if mask is None:
                        continue
                    seen += 1
                    u, v = int(round(uv[0])), int(round(uv[1]))
                    if 0 <= v < mask.shape[0] and 0 <= u < mask.shape[1] and mask[v, u]:
                        inside += 1
                if seen >= 2 and inside / seen >= min_agree:
                    occupied.append(pt)

    if len(occupied) < 8:
        log("visual hull too small — keeping tightened BiRefNet masks")
        return masks

    hull = np.stack(occupied, axis=0)
    refined: dict[str, np.ndarray] = {}
    for im in images.values():
        mask = masks.get(im.name)
        if mask is None:
            continue
        cam = cameras[im.camera_id]
        proj = np.zeros_like(mask)
        for pt in hull:
            uv = project_point(pt, im, cam)
            if uv is None:
                continue
            u, v = int(round(uv[0])), int(round(uv[1]))
            if 0 <= v < proj.shape[0] and 0 <= u < proj.shape[1]:
                proj[v, u] = True
        proj = dilate(proj, 3)
        combined = tighten_mask(mask & proj) if proj.any() else mask
        if combined.sum() < 0.15 * max(mask.sum(), 1):
            combined = mask
        refined[im.name] = combined
        save_mask(combined, masks_dir / f"{Path(im.name).stem}.png")
    log(f"visual-hull refined {len(refined)} mask(s) from {len(hull)} voxels")
    return refined


def filter_points_to_object(
    sparse_txt: Path,
    masks: dict[str, np.ndarray],
    log,
    min_points: int = 80_000,
) -> int:
    cameras = read_cameras(sparse_txt / "cameras.txt")
    images = read_images(sparse_txt / "images.txt")
    points = read_points3d(sparse_txt / "points3D.txt")
    kept = []
    for p in points:
        votes = 0
        seen = 0
        for image_id, _ in p.track:
            im = images.get(image_id)
            if im is None:
                continue
            mask = masks.get(im.name)
            if mask is None:
                continue
            uv = project_point(p.xyz, im, cameras[im.camera_id])
            if uv is None:
                continue
            seen += 1
            u, v = int(round(uv[0])), int(round(uv[1]))
            if 0 <= v < mask.shape[0] and 0 <= u < mask.shape[1] and mask[v, u]:
                votes += 1
        if seen == 0 or votes / seen >= 0.5:
            kept.append(p)

    if not kept:
        log("object filter removed every point — keeping the original cloud")
        kept = points

    if len(kept) < min_points:
        kept = densify_points(kept, min_points)
        log(f"densified object cloud to {len(kept)} points")

    write_points3d(sparse_txt / "points3D.txt", kept)
    log(f"kept {len(kept)} / {len(points)} COLMAP points on the object")
    return len(kept)


def densify_points(points: list, target: int) -> list:
    if not points:
        return points
    rng = np.random.default_rng(0)
    out = list(points)
    next_id = max(p.id for p in points) + 1
    xyz = np.stack([p.xyz for p in points], axis=0)
    scale = 0.01 * np.maximum(xyz.std(axis=0), 1e-3)
    while len(out) < target:
        src = points[int(rng.integers(0, len(points)))]
        jitter = rng.normal(0.0, 1.0, size=3) * scale
        clone = type(src)(
            id=next_id,
            xyz=src.xyz + jitter,
            rgb=src.rgb.copy(),
            error=src.error,
            track=list(src.track),
        )
        out.append(clone)
        next_id += 1
    return out


def _read_ply_xyz(path: Path) -> tuple[np.ndarray, list[str], np.ndarray]:
    raw = path.read_bytes()
    header_end = raw.find(b"end_header\n")
    if header_end < 0:
        raise RuntimeError("PLY missing end_header")
    header = raw[: header_end + len(b"end_header\n")].decode("ascii", "replace")
    body = raw[header_end + len(b"end_header\n") :]
    props: list[str] = []
    count = 0
    fmt = "ascii"
    for line in header.splitlines():
        if line.startswith("format "):
            fmt = line.split()[1]
        elif line.startswith("element vertex"):
            count = int(line.split()[-1])
        elif line.startswith("property "):
            props.append(line.split()[-1])
    if fmt != "binary_little_endian":
        raise RuntimeError(f"unsupported PLY format {fmt}")
    dtype = np.dtype([(name, "<f4") for name in props])
    verts = np.frombuffer(body, dtype=dtype, count=count)
    xyz = np.stack([verts["x"], verts["y"], verts["z"]], axis=1).astype(np.float64)
    return xyz, header.splitlines(), verts


def _write_ply(path: Path, header_lines: list[str], verts: np.ndarray) -> None:
    lines = []
    for line in header_lines:
        if line.startswith("element vertex"):
            lines.append(f"element vertex {len(verts)}")
        else:
            lines.append(line)
    header = ("\n".join(lines) + "\n").encode("ascii")
    path.write_bytes(header + verts.tobytes())


def cleanup_ply(
    ply_path: Path,
    sparse_txt: Path,
    masks: dict[str, np.ndarray],
    dest: Path,
    log,
) -> Path:
    xyz, header_lines, verts = _read_ply_xyz(ply_path)
    cameras = read_cameras(sparse_txt / "cameras.txt")
    images = read_images(sparse_txt / "images.txt")

    keep = np.ones(len(verts), dtype=bool)
    for i, pt in enumerate(xyz):
        votes = 0
        seen = 0
        for im in images.values():
            uv = project_point(pt, im, cameras[im.camera_id])
            if uv is None:
                continue
            mask = masks.get(im.name)
            if mask is None:
                continue
            seen += 1
            u, v = int(round(uv[0])), int(round(uv[1]))
            if 0 <= v < mask.shape[0] and 0 <= u < mask.shape[1] and mask[v, u]:
                votes += 1
        if seen >= 2 and votes / seen < 0.45:
            keep[i] = False

    ups = [camera_up(im) for im in images.values()]
    up = np.mean(np.stack(ups, axis=0), axis=0)
    norm = np.linalg.norm(up)
    if norm > 1e-6:
        up = up / norm
        heights = xyz @ up
        object_h = heights[keep] if keep.any() else heights
        floor = np.percentile(object_h, 2)
        keep &= heights >= (floor - 0.01 * max(object_h.max() - floor, 1e-3))

    cleaned = verts[keep]
    if len(cleaned) < 100:
        log("cleanup would remove almost every splat — keeping the trained cloud")
        cleaned = verts
    _write_ply(dest, header_lines, cleaned)
    log(f"cleanup kept {len(cleaned)} / {len(verts)} splats")
    return dest
