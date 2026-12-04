'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Search, Sparkles } from 'lucide-react';
import { closestMatches, findConcepts, type SearchEntry } from '@/data/seeds';
import { STREAM_ACCENTS } from '@/lib/types';
import type { Stream } from '@/lib/types';

interface Props {
  onPick: (entry: SearchEntry) => void;
  onSurprise: () => void;
}

export function SearchBar({ onPick, onSurprise }: Props) {
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const results = useMemo(() => findConcepts(query, 8), [query]);
  const fallback = useMemo(() => (query.trim() ? closestMatches(query, 3) : []), [query]);

  const clearBlurTimer = useCallback(() => {
    if (blurTimer.current === null) return;
    clearTimeout(blurTimer.current);
    blurTimer.current = null;
  }, []);

  useEffect(() => clearBlurTimer, [clearBlurTimer]);

  const pick = useCallback(
    (entry: SearchEntry) => {
      clearBlurTimer();
      onPick(entry);
      setQuery('');
      setFocused(false);
    },
    [clearBlurTimer, onPick],
  );

  const surprise = useCallback(() => {
    clearBlurTimer();
    onSurprise();
    setQuery('');
    setFocused(false);
  }, [clearBlurTimer, onSurprise]);

  const submitSearch = useCallback(() => {
    const match = results[0] ?? fallback[0];
    if (match) pick(match);
  }, [fallback, pick, results]);

  return (
    <div className="relative z-30 w-full max-w-2xl">
      <div className="valora-glass flex flex-col gap-2 rounded-2xl px-3 py-3 shadow-2xl shadow-black/30 sm:flex-row sm:items-center sm:gap-3 sm:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <button
            type="button"
            onClick={submitSearch}
            disabled={!query.trim() || (results.length === 0 && fallback.length === 0)}
            aria-label="Search"
            className="valora-focus-ring text-muted hover:text-ink flex h-11 w-11 shrink-0 items-center justify-center rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Search className="h-5 w-5" aria-hidden />
          </button>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onFocus={() => {
              clearBlurTimer();
              setFocused(true);
            }}
            onBlur={() => {
              clearBlurTimer();
              blurTimer.current = setTimeout(() => {
                blurTimer.current = null;
                setFocused(false);
              }, 140);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                submitSearch();
              }
              if (event.key === 'Escape') {
                clearBlurTimer();
                setFocused(false);
              }
            }}
            placeholder="Search a concept across psychology, history, science…"
            aria-label="Search concepts"
            role="combobox"
            aria-expanded={focused && !!query.trim()}
            aria-controls="valora-search-results"
            className="valora-focus-ring text-ink placeholder:text-muted min-h-[44px] w-full bg-transparent text-sm outline-none"
          />
        </div>
        <button
          type="button"
          onClick={surprise}
          className="valora-focus-ring border-line text-muted hover:text-ink hover:border-psych flex min-h-[44px] w-full shrink-0 items-center justify-center gap-1.5 rounded-lg border px-3 text-xs transition-colors sm:w-auto"
        >
          <Sparkles className="h-3.5 w-3.5" aria-hidden />
          Surprise me
        </button>
      </div>

      {focused && query.trim() && (
        <div
          id="valora-search-results"
          role="listbox"
          aria-label="Search results"
          className="valora-glass valora-scroll mt-2 max-h-80 overflow-y-auto rounded-2xl p-2 shadow-2xl shadow-black/40"
        >
          {results.length > 0 ? (
            results.map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="option"
                aria-selected={false}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(entry)}
                className="valora-focus-ring hover:bg-line/40 flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors"
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ background: STREAM_ACCENTS[entry.stream as Stream] }}
                  aria-hidden
                />
                <span className="min-w-0 flex-1">
                  <span className="text-ink block truncate text-sm font-medium">{entry.title}</span>
                  <span className="text-muted block truncate text-xs">{entry.pillar}</span>
                </span>
                <ArrowRight className="text-muted h-4 w-4 shrink-0" aria-hidden />
              </button>
            ))
          ) : (
            <div className="px-3 py-3">
              <p className="text-ink text-sm font-medium">“{query}” isn’t in the bundle yet.</p>
              <p className="text-muted mt-1 text-xs">These are the closest ideas we do have:</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {fallback.length > 0 ? (
                  fallback.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      role="option"
                      aria-selected={false}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => pick(entry)}
                      className="valora-focus-ring border-line text-ink hover:border-psych flex min-h-[44px] items-center rounded-full border px-3 py-1 text-xs transition-colors"
                    >
                      {entry.title}
                    </button>
                  ))
                ) : (
                  <button
                    type="button"
                    role="option"
                    aria-selected={false}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={surprise}
                    className="valora-focus-ring border-psych text-psych flex min-h-[44px] items-center rounded-full border px-3 py-1 text-xs"
                  >
                    Surprise me instead
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
