"""Shared Web Mercator grid and output helpers for the regional raster builds."""

import json
import math
from pathlib import Path
import tempfile

from rasterio.transform import from_origin

TILE_SIZE = 512
HALF_WORLD = 20_037_508.342789244


def grid(bounds, zoom):
    west, south, east, north = bounds
    size = TILE_SIZE * 2 ** zoom
    resolution = 2 * HALF_WORLD / size
    x0 = max(0, math.floor((west + HALF_WORLD) / resolution))
    x1 = min(size, math.ceil((east + HALF_WORLD) / resolution))
    y0 = max(0, math.floor((HALF_WORLD - north) / resolution))
    y1 = min(size, math.ceil((HALF_WORLD - south) / resolution))
    return x0, y0, x1, y1, resolution


def transform(x, y, resolution):
    return from_origin(x * resolution - HALF_WORLD, HALF_WORLD - y * resolution,
                       resolution, resolution)


def tile_windows(target):
    x0, y0, x1, y1, _ = target
    for x in range(x0 // TILE_SIZE, (x1 - 1) // TILE_SIZE + 1):
        tile_x = x * TILE_SIZE
        left, right = max(x0, tile_x), min(x1, tile_x + TILE_SIZE)
        for y in range(y0 // TILE_SIZE, (y1 - 1) // TILE_SIZE + 1):
            tile_y = y * TILE_SIZE
            top, bottom = max(y0, tile_y), min(y1, tile_y + TILE_SIZE)
            tile_rows = slice(top - tile_y, bottom - tile_y)
            tile_columns = slice(left - tile_x, right - tile_x)
            source_rows = slice(top - y0, bottom - y0)
            source_columns = slice(left - x0, right - x0)
            yield x, y, (tile_rows, tile_columns), (source_rows, source_columns)


def write_manifest(path, manifest):
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as file:
        file.write(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")
    staged = Path(file.name)
    staged.chmod(0o644)
    staged.replace(path)
