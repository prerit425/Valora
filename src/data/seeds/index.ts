import { seedPackSchema } from '@/lib/types';
import type { Mode, SeedPack, Stream, ValoraNode } from '@/lib/types';

import historyDeepDive from './history-deep-dive.json';
import historyExplore from './history-explore.json';
import psychologyDeepDive from './psychology-deep-dive.json';
import psychologyExplore from './psychology-explore.json';
import scienceDeepDive from './science-deep-dive.json';
import scienceExplore from './science-explore.json';
import technologyDeepDive from './technology-deep-dive.json';
import technologyExplore from './technology-explore.json';

const RAW_PACKS = {
  psychology: { 'deep-dive': psychologyDeepDive, explore: psychologyExplore },
  history: { 'deep-dive': historyDeepDive, explore: historyExplore },
  science: { 'deep-dive': scienceDeepDive, explore: scienceExplore },
  technology: { 'deep-dive': technologyDeepDive, explore: technologyExplore },
} satisfies Record<Stream, Record<Mode, unknown>>;

const validatedCache = new Map<string, SeedPack>();

/** Returns a schema-validated seed pack. Validation happens once per pack. */
export function getSeedPack(stream: Stream, mode: Mode): SeedPack {
  const key = `${stream}:${mode}`;
  const cached = validatedCache.get(key);
  if (cached) return cached;

  const parsed = seedPackSchema.parse(RAW_PACKS[stream][mode]);
  validatedCache.set(key, parsed);
  return parsed;
}

export function allSeedPacks(): SeedPack[] {
  const packs: SeedPack[] = [];
  for (const stream of Object.keys(RAW_PACKS) as Stream[]) {
    for (const mode of Object.keys(RAW_PACKS[stream]) as Mode[]) {
      packs.push(getSeedPack(stream, mode));
    }
  }
  return packs;
}

export function normalizeTitle(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export interface AliasScope {
  stream: Stream;
  mode?: Mode;
}

const canonicalIds = new Set<string>();
const aliasesByPack = new Map<string, Map<string, string>>();
const aliasesByStream = new Map<string, Map<string, string>>();

function addAlias(map: Map<string, string>, key: string, id: string): void {
  if (key && !map.has(key)) map.set(key, id);
}

for (const pack of allSeedPacks()) {
  const packAliases =
    aliasesByPack.get(`${pack.stream}:${pack.mode}`) ?? new Map<string, string>();
  const streamAliases = aliasesByStream.get(pack.stream) ?? new Map<string, string>();
  aliasesByPack.set(`${pack.stream}:${pack.mode}`, packAliases);
  aliasesByStream.set(pack.stream, streamAliases);

  for (const node of pack.nodes) {
    canonicalIds.add(node.id);
    const titleKey = normalizeTitle(node.title);
    const tailKey = node.id.slice(node.id.indexOf(':') + 1);
    addAlias(packAliases, titleKey, node.id);
    addAlias(packAliases, tailKey, node.id);
    addAlias(streamAliases, titleKey, node.id);
    addAlias(streamAliases, tailKey, node.id);
  }
}

/** Canonical seed IDs are the only IDs allowed in learner progress records. */
export function isCanonicalNodeId(value: string): boolean {
  return canonicalIds.has(value);
}

/** Graph state may also hold Explore's virtual stream/cluster nodes. */
export function isGraphNodeId(value: string): boolean {
  return canonicalIds.has(value) || value.startsWith('stream:') || value.startsWith('cluster:');
}

/** Resolves a canonical id, or a scoped slug/title alias, to a canonical id. */
export function canonicalizeId(
  value: string | null | undefined,
  scope?: AliasScope,
): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (canonicalIds.has(trimmed)) return trimmed;
  if (!scope) return null;

  const titleKey = normalizeTitle(trimmed);
  const tailKey = trimmed.replace(/^.*:/, '');
  const packAliases = scope.mode
    ? aliasesByPack.get(`${scope.stream}:${scope.mode}`)
    : undefined;
  const streamAliases = aliasesByStream.get(scope.stream);

  return (
    packAliases?.get(titleKey) ??
    packAliases?.get(tailKey) ??
    streamAliases?.get(titleKey) ??
    streamAliases?.get(tailKey) ??
    null
  );
}

/**
 * Resolves a topic from the URL into a node of the requested pack.
 *
 * When a concept exists only in the other mode, we map it to the closest
 * canonical node in the requested pack instead of returning a node the pack
 * cannot render. This keeps mode switches stable and preserves progress.
 */
export function resolveTopic(
  topic: string | null | undefined,
  stream: Stream,
  mode: Mode,
): ValoraNode | null {
  const pack = getSeedPack(stream, mode);
  const canonical = canonicalizeId(topic, { stream, mode });

  const findCanonical = (packs: SeedPack[]): ValoraNode | null => {
    if (!canonical) return null;
    for (const candidatePack of packs) {
      const match = candidatePack.nodes.find((node) => node.id === canonical);
      if (match) return match;
    }
    return null;
  };

  const source =
    findCanonical([pack]) ??
    findCanonical(allSeedPacks()) ??
    pack.nodes.find((node) => normalizeTitle(node.title) === normalizeTitle(topic ?? '')) ??
    null;

  if (!source) return pack.nodes[0] ?? null;

  const inPack = pack.nodes.find((node) => node.id === source.id);
  if (inPack) return inPack;

  const exactTitle = pack.nodes.find(
    (node) => normalizeTitle(node.title) === normalizeTitle(source.title),
  );
  if (exactTitle) return exactTitle;

  const sourceWords = new Set(normalizeTitle(source.title).split(' ').filter(Boolean));
  const closest = pack.nodes
    .map((node) => {
      const titleWords = normalizeTitle(node.title).split(' ').filter(Boolean);
      const overlap = titleWords.filter((word) => sourceWords.has(word)).length;
      return { node, score: overlap };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.node.title.localeCompare(b.node.title))[0];

  return closest?.node ?? pack.nodes[0] ?? null;
}

export interface SearchEntry {
  id: string;
  title: string;
  stream: Stream;
  pillar: string;
  summary: string;
  difficulty: number;
}

const searchIndexMap = new Map<string, SearchEntry>();
for (const pack of allSeedPacks()) {
  for (const node of pack.nodes) {
    if (!searchIndexMap.has(node.id)) {
      searchIndexMap.set(node.id, {
        id: node.id,
        title: node.title,
        stream: node.stream,
        pillar: node.pillar,
        summary: node.summary,
        difficulty: node.difficulty,
      });
    }
  }
}

export const SEARCH_INDEX: SearchEntry[] = Array.from(searchIndexMap.values());

export function findConcepts(query: string, limit = 8): SearchEntry[] {
  const normalized = normalizeTitle(query);
  if (!normalized || limit <= 0) return [];

  const terms = normalized.split(' ').filter(Boolean);
  const scored = SEARCH_INDEX.map((entry) => {
    const title = normalizeTitle(entry.title);
    const pillar = normalizeTitle(entry.pillar);
    const stream = normalizeTitle(entry.stream);
    const summary = normalizeTitle(entry.summary);
    const fields = [title, pillar, stream, summary];
    const titleTerms = title.split(' ');
    const titleMatches = terms.filter((term) =>
      titleTerms.some((word) => word.includes(term)),
    ).length;
    const matchedTerms = terms.filter((term) =>
      fields.some((field) => field.split(' ').some((word) => word.includes(term))),
    ).length;

    let score = 0;
    if (title === normalized) score = 140;
    else if (title.startsWith(normalized)) score = 120;
    else if (title.includes(normalized)) score = 105;
    else if (titleMatches === terms.length) score = 90 + titleMatches;
    else if (matchedTerms === terms.length) {
      score = 65 + titleMatches * 8;
      if (stream.includes(normalized)) score += 15;
      if (pillar.includes(normalized)) score += 8;
    } else if (matchedTerms > 0) {
      score = 10 + matchedTerms * 5 + titleMatches * 3;
    }

    return { entry, score };
  })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title));

  return scored.slice(0, limit).map((item) => item.entry);
}

export function closestMatches(query: string, limit = 3): SearchEntry[] {
  const words = normalizeTitle(query).split(' ').filter(Boolean);
  if (words.length === 0) return SEARCH_INDEX.slice(0, limit);

  return SEARCH_INDEX.map((entry) => {
    const haystack = normalizeTitle(
      `${entry.title} ${entry.pillar} ${entry.stream} ${entry.summary}`,
    );
    const overlap = words.filter((word) => haystack.includes(word)).length;
    return { entry, overlap };
  })
    .filter((item) => item.overlap > 0)
    .sort((a, b) => b.overlap - a.overlap || a.entry.title.localeCompare(b.entry.title))
    .slice(0, limit)
    .map((item) => item.entry);
}

export function randomConcept(): SearchEntry {
  return SEARCH_INDEX[Math.floor(Math.random() * SEARCH_INDEX.length)];
}

export function streamConceptCount(stream: Stream): number {
  const ids = new Set<string>();
  for (const mode of ['deep-dive', 'explore'] as Mode[]) {
    for (const node of getSeedPack(stream, mode).nodes) ids.add(node.id);
  }
  return ids.size;
}

export function packStats(stream: Stream, mode: Mode) {
  const pack = getSeedPack(stream, mode);
  return {
    nodes: pack.nodes.length,
    edges: pack.edges.length,
    pillars: pack.pillars.length,
    media: pack.nodes.filter((node) => node.media).length,
  };
}
