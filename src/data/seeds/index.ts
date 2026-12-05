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

const PREFIX_MATCH_MIN_LENGTH = 4;
const SUBSTRING_MATCH_MIN_LENGTH = 5;

function splitWords(value: string): string[] {
  const normalized = normalizeTitle(value);
  return normalized ? normalized.split(' ') : [];
}

/**
 * Scores a query term against a single word.
 * 2 = exact word, 1 = prefix/substring, 0 = no match.
 *
 * Short terms must match a whole word so searches such as "ai" or "war"
 * cannot match unrelated words like "brain" or "software".
 */
function matchWord(term: string, word: string): number {
  if (word === term) return 2;
  if (term.length >= PREFIX_MATCH_MIN_LENGTH && word.startsWith(term)) return 1;
  if (term.length >= SUBSTRING_MATCH_MIN_LENGTH && word.includes(term)) return 1;
  return 0;
}

function matchWords(term: string, words: string[]): number {
  let best = 0;
  for (const word of words) {
    const strength = matchWord(term, word);
    if (strength > best) best = strength;
    if (best === 2) break;
  }
  return best;
}

export function findConcepts(query: string, limit = 8): SearchEntry[] {
  const normalized = normalizeTitle(query);
  if (!normalized || limit <= 0) return [];

  const terms = normalized.split(' ').filter(Boolean);
  const scored = SEARCH_INDEX.map((entry) => {
    const title = normalizeTitle(entry.title);
    const titleWords = splitWords(entry.title);
    const fieldWords = [
      ...titleWords,
      ...splitWords(entry.pillar),
      ...splitWords(entry.stream),
      ...splitWords(entry.summary),
    ];

    const titleStrengths = terms.map((term) => matchWords(term, titleWords));
    const titleMatches = titleStrengths.filter((strength) => strength > 0).length;
    const titleExactMatches = titleStrengths.filter((strength) => strength === 2).length;
    const matchedTerms = terms.filter((term) => matchWords(term, fieldWords) > 0).length;

    const stream = normalizeTitle(entry.stream);

    let score = 0;
    if (title === normalized) score = 200;
    else if (title.startsWith(normalized)) score = 160;
    else if (titleMatches === terms.length) score = 100 + titleExactMatches * 10;
    else if (matchedTerms === terms.length) {
      score = 60 + titleMatches * 10 + titleExactMatches * 5;
      if (stream === normalized) score += 20;
      if (matchWords(normalized, splitWords(entry.pillar)) > 0) score += 5;
    } else if (matchedTerms > 0) {
      score = 5 + matchedTerms * 5 + titleMatches * 3 + titleExactMatches * 2;
    }

    return { entry, score };
  })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title));

  return scored.slice(0, limit).map((item) => item.entry);
}

export function closestMatches(query: string, limit = 3): SearchEntry[] {
  const terms = splitWords(query);
  if (terms.length === 0) return SEARCH_INDEX.slice(0, limit);

  return SEARCH_INDEX.map((entry) => {
    const words = [
      ...splitWords(entry.title),
      ...splitWords(entry.pillar),
      ...splitWords(entry.stream),
      ...splitWords(entry.summary),
    ];
    const overlap = terms.filter((term) => matchWords(term, words) > 0).length;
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
