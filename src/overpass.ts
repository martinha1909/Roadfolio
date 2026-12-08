export type OverpassElement = {
  type: string;
  id: number;
  nodes?: number[];
  geometry?: { lon: number; lat: number }[];
  lon?: number;
  center?: { lon: number; lat: number };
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
  useGet = false,
): Promise<OverpassElement[]> {
  const endpoint = new URL(countryCode === 'CA' || countryCode === 'US'
    ? 'https://ovp.dresel.systems/api-na/interpreter'
    : 'https://overpass.private.coffee/api/interpreter');
  const request = new URLSearchParams({ data: `[out:json][timeout:${useGet ? 8 : 12}];\n${query}` });
  if (useGet) endpoint.search = request.toString();
  const response = await fetch(endpoint, useGet
    ? { signal, headers: { 'User-Agent': 'Roadfolio atlas editor' } }
    : { method: 'POST', body: request, signal });
  if (!response.ok) throw new Error(`Overpass returned HTTP ${response.status}`);
  const data = await response.json() as { elements?: OverpassElement[]; remark?: string } | null;
  if (!Array.isArray(data?.elements) || data.remark) throw new Error('Incomplete Overpass response');
  return data.elements;
}
