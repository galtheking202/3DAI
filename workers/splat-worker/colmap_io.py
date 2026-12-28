"""Minimal COLMAP TXT model reader / writer used for object-only filtering."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np


@dataclass
class Camera:
    id: int
    model: str
    width: int
    height: int
    params: list[float]


@dataclass
class ImagePose:
    id: int
    qvec: np.ndarray  # wxyz
    tvec: np.ndarray
    camera_id: int
    name: str


@dataclass
class Point3D:
    id: int
    xyz: np.ndarray
    rgb: np.ndarray
    error: float
    track: list[tuple[int, int]]


def qvec_to_rotmat(qvec: np.ndarray) -> np.ndarray:
    w, x, y, z = qvec
    return np.array(
        [
            [1 - 2 * y * y - 2 * z * z, 2 * x * y - 2 * z * w, 2 * x * z + 2 * y * w],
            [2 * x * y + 2 * z * w, 1 - 2 * x * x - 2 * z * z, 2 * y * z - 2 * x * w],
            [2 * x * z - 2 * y * w, 2 * y * z + 2 * x * w, 1 - 2 * x * x - 2 * y * y],
        ],
        dtype=np.float64,
    )


def read_cameras(path: Path) -> dict[int, Camera]:
    cams: dict[int, Camera] = {}
    for line in path.read_text().splitlines():
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        cams[int(parts[0])] = Camera(
            id=int(parts[0]),
            model=parts[1],
            width=int(parts[2]),
            height=int(parts[3]),
            params=[float(x) for x in parts[4:]],
        )
    return cams


def read_images(path: Path) -> dict[int, ImagePose]:
    images: dict[int, ImagePose] = {}
    lines = [ln for ln in path.read_text().splitlines() if ln and not ln.startswith("#")]
    for i in range(0, len(lines), 2):
        parts = lines[i].split()
        images[int(parts[0])] = ImagePose(
            id=int(parts[0]),
            qvec=np.array([float(x) for x in parts[1:5]], dtype=np.float64),
            tvec=np.array([float(x) for x in parts[5:8]], dtype=np.float64),
            camera_id=int(parts[8]),
            name=parts[9],
        )
    return images


def read_points3d(path: Path) -> list[Point3D]:
    points: list[Point3D] = []
    for line in path.read_text().splitlines():
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        track = [
            (int(parts[i]), int(parts[i + 1])) for i in range(8, len(parts) - 1, 2)
        ]
        points.append(
            Point3D(
                id=int(parts[0]),
                xyz=np.array([float(x) for x in parts[1:4]], dtype=np.float64),
                rgb=np.array([int(x) for x in parts[4:7]], dtype=np.int32),
                error=float(parts[7]),
                track=track,
            )
        )
    return points


def write_points3d(path: Path, points: list[Point3D]) -> None:
    lines = [
        "# 3D point list with one line of data per point:",
        "#   POINT3D_ID, X, Y, Z, R, G, B, ERROR, TRACK[] as (IMAGE_ID, POINT2D_IDX)",
        f"# Number of points: {len(points)}",
    ]
    for p in points:
        track = " ".join(f"{img} {idx}" for img, idx in p.track)
        lines.append(
            f"{p.id} {p.xyz[0]} {p.xyz[1]} {p.xyz[2]} "
            f"{int(p.rgb[0])} {int(p.rgb[1])} {int(p.rgb[2])} {p.error} {track}"
        )
    path.write_text("\n".join(lines) + "\n")


def project_point(
    xyz: np.ndarray, image: ImagePose, camera: Camera
) -> tuple[float, float] | None:
    rot = qvec_to_rotmat(image.qvec)
    cam = rot @ xyz + image.tvec
    if cam[2] <= 1e-6:
        return None
    x = cam[0] / cam[2]
    y = cam[1] / cam[2]
    model = camera.model.upper()
    p = camera.params
    if model in {"SIMPLE_PINHOLE", "SIMPLE_RADIAL", "RADIAL"}:
        f, cx, cy = p[0], p[1], p[2]
        u, v = f * x + cx, f * y + cy
    elif model in {"PINHOLE", "OPENCV", "FULL_OPENCV"}:
        fx, fy, cx, cy = p[0], p[1], p[2], p[3]
        u, v = fx * x + cx, fy * y + cy
    else:
        f = p[0]
        u = f * x + camera.width / 2.0
        v = f * y + camera.height / 2.0
    if u < 0 or v < 0 or u >= camera.width or v >= camera.height:
        return None
    return float(u), float(v)


def camera_up(image: ImagePose) -> np.ndarray:
    """COLMAP camera Y points down; world up is -R^T * Y."""
    rot = qvec_to_rotmat(image.qvec)
    return -rot.T @ np.array([0.0, 1.0, 0.0])
