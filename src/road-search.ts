export const roadNameSearchRadius = 850_000;

const provincialNetworks = {
  qc: { province: 'Québec', networks: ['CA:QC:R', 'CA:QC:A'] },
  on: { province: 'Ontario', networks: ['CA:ON:primary', 'CA:ON:primary:Toll'] },
} as const;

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

export function numberedHighwayQuery(query: string) {
  const [title, ...qualifiers] = query.split(',').map(normalizeRoadName);
  const prefixed = /^(qc|on) (\d{1,4}[a-z]?)$/.exec(title);
  const named = /^(route|highway|autoroute) (\d{1,4}[a-z]?)$/.exec(title);
  const qualifier = qualifiers.find(part => /^(quebec|qc|ontario|on)$/.test(part));
  const province = prefixed?.[1] ?? (qualifier === 'quebec' ? 'qc' : qualifier === 'ontario' ? 'on' : qualifier);
  const match = prefixed ?? named;
  if (!match || (province !== 'qc' && province !== 'on')) return;
  const system = provincialNetworks[province];
  const networks = named?.[1] === 'autoroute' ? system.networks.filter(network => network === 'CA:QC:A') : system.networks;
  if (!networks.length) return;
  return { ref: match[2].toUpperCase(), networks, detail: `${system.province}, Canada`, countryCode: 'CA' };
}

export function namedRoadQuery(query: string): string | undefined {
  const name = expandRoadAbbreviations(query.split(',')[0].trim());
  const normalized = normalizeRoadName(name);
  if (name.length > 100) return;
  if (!/^(?:(?:route|autoroute|chemin|rang|rue|boulevard|avenue) .+|.+ (?:road|highway|street|avenue|drive|lane|boulevard|way|trail))$/.test(normalized)) return;
  if (/^(?:route|autoroute) \d+[a-z]?$| (?:de|du|des|la|le|les|of|the)$/.test(normalized)) return;
  return name;
}
