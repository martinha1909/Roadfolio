export const roadNameSearchRadius = 850_000;

export function expandRoadAbbreviations(query: string): string {
  return query.replace(/^rte\.?(?=\s)/i, 'Route')
    .replace(/^chem\.?(?=\s)/i, 'Chemin')
    .replace(/\s(rd|hwy)\.?(?=\s*(?:,|$))/i, (_, abbreviation: string) =>
      abbreviation.toLowerCase() === 'rd' ? ' Road' : ' Highway');
}

export function normalizeRoadName(name: string): string {
  return expandRoadAbbreviations(name.trim()).normalize('NFD').replace(/\p{Diacritic}/gu, '')
    .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function namedRoadQuery(query: string): string | undefined {
  const name = expandRoadAbbreviations(query.split(',')[0].trim());
  const normalized = normalizeRoadName(name);
  if (name.length > 100) return;
  if (!/^(?:(?:route|autoroute|chemin|rang|rue|boulevard|avenue) .+|.+ (?:road|highway|street|avenue|drive|lane|boulevard|way|trail))$/.test(normalized)) return;
  if (/^(?:route|autoroute) \d+[a-z]?$| (?:de|du|des|la|le|les|of|the)$/.test(normalized)) return;
  return name;
}
