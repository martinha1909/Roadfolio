#!/usr/bin/env python3
"""Build versioned, attributed XYZ land-cover tiles from ESA WorldCover 2021."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import math
from pathlib import Path
import re
import tempfile
from time import monotonic
from urllib.parse import urlencode
from urllib.request import urlopen
from xml.etree import ElementTree

import numpy as np
from PIL import Image
import rasterio
from rasterio.enums import Resampling
from rasterio.transform import from_origin
from rasterio.warp import reproject, transform_bounds

ROOT = Path(__file__).resolve().parents[1]
SOURCE = "https://esa-worldcover.s3.eu-central-1.amazonaws.com/"
PREFIX = "v200/2021/map/"
ATTRIBUTION = ("© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel "
               "data (2021) processed by ESA WorldCover consortium")
CLASSES = {
    10: "forest", 20: "shrubland", 30: "grass", 40: "farmland", 50: "developed",
    60: "background", 70: "snow", 90: "wetland", 95: "forest", 100: "moss",
}
TILE_SIZE = 512
HALF_WORLD = 20_037_508.342789244


def catalog(bounds):
    west, south, east, north = bounds
    page = {"list-type": 2, "prefix": PREFIX}
    while True:
        with urlopen(SOURCE + "?" + urlencode(page), timeout=30) as response:
            listing = ElementTree.fromstring(response.read())
        for key in listing.findall(".//{*}Key"):
            match = re.search(r"_([NS])(\d{2})([EW])(\d{3})_Map\.tif$", key.text)
            if not match:
                continue
            ns, lat, ew, lon = match.groups()
            lat = int(lat) * (1 if ns == "N" else -1)
            lon = int(lon) * (1 if ew == "E" else -1)
            if west < lon + 3 and east > lon and south < lat + 3 and north > lat:
                yield SOURCE + key.text
        next_page = listing.findtext("{*}NextContinuationToken")
        if not next_page:
            break
        page["continuation-token"] = next_page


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


def project_source(url, target, zoom):
    x0, y0, x1, y1, resolution = target
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MAX_RETRY=3,
                      GDAL_HTTP_RETRY_DELAY=1, GDAL_HTTP_TIMEOUT=30, GDAL_CACHEMAX=64_000_000):
        with rasterio.open(url) as source:
            full_grid = grid(transform_bounds(source.crs, "EPSG:3857", *source.bounds), zoom)
            left, top, right, bottom, _ = full_grid
            left, top = max(left, x0), max(top, y0)
            right, bottom = min(right, x1), min(bottom, y1)
            if left >= right or top >= bottom:
                return None
            ratio = min(source.width / (full_grid[2] - full_grid[0]),
                        source.height / (full_grid[3] - full_grid[1]))
            factor = max([1, *(f for f in source.overviews(1) if f <= ratio)])
            data = source.read(1, out_shape=(math.ceil(source.height / factor),
                                             math.ceil(source.width / factor)))
            source_transform = source.transform * source.transform.scale(
                source.width / data.shape[1], source.height / data.shape[0])
            patch = np.zeros((bottom - top, right - left), dtype=np.uint8)
            reproject(data, patch, src_transform=source_transform, src_crs=source.crs,
                      dst_transform=transform(left, top, resolution), dst_crs="EPSG:3857",
                      src_nodata=0, dst_nodata=0, resampling=Resampling.mode)
            return left - x0, top - y0, patch


def write_tiles(directory, zoom, data, target, lookup, palette):
    x0, y0, x1, y1, _ = target
    count, size = 0, 0
    for x in range(x0 // TILE_SIZE, (x1 - 1) // TILE_SIZE + 1):
        column = directory / str(zoom) / str(x)
        column.mkdir(parents=True, exist_ok=True)
        tile_x = x * TILE_SIZE
        left, right = max(x0, tile_x), min(x1, tile_x + TILE_SIZE)
        for y in range(y0 // TILE_SIZE, (y1 - 1) // TILE_SIZE + 1):
            tile_y = y * TILE_SIZE
            top, bottom = max(y0, tile_y), min(y1, tile_y + TILE_SIZE)
            pixels = np.zeros((TILE_SIZE, TILE_SIZE), dtype=np.uint8)
            pixels[top - tile_y:bottom - tile_y, left - tile_x:right - tile_x] = lookup[
                data[top - y0:bottom - y0, left - x0:right - x0]]
            # A transparent tile also represents valid no-data inside the published bounds.
            image = Image.fromarray(pixels).convert("P")
            image.putpalette(palette)
            path = column / f"{y}.png"
            image.save(path, bits=4, transparency=0)
            count += 1
            size += path.stat().st_size
    return count, size


def build_tiles(output, bounds, minzoom, maxzoom, colors, jobs):
    started = monotonic()
    projected = transform_bounds("EPSG:4326", "EPSG:3857", *bounds)
    base_grid = grid(projected, maxzoom)
    x0, y0, x1, y1, resolution = base_grid
    if (y1 - y0) * (x1 - x0) > 2 ** 30:
        raise ValueError("This mosaic is too large for a regional build. Reduce the bounds or maximum zoom.")
    base = np.zeros((y1 - y0, x1 - x0), dtype=np.uint8)
    sources = sorted(catalog(bounds))
    if not sources:
        raise ValueError("No WorldCover source tiles intersect the requested bounds.")
    print(f"Reading {len(sources)} WorldCover source tiles at overview resolution.", flush=True)
    with ThreadPoolExecutor(max_workers=jobs) as pool:
        patches = pool.map(lambda url: project_source(url, base_grid, maxzoom), sources)
        for i, patch in enumerate(patches, start=1):
            if patch:
                x, y, data = patch
                height, width = data.shape
                section = base[y:y + height, x:x + width]
                np.copyto(section, data, where=data != 0)
            if i % 10 == 0 or i == len(sources):
                print(f"Projected {i}/{len(sources)} source tiles.", flush=True)

    lookup = np.zeros(256, dtype=np.uint8)
    # WorldCover water is transparent so the basemap supplies the shorelines at every zoom.
    palette = [0, 0, 0]
    for index, (code, name) in enumerate(CLASSES.items(), start=1):
        lookup[code] = index
        palette.extend(bytes.fromhex(colors[name].removeprefix("#")))
    sizes = {}
    for zoom in range(minzoom, maxzoom + 1):
        target = grid(projected, zoom)
        if zoom == maxzoom:
            data = base
        else:
            left, top, right, bottom, pixel_size = target
            data = np.zeros((bottom - top, right - left), dtype=np.uint8)
            reproject(base, data, src_transform=transform(x0, y0, resolution), src_crs="EPSG:3857",
                      dst_transform=transform(left, top, pixel_size), dst_crs="EPSG:3857",
                      src_nodata=0, dst_nodata=0, resampling=Resampling.mode)
        count, size = write_tiles(output, zoom, data, target, lookup, palette)
        sizes[str(zoom)] = {"tiles": count, "bytes": size}
        print(f"z{zoom}: {count:,} tiles, {size / 2 ** 20:.2f} MiB", flush=True)
    return {"sourceTiles": len(sources), "buildSeconds": round(monotonic() - started, 1),
            "byZoom": sizes, "tiles": sum(z["tiles"] for z in sizes.values()),
            "bytes": sum(z["bytes"] for z in sizes.values())}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bounds", nargs=4, type=float, metavar=("WEST", "SOUTH", "EAST", "NORTH"),
                        default=[-85, 41, -55, 63])
    parser.add_argument("--minzoom", type=int, default=4)
    parser.add_argument("--maxzoom", type=int, default=9)
    parser.add_argument("--jobs", type=int, default=4)
    parser.add_argument("--output", type=Path, default=ROOT / "public" / "land-cover")
    args = parser.parse_args()
    west, south, east, north = args.bounds
    if not (-180 <= west < east <= 180 and -85.0511 <= south < north <= 85.0511):
        parser.error("Use increasing bounds within the Web Mercator extent.")
    if not (0 <= args.minzoom <= args.maxzoom <= 14 and args.jobs > 0):
        parser.error("Use zoom levels 0–14 in increasing order and at least one worker.")

    palette = (ROOT / "src" / "land-cover-palette.json").read_bytes()
    digest = hashlib.sha256(palette + Path(__file__).read_bytes() + json.dumps(
        [args.bounds, args.minzoom, args.maxzoom]).encode()).hexdigest()[:12]
    version = f"worldcover-2021-v200-{digest}"
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    dataset = output / version
    if not dataset.exists():
        with tempfile.TemporaryDirectory(prefix=".worldcover-", dir=output.parent) as temporary:
            stage = Path(temporary) / version
            stage.mkdir()
            stats = build_tiles(stage, args.bounds, args.minzoom, args.maxzoom, json.loads(palette), args.jobs)
            (stage / "build-stats.json").write_text(json.dumps(stats, indent=2) + "\n")
            stage.rename(dataset)

    manifest = {
        "tilejson": "3.0.0", "name": "ESA WorldCover 2021", "version": version, "scheme": "xyz",
        "tiles": [f"{version}/{{z}}/{{x}}/{{y}}.png"], "bounds": args.bounds,
        "minzoom": args.minzoom, "maxzoom": args.maxzoom, "tileSize": TILE_SIZE,
        "attribution": (f'<a href="https://esa-worldcover.org/en/data-access#license" '
                        f'title="{ATTRIBUTION}" aria-label="{ATTRIBUTION}">© ESA WorldCover 2021</a>'),
    }
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=output, delete=False) as file:
        file.write(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")
    manifest_path = Path(file.name)
    manifest_path.chmod(0o644)
    manifest_path.replace(output / "worldcover.json")
    print((dataset / "build-stats.json").read_text(), flush=True)


if __name__ == "__main__":
    main()
