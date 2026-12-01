import type { RasterSourceSpecification } from 'maplibre-gl';

type RasterManifest = Required<Pick<RasterSourceSpecification, 'tiles' | 'bounds' | 'minzoom' | 'maxzoom' | 'tileSize' | 'attribution'>>;

export async function loadRegionalRaster(path: string) {
  const manifest = new URL(path, document.baseURI);
  const response = await fetch(manifest);
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return;
  const { tiles, bounds, minzoom, maxzoom, tileSize, attribution } = await response.json() as RasterManifest;
  return {
    type: 'raster', scheme: 'xyz', bounds, minzoom, maxzoom, tileSize, attribution,
    tiles: tiles.map(tile => new URL(tile, manifest).href.replace(/%7B([xyz])%7D/g, '{$1}')),
  } as const satisfies RasterSourceSpecification;
}
