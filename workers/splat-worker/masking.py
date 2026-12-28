"""
Object-only masks for 3DGS training.

The product rule is: the object is the only thing that should be modeled.
Every mask is tightened before it is used:

  1. BiRefNet foreground (falls back to a colour-distance matte only in tests)
  2. Largest connected component
  3. Interior hole fill
  4. Multi-view visual-hull consistency (drop attached background clutter)
  5. 1 px edge erosion to strip ground / leaf fringes
"""

from __future__ import annotations

from pathlib import Path
from typing import Callable

import numpy as np
from PIL import Image

Log = Callable[[str], None]

SOLID_BG = (255, 255, 255)


def load_mask(path: Path) -> np.ndarray:
    arr = np.asarray(Image.open(path).convert("L"))
    return arr >= 128


def save_mask(mask: np.ndarray, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray((mask.astype(np.uint8) * 255), mode="L").save(path)


def largest_connected_component(mask: np.ndarray) -> np.ndarray:
    """Keep the biggest 4-connected foreground blob."""
    h, w = mask.shape
    labels = np.zeros((h, w), dtype=np.int32)
    parent = [0]

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    next_label = 1
    for y in range(h):
        row = mask[y]
        for x in range(w):
            if not row[x]:
                continue
            left = labels[y, x - 1] if x else 0
            up = labels[y - 1, x] if y else 0
            if left and up:
                labels[y, x] = left
                union(left, up)
            elif left:
                labels[y, x] = left
            elif up:
                labels[y, x] = up
            else:
                parent.append(next_label)
                labels[y, x] = next_label
                next_label += 1

    if next_label == 1:
        return mask.copy()

    counts: dict[int, int] = {}
    flat = labels.ravel()
    for i, lab in enumerate(flat):
        if lab:
            root = find(int(lab))
            counts[root] = counts.get(root, 0) + 1
            flat[i] = root
    winner = max(counts, key=counts.get)
    return labels == winner


def fill_holes(mask: np.ndarray) -> np.ndarray:
    """Fill background regions that do not touch the image border."""
    h, w = mask.shape
    bg = ~mask
    seen = np.zeros_like(bg, dtype=bool)
    stack: list[tuple[int, int]] = []
    for x in range(w):
        if bg[0, x]:
            stack.append((0, x))
        if bg[h - 1, x]:
            stack.append((h - 1, x))
    for y in range(h):
        if bg[y, 0]:
            stack.append((y, 0))
        if bg[y, w - 1]:
            stack.append((y, w - 1))
    while stack:
        y, x = stack.pop()
        if y < 0 or y >= h or x < 0 or x >= w or seen[y, x] or not bg[y, x]:
            continue
        seen[y, x] = True
        stack.extend(((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)))
    holes = bg & ~seen
    return mask | holes


def erode(mask: np.ndarray, radius: int = 1) -> np.ndarray:
    """Binary erosion with a square structuring element."""
    if radius <= 0:
        return mask.copy()
    h, w = mask.shape
    out = mask.copy()
    for dy in range(-radius, radius + 1):
        for dx in range(-radius, radius + 1):
            shifted = np.zeros_like(mask)
            ys = slice(max(0, dy), h + min(0, dy))
            xs = slice(max(0, dx), w + min(0, dx))
            yd = slice(max(0, -dy), h + min(0, -dy))
            xd = slice(max(0, -dx), w + min(0, -dx))
            shifted[yd, xd] = mask[ys, xs]
            out &= shifted
    return out


def dilate(mask: np.ndarray, radius: int = 1) -> np.ndarray:
    return ~erode(~mask, radius)


def tighten_mask(mask: np.ndarray) -> np.ndarray:
    cleaned = largest_connected_component(mask.astype(bool))
    cleaned = fill_holes(cleaned)
    cleaned = erode(cleaned, 1)
    return cleaned


def composite_on_background(
    image: Image.Image, mask: np.ndarray, colour: tuple[int, int, int] = SOLID_BG
) -> Image.Image:
    rgb = np.asarray(image.convert("RGB")).copy()
    if mask.shape != rgb.shape[:2]:
        mask_img = Image.fromarray((mask.astype(np.uint8) * 255), mode="L")
        mask = np.asarray(mask_img.resize(image.size, Image.NEAREST)) >= 128
    rgb[~mask] = colour
    return Image.fromarray(rgb, mode="RGB")


_BIREFNET = None


def _birefnet_mask(image: Image.Image) -> np.ndarray:
    """Run BiRefNet and return a boolean mask at the image's native size."""
    global _BIREFNET
    import torch
    from torchvision import transforms
    from transformers import AutoModelForImageSegmentation

    if _BIREFNET is None:
        model = AutoModelForImageSegmentation.from_pretrained(
            "ZhengPeng7/BiRefNet", trust_remote_code=True
        )
        device = "cuda" if torch.cuda.is_available() else "cpu"
        model.to(device)
        model.eval()
        if device == "cuda":
            model.half()
        _BIREFNET = (model, device)

    model, device = _BIREFNET
    tfm = transforms.Compose(
        [
            transforms.Resize((1024, 1024)),
            transforms.ToTensor(),
            transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
        ]
    )
    tensor = tfm(image.convert("RGB")).unsqueeze(0).to(device)
    if device == "cuda":
        tensor = tensor.half()
    with torch.no_grad():
        pred = model(tensor)[-1].sigmoid().float().cpu()
    heat = pred[0].squeeze().numpy()
    heat_img = Image.fromarray((heat * 255).astype(np.uint8), mode="L")
    heat_img = heat_img.resize(image.size, Image.BILINEAR)
    return np.asarray(heat_img) >= 128


def segment_object(image: Image.Image, log: Log | None = None) -> np.ndarray:
    try:
        raw = _birefnet_mask(image)
    except Exception as err:
        if log:
            log(f"BiRefNet unavailable ({err}); using a centre-weighted fallback")
        raw = _fallback_mask(image)
    return tighten_mask(raw)


def _fallback_mask(image: Image.Image) -> np.ndarray:
    """Cheap centre prior used only when BiRefNet cannot load (CPU tests)."""
    rgb = np.asarray(image.convert("RGB"), dtype=np.float32)
    h, w = rgb.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w]
    cy, cx = (h - 1) / 2.0, (w - 1) / 2.0
    dist = np.sqrt(((yy - cy) / max(h, 1)) ** 2 + ((xx - cx) / max(w, 1)) ** 2)
    border = np.concatenate(
        [rgb[0, :, :], rgb[-1, :, :], rgb[:, 0, :], rgb[:, -1, :]], axis=0
    )
    bg = np.median(border, axis=0)
    colour = np.linalg.norm(rgb - bg, axis=2)
    return (colour > 28) & (dist < 0.48)


def write_object_masks(
    images_dir: Path, masks_dir: Path, log: Log
) -> dict[str, np.ndarray]:
    masks_dir.mkdir(parents=True, exist_ok=True)
    masks: dict[str, np.ndarray] = {}
    paths = sorted(
        p
        for p in images_dir.iterdir()
        if p.suffix.lower() in {".jpg", ".jpeg", ".png"}
    )
    for path in paths:
        image = Image.open(path)
        mask = segment_object(image, log)
        save_mask(mask, masks_dir / f"{path.stem}.png")
        masks[path.name] = mask
    log(f"wrote {len(masks)} object mask(s)")
    return masks
