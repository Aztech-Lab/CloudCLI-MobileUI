# Theming: design tokens

CloudCLI-MobileUI is *theme-ready*: everything that decides how the UI looks reads a CSS custom property whose
default is the original value. With no theme applied the app is unchanged (this is checked, see
[Verifying "no visible change"](#verifying-no-visible-change)). A theme is therefore just a set of variable
overrides — no component has to change.

## Token layers

| Layer | Variables | Defined in | Used by |
|---|---|---|---|
| Semantic colours | `--background`, `--foreground`, `--card`, `--popover`, `--primary`, `--secondary`, `--muted`, `--accent`, `--destructive`, `--border`, `--input`, `--ring` (+ `-foreground` pairs), `--nav-*` | `src/index.css` (`:root` and `.dark`) | `bg-background`, `text-primary`, … (HSL channels: `0 0% 8%`) |
| Palette | `--palette-<family>-<shade>` for all 22 Tailwind families × 11 shades, plus `--palette-white`, `--palette-black` | generated from Tailwind's palette by `tailwind.tokens.js` (`:root`) | every palette class: `text-gray-500`, `bg-blue-600/10`, `from-emerald-400`, `ring-red-500`, `@apply accent-blue-600`, … (RGB channels: `59 130 246`) |
| Radius | `--radius` (lg/md/sm), `--radius-base` (`rounded`), `--radius-xl`, `--radius-2xl`, `--radius-3xl` | `src/index.css`, `tailwind.tokens.js` | `rounded`, `rounded-lg`, `rounded-xl`, … (`rounded-none` and `rounded-full` stay literal on purpose) |
| Fonts | `--font-sans`, `--font-serif`, `--font-mono` | `tailwind.tokens.js` | `font-sans` (the page default), `font-serif`, `font-mono`, `code`/`pre` |
| Dark-mode literals | `--dark-surface`, `--dark-option-bg`, `--dark-option-fg` (RGB channels) | `src/index.css` | dark focus surfaces / ring offsets, dark `<select>` options |
| Terminal | `--terminal-{dark\|light}-<key>` for `background`, `foreground`, `cursor`, `cursor-accent`, `selection-background`, `selection-foreground`, the 16 ANSI colours (`black` … `bright-white`), and `--terminal-{dark\|light}-minimum-contrast-ratio` | optional, no defaults in CSS | xterm, through `resolveTerminalColors` (`src/modules/shell/hooks/useShellTerminal.ts`) |
| Browser chrome | `--app-theme-color-dark`, `--app-theme-color-light` | optional, no defaults in CSS | `<meta name="theme-color">` (`src/shared/context/ThemeContext.tsx`) |

Notes:

- Palette and dark-mode tokens are **RGB channels** (`59 130 246`) so Tailwind's opacity modifiers keep working
  (`bg-blue-500/10` → `rgb(var(--palette-blue-500) / 0.1)`). Semantic tokens are **HSL channels**, as before.
- Terminal and browser-chrome tokens hold **complete colours** (`#0f1112`), because xterm and the meta tag need a
  concrete value. They are read from JavaScript with `readThemeToken` (`src/shared/themeTokens.ts`); when a token is
  unset the built-in default is used. They are read when the terminal opens and when light/dark is toggled.
- The palette is the lever for the ~2,500 hard-coded Tailwind colour classes in the components: remapping
  `--palette-blue-*` recolours every blue accent, `--palette-gray-*` every grey surface and text, and so on.

## Skins

A **skin** is a stylesheet that overrides the tokens above. It is layered on the light/dark mode, and most skins
provide values for both; a skin can also be dark only (see [Skin traits](#skin-traits)).

**Night is the default skin.** A user who never chose a skin gets `night`, the black-and-rose look this build
ships with. The unthemed stylesheet is still there as the **stock** skin, id `default` (named "Original" in
Settings). The two meanings are separate constants in `src/shared/skin.ts`:

- `STOCK_SKIN = 'default'`: the skin that sets no attribute, so the unthemed stylesheet needs no selector;
- `DEFAULT_SKIN = 'night'`: what an unset (or unknown) `skin` preference resolves to.

To switch: Settings › Appearance › Skin. The choice is stored on the server, so it follows the user to every
device; choosing "Original" there is how to see the app without the night look.

### How a skin is selected

- The chosen skin is the `skin` user preference (`src/shared/userSettings.ts`), stored like `theme`, so it follows
  the user across devices. Valid ids are the `SKIN_IDS` registry in `src/shared/skin.ts`; an unset value or anything
  else resolves to `DEFAULT_SKIN` (`night`).
- `SkinProvider` (`src/shared/context/SkinContext.tsx`, mounted beside `ThemeProvider`) applies it as
  **`data-skin="<id>"` on `<html>`**. The stock skin *removes* the attribute, so the unthemed stylesheet needs no
  selector and is exactly the original look.
- `index.html` has a boot script that applies the mirrored `skin` (and its options, the `.dark` class and the
  agent-bubble style, below) from localStorage before React mounts, so the page never flashes another look. It
  carries its own copy of `SKIN_IDS`, `DEFAULT_SKIN`, the `dark-only` skins of `SKIN_APPEARANCE` and the non-solid
  `SKIN_ASSISTANT_BUBBLE` entries; `src/shared/tests/bootScript.test.ts` runs the real script against the
  TypeScript resolution (`skin.ts`, `themeMode.ts`, `assistantBubble.ts`), so a drift fails the tests.
- The skin stylesheets live in `src/skins/<id>.css` and are imported in `src/main.tsx` **after** `index.css`, so
  their overrides win. `night.css` is imported last of all, after KaTeX (see [The night skin](#the-night-skin)).

The stylesheet keys on the attribute, with the app's normal `.dark` class for dark mode:

```css
:root[data-skin="example"] {
  --primary: 30 55% 39%;
  --palette-blue-500: 154 95 44;       /* blue accents become copper */
  --radius: 0.125rem;
  --radius-xl: 0.125rem;
  --font-sans: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}
:root[data-skin="example"].dark {
  --background: 200 9% 6%;
  --terminal-dark-background: #0f1112;
  --app-theme-color-dark: #0f1112;
}
```

`src/skins/otsr.css` is the complete worked example.

The skins, and the designs they come from:

| id | look | source | design package |
|---|---|---|---|
| `otsr` | lab white and near-black, copper, square corners | the [OTSR](https://github.com/Aztech-Lab/OTSR) application (`src/tokens.css`) | [`themes/otsr`](../../themes/otsr/README.md) |
| `aztecan` | a starfield and halo behind frosted glass panels, cyan, Inter, pill tabs | the [Aztech Labs website](https://aztecan.net/) (`styles.bundle.css`); dark only on the site, light derived | [`themes/aztecan`](../../themes/aztecan/README.md) |
| `night` (default) | true-black OLED canvas, one rose accent, solid bars, SF Pro / SF Mono, no avatars or reply bubble; dark only | designed for this app on an iPhone Duo (outer and unfolded) | none: the stylesheet is the source, see below |

A skin that puts something *behind* the app (the Aztecan starfield) needs the large
containers to be see-through. They carry `data-surface` hooks for that, with no look of
their own: `app-shell` (the root container), `sidebar`, `sidebar-drawer` (the mobile
drawer), `sidebar-overlay` (the drawer's full-screen layer), `quick-settings` and
`quick-settings-body`. `index.css` reads `app-shell` and `sidebar-overlay` for layout only:
they pad themselves clear of the landscape safe areas, so the PWA side offset skips them. The header (`.pwa-header-safe`), the
composer form and the settings dialog (`.modal-backdrop > [role="dialog"]`) already had
stable hooks.

A skin that needs generated content keeps it to one run per page load and lets CSS do the
animating: the Aztecan sky is drawn by `src/shared/aztecanStarfield.ts` (seeded, tested in
`src/shared/tests/aztecanStarfield.test.ts`) into `#aztecan-starfield`, which `SkinProvider` mounts
while that skin is active and its stars option is not off.

A skin may need a web font. Add its Google Fonts family to the skin's entry in `SKIN_WEB_FONTS`
(`src/shared/skin.ts`); `SkinProvider` keeps one `<link id="skin-web-fonts">` in `<head>` whose
href follows the active skin, and removes it for a skin that needs none. Night uses the system
fonts, so the default skin makes no font request at all (the user is often behind a VPN where
Google Fonts is slow). Use only freely licensed fonts (OFL or similar).

### Skin traits

What a skin implies beyond its stylesheet is declared as data, one `Record<SkinId, …>` per concern, next to the
code that reads it. TypeScript makes a new skin declare every one of them.

| trait | where | values | read by |
|---|---|---|---|
| appearance | `SKIN_APPEARANCE`, `src/shared/skin.ts` | `light-and-dark`, or `dark-only` (night) | `src/shared/themeMode.ts` (read by `ThemeContext` and mirrored in the boot script): under a dark-only skin the "system" theme resolves to dark whatever the OS says. An explicit Light still wins and shows the stock light look. |
| agent-reply bubble | `SKIN_ASSISTANT_BUBBLE`, `src/shared/assistantBubble.ts` | `off`, `translucent`, `solid` (stock) | `readStoredAssistantBubble`: the style for a user who has not chosen one. Night is `off`, so replies sit on the canvas; choosing a style in Settings still wins under any skin. |
| web fonts | `SKIN_WEB_FONTS`, `src/shared/skin.ts` | Google Fonts families | `SkinProvider` (`applySkinWebFonts`) |
| options | `SKIN_OPTIONS`, `src/shared/skinOptions.ts` | see below | Settings, `SkinProvider` |

### Skin options

A skin can expose dials for its own signature elements (how strong a background texture is, whether edges are
chamfered, …). Options are **declared as data**, in `SKIN_OPTIONS` in `src/shared/skinOptions.ts`:

```ts
{ id: 'dotField', kind: 'select', default: 'faint', choices: [{ value: 'off' }, { value: 'faint' }, { value: 'normal' }, { value: 'strong' }] },
{ id: 'chamfers', kind: 'toggle', default: true },
```

- The Settings › Appearance › Skin card renders the controls **from the declaration** (a toggle per `toggle`, a
  `<select>` per `select`); no UI code per option. A skin with no options shows no card.
- Each option is applied as **`data-skin-<kebab-id>="<value>"` on `<html>`** (`dotField` → `data-skin-dot-field`),
  by `SkinProvider` and by the `index.html` boot script. The stylesheet keys on it:

  ```css
  [data-skin="otsr"][data-skin-dot-field="off"] .chat-messages-pane { background-image: none; }
  [data-skin="otsr"]:not([data-skin-chamfers="false"]) [role="tablist"] { clip-path: var(--otsr-chamfer-sm); }
  ```

  Write selectors so that a **missing attribute means the default** (`:not([…="false"])`, or a rule for both the
  absent attribute and the default value). That is what keeps the stock skin's built CSS a zero-diff against
  the unthemed stylesheet.
- Values are stored per skin under the `skinOptions` preference (`{ otsr: { dotField: 'faint' } }`), so switching
  skins keeps each one's settings. Only declared options with declared values are read, written or applied; anything
  else falls back to the option's default.

### i18n

Labels live in `src/modules/i18n/locales/<locale>/settings.json` under `appearanceSettings`:

- `skin.<id>` — the skin's name in the Skin select (`skin.label` / `skin.description` are the select's own).
- `skinOptions.<skin>.<option>.label`, `.description`, and one key per select choice value
  (`skinOptions.otsr.dotField.faint`).

Every string is read with a `defaultValue`, so a locale that lacks a key falls back to English rather than showing
the key. Translate at least `en`, `zh-CN` and `zh-TW`.

### Adding a skin — checklist

1. `src/shared/skin.ts`: add the id to `SKIN_IDS`, and its `SKIN_APPEARANCE` and `SKIN_WEB_FONTS` entries;
   `src/shared/assistantBubble.ts`: its `SKIN_ASSISTANT_BUBBLE` entry (TypeScript lists what is missing). Add the
   id to `SKINS` in the `index.html` boot script too (and to `DARK_ONLY` or `SKIN_BUBBLE` if it is dark-only or not
   solid); `bootScript.test.ts` fails until it is there.
2. `src/skins/<id>.css`: the token overrides, `:root[data-skin="<id>"]` plus a `.dark` variant. Start from
   `src/skins/otsr.css`. Prefer overriding tokens over adding selectors on components; keep any signature rules on
   stable hooks (`role="tablist"`, `.chat-composer-shell`, `.chat-messages-pane`, …).
3. `src/main.tsx`: `import '@/skins/<id>.css'` after `index.css`.
4. `src/shared/skinOptions.ts`: add `SKIN_OPTIONS.<id>` (an empty array if the skin has no options).
5. `src/modules/i18n/locales/*/settings.json`: `appearanceSettings.skin.<id>` and, if there are options,
   `appearanceSettings.skinOptions.<id>.*`.
6. Check contrast: run the components' real text/background pairs through the skin's resolved tokens (the OTSR
   skin did this; copper as text and white-on-copper both needed darker shades than the source design uses).
7. Verify the stock skin is untouched: build, strip the `[data-skin…]` rules from the output, and set-diff the
   declarations against a build of `main` (see below). Expect zero added and zero removed.
8. `npx vitest run` stays green; `src/shared/tests/skin.test.tsx`, `skinOptions.test.tsx` and `bootScript.test.ts`
   cover the registry, the store, the attributes and the boot script.

## The night skin

`src/skins/night.css` is the look the user ran for months as `theme/night.css`, injected into the installed
build by an external `apply-theme.sh`. It became a skin with one mechanical change: every `html.dark` became
**`html.dark:where([data-skin="night"])`**. `:where()` adds no specificity, so every rule weighs exactly what it did
as an injected stylesheet, and the file is imported last in `main.tsx`, where the injected `<link>` sat (after the
bundle, KaTeX included). The rules therefore need both the night attribute and dark mode; under an explicit Light
the stock light look shows.

Night is written against the components' markup (Tailwind classes, aria labels, `data-slot`s), not only tokens,
because it reshapes the composer toolbar, the sidebar rows and the header. When a component's markup changes,
check the night rules that name it. Many rules match on English aria labels and titles ("Attach files", "Copy
message", "Search projects..."), which come from the locale files: with the interface in another language those rules
do not apply, so prefer a class or a `data-slot` when a rule is rewritten.

Night has no `themes/night` package: a package describes a design for any UI, and night was designed directly
against this one, so its header comment (palette by role, contrast ratios) and its rules are the source.

### What became of apply-theme.sh

| apply-theme.sh did | now |
|---|---|
| inject `theme/night.css` as `custom-theme.css` after the bundle | `src/skins/night.css`, the default skin, imported last in `src/main.tsx` |
| `apply-theme.sh off` | Settings › Appearance › Skin › Original |
| `pin-dark.js`: patch `matchMedia` so "system" always answers dark | the night skin's `dark-only` trait (`SKIN_APPEARANCE`), read by `themeMode.ts` and the boot script |
| `steer-by-default.js`: tap = steer, long-press = menu, Enter = steer | native in `ComposerSendMenu` (tap or click steers while the turn can be steered; a hold of 450 ms or a right-click opens the menu; `usePressAndHold`). Enter already steers natively. The callout/selection suppression moved onto the trigger. |
| `--app-name` + `h1 { font-size: 0 } ::before { content: var(--app-name) }` | `APP_NAME` in `src/shared/constants.ts`: the sidebar wordmark and the default tab title |
| rewrite `<title>`, `apple-mobile-web-app-title`, `theme-color` in `index.html` | written in `index.html` |
| rewrite `name`, `short_name`, `background_color`, `theme_color` in `manifest.json` | written in `public/manifest.json` |
| copy `theme/brand` icons over the stock ones, bust the cache with `?v=` | `public/icons/brand-icon-*.png`, `public/brand-favicon.{svg,png}`: new file names, because the server caches PNG/SVG for a year as immutable. Sources: `public/icons/brand-icon.svg`, `public/brand-favicon.svg`; `scripts/render-brand-icons.sh` renders the PNGs, and the iOS launch screens (`public/icons/brand-launch-<w>x<h>.png`, black with the icon centred, plus their `apple-touch-startup-image` block in `index.html`) from its `SCREENS` table. |
| strip the Google Fonts `<link>` | `SKIN_WEB_FONTS`: night requests no fonts; the stock, OTSR and Aztecan skins load theirs |

`src/shared/tests/branding.test.ts` checks that `index.html`, the manifest and `APP_NAME` agree and that every icon
they name exists. The `theme-color` meta starts at `#000000`; once React runs, `ThemeContext` writes the dark
default `#141414` or the skin's `--app-theme-color-dark`. Night sets it to `#000000`, the canvas, so the status
bar and the page meet without a seam; OTSR and Aztecan keep their own.

## The theme library

The design a skin implements lives in [`themes/`](../../themes/README.md) as a **theme package**: the values by
semantic role (`theme.json`), the aesthetic rules (`README.md`) and a procedure for applying the design to any UI
(`apply.md`), with `examples/cloudcli.md` recording how this app applied it. A skin here is one target of a package;
when you change a skin's values, change the package first and record why.

## Not themeable yet

- Syntax highlighting (Prism styles in chat code blocks) and the CodeMirror editor theme (`@codemirror/theme-one-dark`
  and `src/modules/code-editor/utils/editorStyles.ts`): third-party theme objects.
- The mobile terminal selection handle and menu (`src/modules/shell/utils/mobileTerminalSelection.ts`, inline styles).
- Categorical colours that are data, not theme: git graph lanes (`src/modules/git-panel/utils/commitGraph.ts`),
  provider/brand logos.
- Box shadows and tap-highlight colours (neutral black at low opacity).

## Verifying "no visible change"

Any change to the token layer must keep the stock skin identical. Build before and after, then compare:

```bash
npm run build:client && cp dist/assets/index-*.css /tmp/before.css   # on the base commit
# ... apply the change ...
npm run build:client && node scripts/check-theme-equivalence.mjs /tmp/before.css dist/assets/index-*.css
```

The script substitutes every new `:root` token with its default, normalises colour syntax, and compares the two
stylesheets declaration by declaration, in order. It reports `EQUIVALENT` or lists the differing declarations. The
only tolerated difference is the minifier's 8-bit alpha rounding (`#xxxxxx4d` = 0.302 before, exact 0.3 through a
variable), which is below half a display step.
