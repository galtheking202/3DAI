"""
Fine-tune a saved gsplat checkpoint for a few thousand extra steps.

gsplat's `--ckpt` flag is eval-only, so this wrapper loads the splat weights,
rebuilds the runner, and continues training on the updated COLMAP dataset.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--trainer", required=True)
    parser.add_argument("--data-dir", required=True)
    parser.add_argument("--result-dir", required=True)
    parser.add_argument("--ckpt", required=True)
    parser.add_argument("--steps", type=int, default=2800)
    args = parser.parse_args()

    trainer_dir = str(Path(args.trainer).resolve().parent)
    if trainer_dir not in sys.path:
        sys.path.insert(0, trainer_dir)

    import torch
    from simple_trainer import Config, Runner  # type: ignore

    cfg = Config(
        disable_viewer=True,
        data_dir=args.data_dir,
        data_factor=1,
        result_dir=args.result_dir,
        max_steps=args.steps,
        save_ply=True,
        ply_steps=[args.steps],
        save_steps=[args.steps],
        pose_opt=True,
        post_processing="bilateral_grid",
    )
    runner = Runner(0, 0, 1, cfg)
    ckpt = torch.load(args.ckpt, map_location=runner.device, weights_only=False)
    splats = ckpt["splats"]
    for key, tensor in splats.items():
        if key in runner.splats:
            runner.splats[key] = torch.nn.Parameter(tensor.to(runner.device))
    runner.train()


if __name__ == "__main__":
    main()
