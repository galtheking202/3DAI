"""CPU unit tests for object-only mask tightening and COLMAP helpers."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

import numpy as np

from colmap_io import Point3D, write_points3d, read_points3d
from masking import (
    erode,
    fill_holes,
    largest_connected_component,
    tighten_mask,
)


class MaskTightenTests(unittest.TestCase):
    def test_largest_component_drops_clutter(self):
        mask = np.zeros((20, 20), dtype=bool)
        mask[2:10, 2:10] = True
        mask[15:18, 15:18] = True
        kept = largest_connected_component(mask)
        self.assertTrue(kept[5, 5])
        self.assertFalse(kept[16, 16])

    def test_fill_holes(self):
        mask = np.zeros((12, 12), dtype=bool)
        mask[2:10, 2:10] = True
        mask[5:7, 5:7] = False
        filled = fill_holes(mask)
        self.assertTrue(filled[5, 5])
        self.assertFalse(filled[0, 0])

    def test_erode_strips_fringe(self):
        mask = np.zeros((9, 9), dtype=bool)
        mask[2:7, 2:7] = True
        eroded = erode(mask, 1)
        self.assertTrue(eroded[4, 4])
        self.assertFalse(eroded[2, 2])

    def test_tighten_pipeline(self):
        mask = np.zeros((16, 16), dtype=bool)
        mask[3:13, 3:13] = True
        mask[7:9, 7:9] = False
        mask[0:2, 0:2] = True
        out = tighten_mask(mask)
        self.assertFalse(out[0, 0])
        self.assertTrue(out[8, 8])


class ColmapIoTests(unittest.TestCase):
    def test_points_roundtrip(self):
        pts = [
            Point3D(
                id=1,
                xyz=np.array([0.1, 0.2, 0.3]),
                rgb=np.array([10, 20, 30]),
                error=0.4,
                track=[(1, 0), (2, 3)],
            )
        ]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "points3D.txt"
            write_points3d(path, pts)
            loaded = read_points3d(path)
        self.assertEqual(len(loaded), 1)
        self.assertEqual(loaded[0].id, 1)
        self.assertEqual(loaded[0].track, [(1, 0), (2, 3)])


if __name__ == "__main__":
    unittest.main()
