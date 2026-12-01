#!/usr/bin/env python3
"""Render a regional relief pyramid from a Mapterhorn PMTiles extract."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256, file_digest
from io import BytesIO
import json
import math
from pathlib import Path
import tempfile
from time import monotonic

import numpy as np
from PIL import Image
from pmtiles.reader import MmapSource, Reader
from rasterio.enums import Resampling
from rasterio.warp import reproject, transform_bounds
from scipy.ndimage import gaussian_filter, uniform_filter

import raster_tiles
from raster_tiles import TILE_SIZE, HALF_WORLD, grid, tile_windows, transform, write_manifest

ROOT = Path(__file__).resolve().parents[1]
MERCATOR_LIMIT = 85.0511
DEFAULT_BOUNDS = [-85, 40.5, -55, 62]
# These tones are applied over the land-cover palette at partial opacity.
ELEVATION_STOPS = [0, 130, 300, 560, 900, 1350, 2200, 4100, 6500]
TINTS = [
    [213, 230, 225, .12], [220, 232, 220, .08], [220, 220, 199, .03],
    [186, 164, 125, .18], [167, 143, 112, .25], [156, 139, 125, .30],
    [166, 159, 157, .32], [198, 202, 206, .31], [232, 235, 237, .32],
]
SHADOW = np.array([79, 88, 84], dtype=np.float32)
HIGHLIGHT = np.array([249, 240, 219], dtype=np.float32)


def mercator(bounds):
    return transform_bounds("EPSG:4326", "EPSG:3857", *bounds)


def buffered_bounds(bounds):
    west, south, east, north = bounds
    return [max(-180, west - 1), max(-MERCATOR_LIMIT, south - 1),
            min(180, east + 1), min(MERCATOR_LIMIT, north + 1)]


def smoothstep(a, b, values):
    position = np.clip((values - a) / (b - a), 0, 1)
    return position * position * (3 - 2 * position)


def read_dem(archive, target, zoom):
    x0, y0, x1, y1, _ = target
    if (x1 - x0) * (y1 - y0) > 220_000_000:
        raise ValueError("Reduce the bounds or maximum zoom for this regional build.")
    elevation = np.zeros((y1 - y0, x1 - x0), dtype=np.float32)
    counts = {"demTiles": 0, "absentTiles": 0}
    for x, y, tile, destination in tile_windows(target):
        payload = archive.get(zoom, x, y)
        if payload is None:
            # The planet archive omits tiles with no elevation, such as open ocean.
            counts["absentTiles"] += 1
            continue
        with Image.open(BytesIO(payload)) as image:
            if image.size != (TILE_SIZE, TILE_SIZE):
                raise ValueError("Expected 512-pixel Terrarium elevation tiles.")
            red, green, blue = np.asarray(image.convert("RGB"), dtype=np.float32).transpose(2, 0, 1)
        elevation[destination] = (256 * red[tile] + green[tile] + blue[tile] / 256) - 32768
        counts["demTiles"] += 1
    if counts["demTiles"] == 0:
        raise ValueError(f"The extract has no elevation at zoom {zoom} within the requested bounds.")
    return elevation, counts


def elevation_at_zoom(base, base_grid, target):
    if target == base_grid:
        return base
    x, y, _, _, resolution = base_grid
    x0, y0, x1, y1, pixel_size = target
    result = np.empty((y1 - y0, x1 - x0), dtype=np.float32)
    reproject(base, result, src_transform=transform(x, y, resolution), src_crs="EPSG:3857",
              dst_transform=transform(x0, y0, pixel_size), dst_crs="EPSG:3857", resampling=Resampling.average)
    return result


def illumination(surface, pixel_distance, gain):
    if min(surface.shape) < 2:
        return np.zeros_like(surface)
    south, east = np.gradient(surface)
    # Dominant north-west light with weaker cross-light from the other faces.
    east /= pixel_distance
    south /= pixel_distance
    return (0.68 * np.tanh(gain * (east + south)) +
            0.19 * np.tanh(gain * (south - east)) +
            0.13 * np.tanh(gain * (east - south * 0.7)))


def relief_fields(elevation, pixel_distance, midpoint):
    large = gaussian_filter(elevation, max(0.65, 10_000 / midpoint))
    middle = gaussian_filter(elevation, max(0.45, 2_000 / midpoint))
    window = max(3, 2 * round(5_000 / midpoint) + 1)
    local_mean = uniform_filter(elevation, window)
    variance = uniform_filter(elevation * elevation, window) - local_mean * local_mean
    rugged = smoothstep(16, 210, np.sqrt(np.maximum(variance, 0)))
    del variance, local_mean
    # Live hillshade supplies the fine detail. Add mid-scale contrast in rugged areas.
    regional = illumination(large, pixel_distance, 18)
    medium = illumination(middle, pixel_distance, 7)
    light = 0.72 * regional + (0.08 + 0.24 * rugged) * medium
    broad_elevation = 0.72 * large + 0.28 * middle
    return light, broad_elevation


def color_tile(light, elevation_height, raw_elevation, edge):
    dark = np.clip(-light * .23, 0, .16)
    bright = np.clip(light * .22, 0, .17)
    shade_alpha = dark + bright
    tint_alpha = np.interp(elevation_height, ELEVATION_STOPS, [band[3] for band in TINTS])
    tint_weight = tint_alpha * (1 - shade_alpha)
    alpha = tint_weight + shade_alpha
    rgb = np.empty((*alpha.shape, 4), dtype=np.uint8)
    for channel in range(3):
        tint = np.interp(elevation_height, ELEVATION_STOPS, [band[channel] for band in TINTS])
        rgb[..., channel] = np.rint(
            (tint * tint_weight + SHADOW[channel] * dark + HIGHLIGHT[channel] * bright) / alpha)
    rgb[..., 3] = np.rint(255 * alpha * edge * smoothstep(-1, 7, raw_elevation))
    return rgb


def write_zoom(directory, zoom, base, base_grid, target, output, jobs):
    elevation = elevation_at_zoom(base, base_grid, target)
    x, y, _, y_end, resolution = target
    x0, y0, x1, y1, _ = output
    northing = HALF_WORLD - (np.arange(y, y_end, dtype=np.float64) + 0.5) * resolution
    ground_distance = (resolution / np.cosh(northing * math.pi / HALF_WORLD)).astype(np.float32)[:, None]
    midpoint = float(ground_distance.mean())
    # Pad each strip by the coarsest filter's full radius to avoid tile seams.
    padding = math.ceil(4 * max(0.65, 10_000 / midpoint)) + 2
    # Feather the regional boundary while keeping all processing on a buffered DEM.
    xx = np.arange(x1 - x0, dtype=np.float32)
    yy = np.arange(y1 - y0, dtype=np.float32)
    edge_x = smoothstep(0, 60_000 / resolution, np.minimum(xx, len(xx) - 1 - xx))
    edge_y = smoothstep(0, 60_000 / resolution, np.minimum(yy, len(yy) - 1 - yy))

    sizes = []
    with ThreadPoolExecutor(max_workers=jobs) as pool:
        for tile_row in range(y0 // TILE_SIZE, (y1 - 1) // TILE_SIZE + 1, 3):
            top = max(y0, tile_row * TILE_SIZE)
            bottom = min(y1, (tile_row + 3) * TILE_SIZE)
            padded_top, padded_bottom = max(y, top - padding), min(y_end, bottom + padding)
            dem_rows = slice(padded_top - y, padded_bottom - y)
            fields = relief_fields(elevation[dem_rows], ground_distance[dem_rows], midpoint)
            pixels = (slice(top - padded_top, bottom - padded_top), slice(x0 - x, x1 - x))
            light, broad = (field[pixels] for field in fields)
            raw = elevation[top - y:bottom - y, x0 - x:x1 - x]
            strip_edge = edge_y[top - y0:bottom - y0]

            def encode(window):
                tx, ty, tile, portion = window
                rows, columns = portion
                edge = strip_edge[rows, None] * edge_x[None, columns]
                baked = np.zeros((TILE_SIZE, TILE_SIZE, 4), dtype=np.uint8)
                baked[tile] = color_tile(light[portion], broad[portion], raw[portion], edge)
                path = directory / str(zoom) / str(tx) / f"{ty}.webp"
                path.parent.mkdir(parents=True, exist_ok=True)
                Image.fromarray(baked).save(path, quality=80, method=3)
                return path.stat().st_size

            sizes.extend(pool.map(encode, tile_windows((x0, top, x1, bottom, resolution))))
            del fields, light, broad
    print(f"z{zoom}: {len(sizes):,} tiles, {sum(sizes) / 2 ** 20:.2f} MiB", flush=True)
    return {"tiles": len(sizes), "bytes": sum(sizes)}


def build(archive, stage, bounds, minzoom, maxzoom, jobs):
    start = monotonic()
    padded_bounds = mercator(buffered_bounds(bounds))
    base_grid = grid(padded_bounds, maxzoom)
    projected = mercator(bounds)
    base, counts = read_dem(archive, base_grid, maxzoom)
    print(f"Decoded {counts['demTiles']} elevation tiles.", flush=True)
    by_zoom = {}
    for zoom in range(minzoom, maxzoom + 1):
        by_zoom[str(zoom)] = write_zoom(stage, zoom, base, base_grid, grid(padded_bounds, zoom),
                                       grid(projected, zoom), jobs)
    return {**counts, "buildSeconds": round(monotonic() - start, 1), "byZoom": by_zoom,
            "tiles": sum(level["tiles"] for level in by_zoom.values()),
            "bytes": sum(level["bytes"] for level in by_zoom.values())}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dem", type=Path, help="Regional Mapterhorn PMTiles extract with a one-degree buffer")
    parser.add_argument("--bounds", nargs=4, type=float, default=DEFAULT_BOUNDS)
    parser.add_argument("--minzoom", type=int, default=4)
    parser.add_argument("--maxzoom", type=int, default=8)
    parser.add_argument("--jobs", type=int, default=4)
    parser.add_argument("--output", type=Path, default=ROOT / "public" / "terrain-relief")
    args = parser.parse_args()
    west, south, east, north = args.bounds
    if not (-180 <= west < east <= 180 and -MERCATOR_LIMIT <= south < north <= MERCATOR_LIMIT):
        parser.error("Use increasing bounds within the Web Mercator extent.")
    if not (0 <= args.minzoom <= args.maxzoom <= 12 and args.jobs > 0):
        parser.error("Use increasing zoom levels between 0 and 12, and at least one worker.")

    with args.dem.open("rb") as source:
        archive = Reader(MmapSource(source))
        header = archive.header()
        west, south, east, north = buffered_bounds(args.bounds)
        if not (header["min_zoom"] <= args.maxzoom <= header["max_zoom"] and
                header["min_lon_e7"] / 1e7 <= west < east <= header["max_lon_e7"] / 1e7 and
                header["min_lat_e7"] / 1e7 <= south < north <= header["max_lat_e7"] / 1e7):
            parser.error("The DEM extract must cover these bounds and their one-degree buffer at the requested maximum zoom.")
        source.seek(0)
        digest = sha256(file_digest(source, "sha256").digest() + Path(__file__).read_bytes() +
                        Path(raster_tiles.__file__).read_bytes() +
                        json.dumps([args.bounds, args.minzoom, args.maxzoom]).encode()).hexdigest()[:12]
        version = f"mapterhorn-relief-{digest}"
        output = args.output.resolve()
        output.mkdir(parents=True, exist_ok=True)
        dataset = output / version
        if not dataset.exists():
            with tempfile.TemporaryDirectory(prefix=".terrain-relief-", dir=output.parent) as temporary:
                stage = Path(temporary) / version
                stage.mkdir()
                stats = build(archive, stage, args.bounds, args.minzoom, args.maxzoom, args.jobs)
                (stage / "build-stats.json").write_text(json.dumps(stats, indent=2) + "\n")
                stage.rename(dataset)
    write_manifest(output / "relief.json", {
        "tilejson": "3.0.0", "name": "Roadfolio regional relief (Mapterhorn)", "version": version,
        "scheme": "xyz", "tiles": [f"{version}/{{z}}/{{x}}/{{y}}.webp"], "bounds": args.bounds,
        "minzoom": args.minzoom, "maxzoom": args.maxzoom, "tileSize": TILE_SIZE,
        "attribution": '<a href="https://mapterhorn.com/attribution">© Mapterhorn</a>',
    })
    print((dataset / "build-stats.json").read_text(), flush=True)


if __name__ == "__main__":
    main()
