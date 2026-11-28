import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { APP_NAME } from '@/shared/constants';
import { renderThemeBoot } from '@/themes/boot';

/**
 * [local] The app's name and icons live in three places that cannot import
 * APP_NAME: index.html (read before any script runs), public/manifest.json
 * (read by the OS when the app is added to the home screen) and the icon files.
 * They must agree, and every icon they name must exist.
 */

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
/** index.html as served: the theme registry's data inlined by src/themes/vitePlugin.ts. */
const html = renderThemeBoot(fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'manifest.json'), 'utf8')) as {
  name: string;
  short_name: string;
  theme_color: string;
  background_color: string;
  icons: Array<{ src: string }>;
};

const metaContent = (name: string) => html.match(new RegExp(`<meta name="${name}" content="([^"]*)"`))?.[1];
const publicFileExists = (url: string) => fs.existsSync(path.join(PUBLIC_DIR, url));
/** A PNG's width and height, from its IHDR chunk. */
const pngSize = (url: string) => {
  const header = fs.readFileSync(path.join(PUBLIC_DIR, url)).subarray(16, 24);
  return [header.readUInt32BE(0), header.readUInt32BE(4)];
};

describe('branding', () => {
  it('names the app APP_NAME in the tab title, on the home screen and in the manifest', () => {
    expect(html.match(/<title>([^<]*)<\/title>/)?.[1]).toBe(APP_NAME);
    expect(metaContent('apple-mobile-web-app-title')).toBe(APP_NAME);
    expect(manifest.name).toBe(APP_NAME);
    expect(manifest.short_name).toBe(APP_NAME);
  });

  it('paints the browser chrome and the launch screen black, like the BP Night canvas', () => {
    expect(metaContent('theme-color')).toBe('#000000');
    expect(manifest.theme_color).toBe('#000000');
    expect(manifest.background_color).toBe('#000000');
  });

  it('points every icon at a file that exists', () => {
    const htmlIcons = [...html.matchAll(/<link rel="(?:icon|apple-touch-icon)"[^>]*href="([^"]+)"/g)].map((match) => match[1]);
    const icons = [...htmlIcons, ...manifest.icons.map((icon) => icon.src)];
    expect(htmlIcons.length).toBeGreaterThan(0);
    expect(icons.filter((url) => !publicFileExists(url))).toEqual([]);
  });

  // [local] iOS shows a launch image only when its media query matches the screen and
  // the image has exactly the screen's pixel size in that orientation; otherwise white.
  it('gives every launch screen an image of exactly its size, in both orientations', () => {
    const launchLinks = [...html.matchAll(/<link rel="apple-touch-startup-image" media="([^"]+)" href="([^"]+)"/g)]
      .map(([, media, href]) => ({ media, href }));
    expect(launchLinks.length).toBeGreaterThan(0);

    const mismatched = launchLinks.filter(({ media, href }) => {
      const [, width, height, ratio, orientation] = media.match(
        /^\(device-width: (\d+)px\) and \(device-height: (\d+)px\) and \(-webkit-device-pixel-ratio: (\d+)\) and \(orientation: (portrait|landscape)\)$/,
      ) ?? [];
      const [short, long] = [Number(width), Number(height)].sort((a, b) => a - b).map((side) => side * Number(ratio));
      const expected = orientation === 'portrait' ? [short, long] : [long, short];
      return !publicFileExists(href) || pngSize(href).join('x') !== expected.join('x');
    });
    expect(mismatched).toEqual([]);

    // The foldable's two screens, whichever way round the device reports them.
    const covered = new Set(launchLinks.map(({ media }) => media.match(/device-width: (\d+)px\) and \(device-height: (\d+)px/)?.slice(1).join('x')));
    expect(['466x678', '678x466', '626x890', '890x626'].filter((screen) => !covered.has(screen))).toEqual([]);
  });

  it('paints the BP Night canvas black from the first frame, before the app stylesheet', () => {
    const head = html.slice(0, html.indexOf('</head>'));
    expect(head).toMatch(/html\.dark\[data-skin="bp-night"\] \{ background: #000;/);
    // The boot script that sets data-skin and .dark runs in the head, before anything paints.
    expect(head).toContain('var BOOT = {"default":"bp-night"');
  });

  it('loads no web font from index.html: fonts follow the skin', () => {
    expect(html).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
  });
});
