import { describe, expect, it } from 'vitest';
import {
  canonicalizeId,
  closestMatches,
  findConcepts,
  getSeedPack,
  normalizeTitle,
  resolveTopic,
} from './index';

describe('resolveTopic', () => {
  it('returns the requested node when it exists in the target pack', () => {
    const pack = getSeedPack('science', 'explore');
    const topic = pack.nodes[4];
    expect(resolveTopic(topic.id, 'science', 'explore')?.id).toBe(topic.id);
  });

  it('maps a deep-dive-only topic into the explore pack deterministically', () => {
    const source = getSeedPack('science', 'deep-dive').nodes.find(
      (node) => node.id === 'science:measurement-and-units',
    );
    expect(source).toBeDefined();

    const first = resolveTopic(source!.id, 'science', 'explore');
    const second = resolveTopic(source!.id, 'science', 'explore');
    const exploreIds = new Set(getSeedPack('science', 'explore').nodes.map((node) => node.id));

    expect(first).toEqual(second);
    expect(first).not.toBeNull();
    expect(exploreIds.has(first!.id)).toBe(true);
    expect(normalizeTitle(first!.title)).toContain('measurement');
  });

  it('falls back to the pack entry node for unknown topics', () => {
    const pack = getSeedPack('history', 'deep-dive');
    expect(resolveTopic('zzz-not-bundled', 'history', 'deep-dive')?.id).toBe(pack.entryNodeId);
  });

  it('scopes aliases to the requested stream with a mode fallback', () => {
    expect(
      canonicalizeId('scientific-method', { stream: 'psychology', mode: 'deep-dive' }),
    ).toBe('psychology:scientific-method');
    expect(canonicalizeId('scientific-method', { stream: 'psychology', mode: 'explore' })).toBe(
      'psychology:scientific-method',
    );
    expect(resolveTopic('scientific-method', 'psychology', 'deep-dive')?.id).toBe(
      'psychology:scientific-method',
    );
  });

  it('does not resolve an alias from another stream', () => {
    expect(canonicalizeId('industrial-revolution', { stream: 'psychology' })).toBeNull();
    expect(canonicalizeId('industrial-revolution', { stream: 'history', mode: 'deep-dive' })).toBe(
      'history:industrial-revolution',
    );
  });
});


describe('concept search', () => {
  it('matches normalized phrases and query terms in any order', () => {
    expect(findConcepts('scientific method')[0]?.id).toBe('science:scientific-method');
    expect(
      findConcepts('method scientific').some((entry) => entry.id === 'science:scientific-method'),
    ).toBe(true);
  });

  it('includes stream names in direct and fallback search', () => {
    expect(findConcepts('history').some((entry) => entry.stream === 'history')).toBe(true);
    expect(closestMatches('technology').some((entry) => entry.stream === 'technology')).toBe(true);
  });

  it('returns no direct results for an empty query or non-positive limit', () => {
    expect(findConcepts('   ')).toEqual([]);
    expect(findConcepts('science', 0)).toEqual([]);
  });

  it('does not match short terms inside unrelated words', () => {
    const warIds = findConcepts('war', 20).map((entry) => entry.id);
    expect(warIds).toContain('history:world-war-ii');
    expect(warIds).not.toContain('technology:software-architecture');

    const aiIds = findConcepts('ai', 20).map((entry) => entry.id);
    expect(aiIds).toContain('technology:ai-alignment');
    expect(aiIds).not.toContain('technology:blockchain');
    expect(aiIds).not.toContain('psychology:brain-structures');
  });

  it('ranks exact title matches above partial ones', () => {
    expect(findConcepts('world war').slice(0, 2).map((entry) => entry.id)).toEqual([
      'history:world-war-i',
      'history:world-war-ii',
    ]);
    expect(findConcepts('art')[0]?.id).toBe('history:art-and-patronage');
  });

  it('keeps fallback suggestions on word boundaries', () => {
    const ids = closestMatches('war', 20).map((entry) => entry.id);
    expect(ids).toContain('history:cold-war');
    expect(ids).not.toContain('technology:software-architecture');
  });
});
