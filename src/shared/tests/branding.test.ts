import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { APP_NAME } from '@/shared/constants';

/**
 * [local] The app's name and icons live in three places that cannot import
 * APP_NAME: index.html (read before any script runs), public/manifest.json
 * (read by the OS when the app is added to the home screen) and the icon files.
 * They must agree, and every icon they name must exist.
 */

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
const html = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'manifest.json'), 'utf8')) as {
  name: string;
  short_name: string;
  theme_color: string;
  background_color: string;
  icons: Array<{ src: string }>;
};

const metaContent = (name: string) => html.match(new RegExp(`<meta name="${name}" content="([^"]*)"`))?.[1];
const publicFileExists = (url: string) => fs.existsSync(path.join(PUBLIC_DIR, url));

describe('branding', () => {
  it('names the app APP_NAME in the tab title, on the home screen and in the manifest', () => {
    expect(html.match(/<title>([^<]*)<\/title>/)?.[1]).toBe(APP_NAME);
    expect(metaContent('apple-mobile-web-app-title')).toBe(APP_NAME);
    expect(manifest.name).toBe(APP_NAME);
    expect(manifest.short_name).toBe(APP_NAME);
  });

  it('paints the browser chrome and the launch screen black, like the night canvas', () => {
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

  it('loads no web font from index.html: fonts follow the skin', () => {
    expect(html).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
  });
});
