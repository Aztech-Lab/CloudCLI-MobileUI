import { useState, useEffect, useCallback } from 'react';

// [local] Cached per repository, so a count cached for another repository is never shown.
const CACHE_KEY_PREFIX = 'CLOUDCLI_GITHUB_STARS';
const DISMISS_KEY = 'CLOUDCLI_HIDE_GITHUB_STAR';
const CACHE_TTL = 60 * 60 * 1000; // 1 hour

type CachedStars = {
  count: number;
  timestamp: number;
};

type RepositoryStars = {
  cacheKey: string;
  count: number;
};

/** The cached count for a repository, while it is younger than the TTL. */
const readFreshCachedStars = (cacheKey: string): RepositoryStars | null => {
  try {
    const cached = localStorage.getItem(cacheKey);
    if (cached) {
      const parsed: CachedStars = JSON.parse(cached);
      if (Date.now() - parsed.timestamp < CACHE_TTL) {
        return { cacheKey, count: parsed.count };
      }
    }
  } catch {
    // ignore
  }
  return null;
};

export const useGitHubStars = (owner: string, repo: string) => {
  const cacheKey = `${CACHE_KEY_PREFIX}:${owner}/${repo}`;
  // Starts from the cache, so a fresh cached count shows on the first render.
  const [stars, setStars] = useState<RepositoryStars | null>(() => readFreshCachedStars(cacheKey));
  const starCount = stars?.cacheKey === cacheKey ? stars.count : null;
  const [isDismissed, setIsDismissed] = useState(() => {
    try {
      return localStorage.getItem(DISMISS_KEY) === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (isDismissed || starCount !== null) return;

    const fetchStars = async () => {
      try {
        const response = await fetch(`https://api.github.com/repos/${owner}/${repo}`);
        if (!response.ok) return;
        const data = await response.json();
        const count = data.stargazers_count;
        if (typeof count === 'number') {
          setStars({ cacheKey, count });
          try {
            localStorage.setItem(cacheKey, JSON.stringify({ count, timestamp: Date.now() }));
          } catch {
            // ignore
          }
        }
      } catch {
        // silent fail
      }
    };

    void fetchStars();
  }, [cacheKey, owner, repo, isDismissed, starCount]);

  const dismiss = useCallback(() => {
    setIsDismissed(true);
    try {
      localStorage.setItem(DISMISS_KEY, 'true');
    } catch {
      // ignore
    }
  }, []);

  const formattedCount = starCount !== null
    ? starCount >= 1000
      ? `${(starCount / 1000).toFixed(1)}k`
      : `${starCount}`
    : null;

  return { starCount, formattedCount, isDismissed, dismiss };
};
