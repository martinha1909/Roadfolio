export type Coordinates = [longitude: number, latitude: number];

export type OverpassElement = {
  type: string;
  id: number;
  nodes?: number[];
  geometry?: { lon: number; lat: number }[];
  lon?: number;
  lat?: number;
  tags?: Record<string, string>;
};

export function connectedRoadQuery(wayIds: readonly number[], name: string): string {
  return `way(id:${wayIds.join(',')})["highway"]["name"];
complete(256) {
  >;
  way(bn)["highway"]["name"=${JSON.stringify(name)}];
};`;
}

export async function fetchOverpass(
  query: string,
  countryCode: string | undefined,
  signal: AbortSignal,
): Promise<OverpassElement[]> {
  const endpoint = countryCode === 'CA' || countryCode === 'US'
    ? 'https://ovp.dresel.systems/api-na/interpreter'
    : 'https://overpass.private.coffee/api/interpreter';
  const response = await fetch(endpoint, {
    method: 'POST',
    body: new URLSearchParams({ data: `[out:json][timeout:12];\n${query}` }),
    signal,
  });
  if (!response.ok) throw new Error(`Overpass returned HTTP ${response.status}`);
  const data = await response.json() as { elements?: OverpassElement[]; remark?: string } | null;
  if (!Array.isArray(data?.elements) || data.remark) throw new Error('Incomplete Overpass response');
  return data.elements;
}
