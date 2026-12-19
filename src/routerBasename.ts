const DEPLOYMENT_ASSET_DIRECTORIES = new Set(['assets', 'static', 'icons', 'images']);

const ICON_LINK_SELECTOR =
  'link[rel~="icon"][href], link[rel="apple-touch-icon"][href], link[rel="apple-touch-icon-precomposed"][href], link[rel="mask-icon"][href]';

const SCRIPT_IN_ASSETS = /^(.*)\/assets\//;
const MANIFEST_FILE = /^(.*)\/(?:manifest\.json|site\.webmanifest)$/;
const ICON_FILE =
  /^(.*)\/(?:favicon(?:\.[^/]+)?|apple-touch-icon(?:-[^/]+)?(?:\.[^/]+)?|mask-icon(?:\.[^/]+)?|[^/]*icon[^/]*)$/;

type HintKind = 'manifest' | 'script' | 'icon';
type Hint = { kind: HintKind; value: string };

const trimTrailingSlashes = (value: string) => value.replace(/\/+$/, '');

/** The mount prefix of a static file's directory, without the directories that hold assets. */
function stripAssetDirectories(directory = ''): string {
  const segments = directory.split('/').filter(Boolean);

  // Strip directories that describe where static files live, not where
  // the app is mounted. This must also run for a single segment:
  //   /icons/icon-192x192.png       -> ''
  //   /ai/icons/icon-192x192.png    -> '/ai'
  // The previous implementation only stripped while more than one
  // segment remained, which incorrectly turned root deployments into a
  // Router basename of /icons and caused a blank page after login.
  while (segments.length > 0 && DEPLOYMENT_ASSET_DIRECTORIES.has(segments[segments.length - 1])) {
    segments.pop();
  }

  return segments.length > 0 ? `/${segments.join('/')}` : '';
}

/** How each kind of hint reveals the basename, given its same-origin pathname without trailing slashes. */
const BASENAME_FROM_PATHNAME: Record<HintKind, (pathname: string) => string> = {
  script: (pathname) => trimTrailingSlashes(pathname.match(SCRIPT_IN_ASSETS)?.[1] ?? ''),
  manifest: (pathname) => stripAssetDirectories(pathname.match(MANIFEST_FILE)?.[1]),
  icon: (pathname) => stripAssetDirectories(pathname.match(ICON_FILE)?.[1]),
};

function collectHints(): Hint[] {
  return [
    { kind: 'manifest' as const, value: document.querySelector('link[rel="manifest"]')?.getAttribute('href') },
    { kind: 'script' as const, value: document.querySelector('script[type="module"][src]')?.getAttribute('src') },
    ...Array.from(document.querySelectorAll(ICON_LINK_SELECTOR)).map((node) => ({
      kind: 'icon' as const,
      value: node.getAttribute('href'),
    })),
  ].filter((hint): hint is Hint => Boolean(hint.value));
}

/** The pathname of a hint URL when it points at this origin; null for other origins and invalid URLs. */
function sameOriginPathname(href: string): string | null {
  try {
    const url = new URL(href, document.baseURI || window.location.href);
    return url.origin === window.location.origin ? url.pathname : null;
  } catch {
    // Ignore invalid candidate URLs and continue checking other hints.
    return null;
  }
}

function basenameFromHint(hint: Hint): string {
  const pathname = sameOriginPathname(hint.value);
  return pathname === null ? '' : BASENAME_FROM_PATHNAME[hint.kind](trimTrailingSlashes(pathname));
}

const longer = (longest: string, candidate: string) => (candidate.length > longest.length ? candidate : longest);

/**
 * Detect the router basename from explicit runtime config or deployment hints.
 *
 * CloudCLI can be served from a path prefix by a reverse proxy, for example:
 *   /ai/manifest.json
 *   /ai/assets/index-abc123.js
 *   /ai/icons/icon-192x192.png
 *
 * React Router needs that prefix as its basename, but the packaged app should
 * also keep working when served directly from the domain root. The direct-root
 * case is easy to misread because asset URLs such as /icons/icon-192x192.png
 * contain a directory even though there is no application basename.
 */
export function detectRouterBasename(): string {
  // Deployments can pin the router basename by setting window.__ROUTER_BASENAME__ in
  // index.html, so read it through a local widening instead of augmenting global Window.
  const explicitBasename =
    typeof window !== 'undefined'
      ? (window as Window & { __ROUTER_BASENAME__?: string }).__ROUTER_BASENAME__ || ''
      : '';
  if (explicitBasename) {
    // Keep the deployment escape hatch authoritative. A trailing slash is
    // harmless for humans but React Router expects a normalized basename.
    return trimTrailingSlashes(explicitBasename);
  }

  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return '';
  }

  return collectHints().map(basenameFromHint).reduce(longer, '');
}
