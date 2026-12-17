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
| Motion | `--motion-duration`, `--motion-ease`, `--pulse-duration`, `--shimmer-duration` | no defaults: unset, each class keeps its own value (`tailwind.tokens.js`, `src/index.css`) | every `transition*` and `duration-*`/`ease-*` class, `animate-pulse`, `.shimmer` (see [Motion tokens](#motion-tokens)) |
| Terminal | `--terminal-{dark\|light}-<key>` for `background`, `foreground`, `cursor`, `cursor-accent`, `selection-background`, `selection-foreground`, the 16 ANSI colours (`black` … `bright-white`), and `--terminal-{dark\|light}-minimum-contrast-ratio` | optional, no defaults in CSS | xterm, through `resolveTerminalColors` (`src/modules/shell/hooks/useShellTerminal.ts`) |
| Browser chrome | `--app-theme-color-dark`, `--app-theme-color-light` | optional, no defaults in CSS | `<meta name="theme-color">` (`src/shared/context/ThemeProvider.tsx`) |

Notes:

- Palette and dark-mode tokens are **RGB channels** (`59 130 246`) so Tailwind's opacity modifiers keep working
  (`bg-blue-500/10` → `rgb(var(--palette-blue-500) / 0.1)`). Semantic tokens are **HSL channels**, as before.
- Terminal and browser-chrome tokens hold **complete colours** (`#0f1112`), because xterm and the meta tag need a
  concrete value. They are read from JavaScript with `readThemeToken` (`src/shared/themeTokens.ts`); when a token is
  unset the built-in default is used. They are read when the terminal opens and when light/dark is toggled.
- The palette is the lever for the ~2,500 hard-coded Tailwind colour classes in the components: remapping
  `--palette-blue-*` recolours every blue accent, `--palette-gray-*` every grey surface and text, and so on.

## Themes

A **theme** is a self-contained module in `src/themes/<id>/`: a stylesheet that overrides the tokens above (and,
where a design needs it, a few signature rules), plus a typed **definition** that declares everything else the theme
implies. Themes that share a structure build on a **family** (`src/themes/families/<id>/`, see
[Theme families](#theme-families)): the family's stylesheet holds the shared rules, each member only its palette and
its signature. The app is written against the definitions, never against a particular theme: no theme id appears in app
code outside `src/themes/`. Settings › Appearance › Skin offers every registered theme.

```
src/themes/
  types.ts            ThemeDefinition and its parts (options, effects), defineTheme()
  registry.ts         THEMES in picker order, DEFAULT_THEME_ID, STOCK_THEME_ID, themeById(), isThemeId()
  boot.ts             what index.html's boot script needs from the registry, and how it is inlined
  vitePlugin.ts       the build step: inlines the boot data, serves the stylesheets in registry order
  stylesheets.d.ts    the type of the generated `virtual:theme-stylesheets` module
  default/index.ts    the stock look ("Original"): no stylesheet
  families/night/index.ts, families/night/night.css   the night family: BP Night's and Volt's shared structure
  bp-night/index.ts   BP Night, the default theme (night family)
  bp-night/bp-night.css   its palette and signature
  volt/index.ts, volt/volt.css   Volt, the night family in electric lime
  otsr/index.ts, otsr/otsr.css
  aztecan/index.ts, aztecan/aztecan.css, aztecan/starfield.ts, aztecan/StarfieldEffect.ts
  tests/              registry and decoupling checks (aztecan/tests/ for the starfield)
```

### The definition

```ts
export const otsrTheme = defineTheme({
  id: 'otsr',
  labelKey: 'appearanceSettings.skin.otsr',
  appearance: 'light-and-dark',
  assistantBubble: 'solid',
  webFonts: STOCK_WEB_FONTS,
  family: null,
  stylesheet: 'otsr.css',
  firstPaintDark: null,
  options: [/* see Theme options */],
  effects: [],
});
```

| field | meaning | read by |
|---|---|---|
| `id` | the stored `skin` preference value and the `data-skin` attribute value; also the folder name | everything |
| `labelKey` | i18n key (namespace `settings`) of the name in the picker | Settings |
| `appearance` | `light-and-dark`, or `dark-only`: the theme has no light look, so the light/dark setting is ignored (see [Dark-only themes](#dark-only-themes)) | `src/shared/themeMode.ts`, the boot script, Settings |
| `assistantBubble` | `off`, `translucent` or `solid`: the agent-reply bubble for a user who has not chosen one | `readStoredAssistantBubble`, the boot script |
| `webFonts` | Google Fonts families the stylesheet names; `[]` for none | `SkinProvider` (`applySkinWebFonts`) |
| `family` | the family whose shared stylesheet the theme builds on (`nightFamily`), or `null` | the Vite plugin, `applySkin`, the boot script |
| `stylesheet` | file name of the stylesheet in the theme's folder, or `null` (the stock look) | the Vite plugin |
| `firstPaintDark` | the dark canvas colour to paint before the app stylesheet arrives, or `null` | the Vite plugin (inline `<style>` in `index.html`) |
| `options` | the dials the theme exposes (see [Theme options](#theme-options)) | Settings, `SkinProvider`, the boot script |
| `effects` | components that put generated content on the page while the theme is active | `SkinProvider` |
| `composer` | where the composer's controls go ([COMPOSER_LAYOUT.md](COMPOSER_LAYOUT.md)) | `ChatComposer`, through `ChatInterface` |
| `sidebar` | `{ projectLinks }`: whether the sidebar draws the links out to the project (see [Theme data](#theme-data)) | `SidebarContent` → `SidebarHeader`, `SidebarFooter` |
| `transcript` | `{ avatars }`: whether messages carry your avatar and the agent's (see [Theme data](#theme-data)) | `MessageComponent`, through `TranscriptLayoutContext` |

`defineTheme` only keeps the id a literal type, so `ThemeId` is the union of the registered ids.

### The registry

`src/themes/registry.ts` is the one list:

```ts
export const THEMES = [bpNightTheme, voltTheme, defaultTheme, otsrTheme, aztecanTheme] as const;
export const DEFAULT_THEME_ID: ThemeId = bpNightTheme.id;
export const STOCK_THEME_ID: ThemeId = defaultTheme.id;
```

- **Order** is the picker order and the stylesheet order.
- **`DEFAULT_THEME_ID`** (`bp-night`) is what an unset or unknown `skin` preference resolves to.
- **`STOCK_THEME_ID`** (`default`, shown as "Original") is the unthemed stylesheet: applying it *removes* the
  `data-skin` attribute, so the stock CSS needs no selector and stays exactly the original look. Its id is historical
  (stored preferences hold it), hence the folder `src/themes/default/`.

App-side consumers read only the registry:

| consumer | reads |
|---|---|
| `src/shared/skin.ts` (`readStoredSkin`, `applySkin`, `applySkinWebFonts`) | `isThemeId`, `DEFAULT_THEME_ID`, `STOCK_THEME_ID`, `family`, `webFonts` |
| `src/shared/skinOptions.ts` | `options` |
| `src/shared/assistantBubble.ts` | `assistantBubble` |
| `src/shared/themeMode.ts` → `ThemeContext` | `appearance` |
| `SkinProvider` (`src/shared/context/SkinProvider.tsx`) | the above, and `effects` |
| Settings › Appearance (`AppearanceSettingsTab.tsx`) | `THEMES` (order, `labelKey`), `options`, `appearance` |
| `src/main.tsx` | `virtual:theme-stylesheets` (generated from `stylesheet`) |
| `index.html` boot script | data generated from the registry at build time |

The runtime keeps the word *skin* where it names stored or rendered state (the `skin` and `skinOptions`
preferences, `data-skin`, `SkinProvider`/`useSkin`), because those names are in users' stored preferences and in
every stylesheet, and because `ThemeContext` already means light/dark.

### Stylesheets

The stylesheets stay statically bundled, so a theme's CSS applies before the first paint. `src/main.tsx` imports
`virtual:theme-stylesheets` after `index.css` and KaTeX; the Vite plugin (`src/themes/vitePlugin.ts`) generates that
module as one `import` per registered theme with a stylesheet, in registry order, with a family's stylesheet just
before its first member (`themeStylesheetPaths`). Every theme rule is scoped to its own `data-skin` (a family's to its
`data-skin-family`), so the themes never compete with each other; coming after the app and KaTeX, each weighs what it
did as a stylesheet layered on the bundle, and a member's own rules come after its family's.

Every theme's rules are loaded, active or not. A rule scoped to an inactive theme still costs a little at every
style recalc: the browser files it under the key of its last compound and tests it on every element with that key
before the scope fails. Loading only the active theme was weighed and not done: the stylesheet must apply before the
first paint and after the app's CSS, and the boot script knows the theme only at run time, so it would have to inline
every theme's CSS into `index.html` (sent uncached on every launch) or write a render-blocking `<link>` with
`document.write`, and the dev server orders CSS differently again. Sharing the family layer removed the cost that
mattered (Volt was 1,100 lines of inactive rules, about 30% of the selector-matching time on a BP Night page; it is
now a few signature rules); OTSR's and Aztecan's rules remain, see [Selector cost](#selector-cost).

A standalone stylesheet keys on the attribute, with the app's normal `.dark` class for dark mode:

```css
:root[data-skin="example"] {
  --primary: 30 55% 39%;
  --palette-blue-500: 154 95 44;       /* blue accents become copper */
  --radius: 0.125rem;
  --font-sans: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}
:root[data-skin="example"].dark {
  --background: 200 9% 6%;
  --terminal-dark-background: #0f1112;
  --app-theme-color-dark: #0f1112;
}
```

Prefer token overrides to rules on components; keep any signature rules on stable hooks (`role="tablist"`,
`.chat-composer-shell`, `.chat-messages-pane`, the `data-surface` hooks below, …).

Keep selectors cheap to match: see [Selector cost](#selector-cost).

A theme that puts something *behind* the app (the Aztecan starfield) needs the large containers to be see-through.
They carry `data-surface` hooks for that, with no look of their own: `app-shell` (the root container), `sidebar`,
`sidebar-drawer` (the mobile drawer), `sidebar-overlay` (the drawer's full-screen layer), `sidebar-panel` (the
docked sidebar's frame on wide screens), `quick-settings` and `quick-settings-body`. `index.css` reads `app-shell` and `sidebar-overlay` for layout only: they pad themselves clear
of the landscape safe areas, so the PWA side offset skips them. The header (`.pwa-header-safe`), the composer form
and the settings dialog (`.modal-backdrop > [role="dialog"]`) already had stable hooks.

### The boot script

`index.html` applies the stored theme, its options, the `.dark` class and the agent-bubble style in the head, before
the body is parsed or painted, from the localStorage mirror of the preferences, so the page never flashes another
look. The script's logic is written in `index.html`; its data is not. It holds two placeholders that the Vite
plugin replaces from the registry (`src/themes/boot.ts`), in dev and in the build:

- `__THEME_BOOT_DATA__`: `{ default, stock, themes: { <id>: { darkOnly, assistantBubble, family } } }` as JSON (the
  script sets `data-skin-family` for a family member, as `applySkin` does);
- `__THEME_FIRST_PAINT_CSS__`: one rule per theme with a `firstPaintDark`, e.g.
  `html.dark[data-skin="bp-night"] { background: #000; color-scheme: dark; }`, so the canvas is black from the first
  frame, like the launch screen.

So the two copies cannot drift. `src/shared/tests/bootScript.dom.test.ts` renders `index.html` through the same function
the plugin uses, runs the real script, and requires the same attributes and `dark` class as React's own resolution
(`skin.ts`, `themeMode.ts`, `assistantBubble.ts`) for every theme and the edge cases.

### Dark-only themes

Under a `dark-only` theme the light/dark setting is ignored: the page is dark whatever the setting (Light, Dark or
System) and whatever the OS says. The rule lives in one place, `resolveIsDarkMode` in `src/shared/themeMode.ts`, and
the boot script follows it. The setting itself is kept, so switching to a theme with a light look restores the
user's choice. Settings › Appearance hides the light/dark control while such a theme is active and shows a one-line
note instead ("BP Night is dark only", `appearanceSettings.theme.darkOnly`); the quick-settings panel hides its
dark-mode switch the same way.

### Theme families

A **family** is the structure several themes share: one stylesheet, keyed on `data-skin-family="<id>"`, that holds
every rule reshaping the app (layout, type, touch targets, motion, the transcript, the composer, the sidebar) and
reads tokens the member themes define. A member's definition names the family (`family: nightFamily`); `applySkin` and
the boot script then set `data-skin-family` beside `data-skin`, and the Vite plugin bundles the family's stylesheet just
before the first member's. A member's stylesheet holds only:

- its **palette**: the family's tokens, on `html.dark:where([data-skin="<id>"])`;
- the **values of its signature** as tokens, where the family's rule only needs a value (a glow's box-shadow, the
  app mark's data URI, the selection colour);
- its **signature rules**, where the look needs a rule the other members do not have (Volt's diffs, toasts and
  shimmer; each member's drawing of the composer sweep). They come after the family's rules and weigh the same, so
  they win.

When a component's markup changes, the family's rule changes once for every member. A family is defined in
`src/themes/families/<id>/index.ts` (`defineThemeFamily({ id, stylesheet })`); it is not a theme and is not in the
registry, which stays the one list of themes. `registry.test.ts` checks that each family stylesheet exists, that it is
bundled before its members, and that no theme declares an option named `family` (it would collide with
`data-skin-family`).

#### The night family's tokens

`src/themes/families/night/night.css` (BP Night and Volt). The family defines the derived and shared tokens
(`--n-0`, `--n-text`, `--n-line`, `--n-line-2`, `--n-accent`, `--n-accent-glow`, `--n-name`, `--n-red`, fonts, easings,
`--n-hair`, the radii, `--radius`, `--nav-glass-blur`, `--nav-glass-saturate`, `--nav-float-shadow`, and `--n-frame-line`,
the composer frame's line by state, see [The composer frame](#the-composer-frame)); a member defines:

| Token | Role | BP Night | Volt |
|---|---|---|---|
| `--n-0-rgb` | the canvas (channels) | `0 0 0` | `5 7 3` |
| `--n-1` | the raised surface: cards, code, composer, activity tab, menus, dialogs, sheets, the strip | the canvas | `#0b0e07` |
| `--n-3`, `--n-4` | press wash, segmented-control thumb | `#1e1e21`, `#2a2a2e` | `#182012`, `#242b1b` |
| `--n-row-press` | a sidebar list row under the finger (instant on, 250 ms fade out) | `#2c2c2e` | `#2b3420` |
| `--n-text-rgb`, `--n-text-hi`, `--n-text-2`, `--n-text-3` | text, headings, secondary text, captions | `#f2f2f3`, `#fff`, `#b4b4b9`, `#8b8b91` | `#eef2e6`, `#f8fbf1`, `#b3b9a7`, `#8b9180` |
| `--n-white-rgb` | the white that washes and hairlines mix from | `255 255 255` | the text white |
| `--n-accent-rgb`, `--n-accent-strong`, `--n-accent-tint`, `--n-accent-line`, `--n-accent-ink` | the accent, pressed, wash, hairline, ink on it | pink | lime |
| `--n-name-rgb` | names: agent card labels, live tokens | blush | pale lime |
| `--n-claude-rgb`, `--n-codex-rgb` | a session's agent on its tile: the mark and a 14% tile of its colour, also on the open session | `#c4a05a` dark gold, `#8e8cf2` blue-violet | the same |
| `--n-red-rgb` | errors | `255 90 82` | `255 90 82` |
| `--n-green-rgb` | a diff's added count (`+12`); the removed count is the red | `98 201 138`, a muted sage, 9.6:1 | the lime |
| `--n-usage-1` … `--n-usage-4` (optional) | plan usage's colour ramp after the white, deepening every 5% | 藕荷 `#d8a8cb`, the pink, 粉红 `#f26a96`, 大红 `#ec3440` | the family default: white and lime mixed, lime, lime and red mixed, red |
| `--n-model-{fable,opus,sonnet,haiku}-rgb` (optional) | the model pill's hue per model family | the family default: Fable violet `#bfa4ff`, Opus sky `#7cc0f5`, Sonnet sand `#e8b48c`, Haiku mint `#84d6c0` | the same |
| `--n-effort-{minimal,low,medium,high,xhigh,max,ultra}` (optional) | the effort after the model's name, green to red, weakest to strongest | the family default: teal, sage, olive, amber, orange, red, crimson | the same |
| `--n-mark` | the app mark (a data URI cannot read a variable) | pink factory | lime factory |
| `--n-scroll-thumb`, `--n-selection` | scrollbar thumb, text selection | accent at 55%, 45% | 45%, 35% |
| `--n-send-glow`, `--n-composer-focus-line`, `--n-composer-focus-glow` | the glows | one soft pink glow each | the halo and the aura |
| `--n-bubble-fill` | your message's bubble, a filled surface with no edge | the surface with a quarter of the pink, a dusty rose (`#503f48`), white 9.8:1 | the press wash with a breath of lime (`#232d15`), 12:1 |

plus the semantic tokens (`--background` … `--nav-*`, `--app-theme-color-dark`). Volt's own extra tokens are
`--v-*` (`--v-core-rgb`, `--v-halo`, `--v-aura`, `--v-red-pale`), read only by its signature rules.

#### The composer frame

The night composer is a tray drawn by one hairline. Two things share that line: the light that runs
along its top while a turn started here is responding, and the activity tab that sits on it.

**What made it uneven** (measured at a real device scale of 3, 466×678; see "Measuring hairlines"
below):

- The tray's border is `--n-hair`, 0.5px at 2x and above. Both engines snap a border's width to
  whole device pixels: WebKit floors it, Blink applies CSS's "snap as a border width". So it is one
  device pixel on every side, at 2x and at 3x. The idle and focused frame were already even.
- The running light was a 1px (three device pixels) gradient line placed *inside* the border, at the
  top of the padding box. While it passed, the top edge was four device pixels thick against one on
  the sides; under reduced motion it rested there, at the left end, the whole turn.
- The activity tab's sides were the stock `border` (1px, three device pixels). The tab floated 3px
  above the tray, because the shell's 4px top padding was not accounted for. It also stood 2px
  outside the tray's left edge, because its rail was inset by the stock 8px while the night shell
  pads by 10px. The tab was an open bracket of thicker lines hanging over the tray. It also carried
  the stock tab's faint white shadow beside its sides.

**How it is drawn now:**

- **One colour token.** The line is `--n-frame-line`, set on `.chat-composer-shell` by state:
  - the accent hairline at rest;
  - `--n-composer-focus-line` under `:focus-within`;
  - accent at 45% while `data-activity="stoppable"`, which wins over focus as before.

  The form's border and the activity tab's border both read the token, so the tab always matches
  the tray. `data-activity` (`stoppable` or `running`) is set by ChatComposer from the activity it
  shows, replacing the `:has([data-slot="activity-stop"])` rule.
- **The light runs on the line.** It is a `border-top` of its own, snapped like the tray's border,
  so it covers exactly the line's top row. It is drawn by `[data-slot="composer-frame"]::after`.
  The frame is the box around the form, the form's size, because the form clips its children to
  its padding box, inside its border. The light stays on the straight run of the top edge, between
  the corner radii:
  - it is 38% of that run wide;
  - it travels the other 62% (`translateX(calc(100% * 62 / 38))`);
  - it fades in and out at the ends.

  So nothing has to clip it to the tray's curve, and it moves by transform and opacity only. Each
  member fills its border box: BP Night with a pink gradient; Volt with its ramp on the line and
  its halo just below it, inside the tray.
- **The tab sits on the line.** The rail (`.chat-activity-rail`) holds the run tray
  (`composer/RunTray.tsx`) in the shell's flow, right above the frame. It reaches down over the
  frame by `--activity-tab-overlap` (a negative bottom margin).
  - The stock shell keeps `1px`: the tab reaches 1px down over the input's border and joins it.
  - The night family sets `0`, so the tab's bottom edge is the tray's top edge. It insets the tab
    by the tray's corner radius, so its sides land exactly where the top edge stops curving.
  - No shadow.

**Measuring hairlines.** Chrome's device-metrics emulation does not snap border widths at the
emulated scale: a 0.5px border computes to 1px, three device pixels at 3x. Screenshots for
hairline work must use a real scale: start Chrome with `--force-device-scale-factor=3` and leave
the emulated scale at 0. Then `getComputedStyle` reports 0.333px, as WebKit does on the iPhone.

**A whole number of device pixels at every scale.** The frame's line is `calc(4px / var(--dpr))`,
about 1.5px on the Duo, and every field, select, outline button (`.border-input`) and the sidebar
search carry the same `--n-frame-hair` and resting `--n-frame-line`, so all the boxes you type into
or press weigh the same (2026-12-15: at two device pixels, beside fields at 3% to 13% white, they
read as hairlines of unequal weight). `--dpr`: index.html's
head script sets `--dpr` to `devicePixelRatio` before the first paint and keeps it current when the
ratio changes. A fixed width fits only some ratios: 0.7px was two device pixels at 3x but floored to
one at 2.5x and 2.625x, where the corners measured thinner than the edges and unequal top to bottom
(focused, at 2.625x: corners' brightest pixel 92 to 100 against the edges' 149). With the computed
width every corner measures within a few percent of the edges at 2.5x, 2.625x and 3x.

**Focus lights the line.** Focused, the frame's line takes the theme's full focus colour (not
halved like the resting line) with a faint glow; there is no spread ring. The ring beside the line
had read as a thicker, duller border rather than a highlight.

### Hooks, theme data and tokens

A theme reaches the app in three ways, each with one owner. The composer was the first part built this way
([COMPOSER_LAYOUT.md](COMPOSER_LAYOUT.md)); the sidebar, the transcript, motion and colour follow it.

| what the theme changes | how | owner |
|---|---|---|
| how something looks | its stylesheet styles **hooks** the markup exposes | the theme's CSS |
| what is drawn, and in what order | **theme data** in its definition (`composer`, `sidebar`, `transcript`) | the component, which renders it or leaves it out |
| a value many rules share (colour, radius, font, motion) | **tokens** | `index.css` and `tailwind.tokens.js` declare them, a theme sets them |

So a theme's stylesheet never hides or reorders markup, never keys on a Tailwind utility class or on a substring of
the class attribute (the one exception, [Colour by role](#colour-by-role), says why), and never fights another rule
with `!important` over a duration.

#### Hooks

A hook says what an element is and what state it is in, set by the component from the same props that choose its
classes. A rule on a hook therefore does not depend on which classes tailwind-merge kept. Before, the night family
found the desktop session row by the substring `rounded-md border p-2`; tailwind-merge drops `bg-card` from between
those classes only while the row is selected, active or processing, so the row's type sizes applied in those states
only.

- `data-slot="<name>"`: what the element is.
- `data-state="<value>"`: one state out of several (`open`/`closed`, `on`/`off`, `selected`).
- A boolean attribute, present or absent, where states combine: a session row can be selected and processing.
- `data-variant`: which of a component's designs is drawn (the touch card or the desktop row).
- `data-provider`: which agent a tile shows.

No rule keys on an aria label, title or placeholder: those are translated, and a rule on the English text stopped
applying in zh-CN (`registry.test.ts` checks every theme for it). A control a theme needs to reach carries a
`data-slot` instead, and keeps its aria label for accessibility.

| Slot | Element |
|---|---|
| `composer-send` (`data-state` `send`, `stop`, `options`) | the send key: send, stop, or the send menu while a turn runs |
| `composer-attach`, `composer-clear`, `composer-schedule` | composer icon buttons |
| `composer-commands-count` | the count badge on the commands button |
| `queued-message`, `queued-message-label` | the queued message card above the composer, its "Queued" label |
| `steered-message` (`data-status`: `sending`, `accepted`, `withdrawing`, ...) | a message steered into the running turn, as a card above the composer until it is read |
| `prompt-input-footer`, `prompt-input-tools`, `prompt-input-actions` | the composer's toolbar row, its start cluster, its end cluster (COMPOSER_LAYOUT.md) |
| `composer-frame` | the box around the composer's form, the form's size (it carries the night family's running light) |
| `composer-model-pill` (with `data-model-family` `fable`, `opus`, `sonnet` or `haiku` when known), `composer-effort` (with `data-effort`, the level the turn runs at), `composer-mode-pill`, `composer-plan-usage-pill` (with `data-level` `normal` or `high`) | composer status pills |
| `activity-stop` | Stop on the activity tab above the composer |
| `stop-task` | the stop circle on a running agent or workflow card |
| `copy-message`, `copy-format` | a message's copy control |
| `copy-format-tag` | the copy control's format tag (MD, TXT) |
| `header-tabs` | the workspace tabs (Chat, Files, …) |
| `workspace-pane` | the box around a non-chat tab's content (Files, Shell, Git, browser, plugins); the night family pads it clear of the quick-settings handle |
| `setup-notice`, `setup-notice-icon`, `setup-notice-title`, `setup-notice-body`, `setup-notice-command` | Settings › Tasks while TaskMaster is missing: the install notice, its icon tile, title, text and the install command |
| `account-card` (`data-provider`), `account-row-title`, `account-row-detail` | Settings › Agents › Account: an agent's sign-in card and the title and detail of each of its rows (status, CLI, login) |
| `new-session-empty`, `new-session-ready`, `continue-session-empty` | the empty transcript's states: a new session (its ready line under the model card), or a session with nothing loaded yet |
| `sidebar-header`, `sidebar-footer` | the sidebar's header (logo, keys, mode tabs, search) and its footer (Settings, the project links) |
| `app-mark` | the app's logo tile in the sidebar header |
| `sidebar-actions` | the touch header's keys (refresh, new project) |
| `sidebar-search`, `sidebar-mode-tabs` (the active tab is `aria-pressed="true"`), `sidebar-refresh`, `sidebar-new-project`, `sidebar-hide`, `sidebar-backdrop` | the sidebar and its mobile drawer |
| `project-list` | the project list (the projects and their sessions) |
| `project-header` | a project's sticky header: its row and the backdrop behind it |
| `project-row` (`data-variant` `card` or `row`; `data-selected`, `data-starred`) | a project's row: the touch card or the desktop row |
| `project-chevron` | the expand chevron's box on the touch card |
| `project-sessions` | the list of a project's sessions, with New Session first |
| `session-row` (`data-variant` `card`, `row` or `tree`; `data-selected`, `data-processing`, `data-active`) | a session's row: the touch card, the desktop row, or a row of a project's fork tree in either layout. `data-active`: touched in the last ten minutes |
| `conversation-row` (`data-selected`) | a row of the sidebar's Conversations list (recent sessions across projects) |
| `conversation-item`, `session-node` | the cell around a Conversations row; a project's session in its fork tree (adjacent cells are what the touch list's dividers key on) |
| `session-row-title`, `session-row-time`, `session-row-subtitle` | a session row's title, its time at the top right, and its second line (the project, or the message count) |
| `session-actions` | a row's pin and options menu (the Conversations list places it on the second line on touch) |
| `provider-tile` (`data-provider` `claude`, `codex`, `cursor`, `opencode`; `data-state="selected"` for the open session) | a session's icon: its agent's logo on a tile (`ProviderTile`), in the session lists, the session sheet and the workspace header |
| `favorite-toggle` (`data-state` `on`, `off`), `project-action`, `session-pin` | project and session row controls |
| `dialog-content`, `sheet-content` | a centred dialog, the bottom sheet |
| `transcript-card` and its parts | transcript cards (TRANSCRIPT.md, "Cards") |
| `history-status` (`data-state` `loading`, `more` or `window`) | the line at the top of the transcript: loading older messages, "Showing 20 of 40", or the windowed view's "Showing the last N" |
| `message-header`, `message-author`, `message-time` | an error row's header: the "!" marker, its label and its time (agent prose has no header; its time, model and copy are on the turn end) |
| `message-bubble`, `message-meta-reveal`, `message-meta`, `message-edit`, `message-fork` | your message's bubble, the row under it that opens on hover, focus or a tap (`data-meta="open"` on the row), and that row: time, copy, edit, branch |
| `activity` (`data-state` `open`, `closed`; `data-live`) and its parts `activity-summary`, `activity-chevron`, `activity-icon`, `activity-text`, `activity-label`, `activity-target`, `activity-failed`, `activity-edits`, `activity-edit` (`data-kind` `edit`, `new`), `activity-edit-icon`, `activity-edit-name`, `activity-rows` | one activity: the summary line, the edit lines under it, the opened rows (TRANSCRIPT.md, "Rows") |
| `turn-end` and its parts `turn-meta`, `turn-time`, `turn-meta-dot`, `turn-actions`, `turn-files`, `turn-files-header`, `turn-files-list`, `turn-file` (`data-kind`), `turn-file-mark`, `turn-file-path`, `turn-file-folder`, `turn-file-name`, `turn-files-more` | the end of a finished turn: the meta line (time, model, copy, speak) and the files card |
| `queue`, `queue-item` (`data-status`), `queue-title`, `queue-progress`, `queue-progress-fill` | the steps card (the todo list), its "Todo List" title and its progress bar |
| `bg-tasks` (`data-state` `open`, `closed` with two or more tasks), `bg-task-kind`, `bg-task-tokens` | the background-tasks strip, a task's kind label, an agent's token count |
| `scroll-to-bottom` | the scroll-to-bottom key above the composer |
| `status-dot` (`data-tone`) | a live status dot (StatusDot) |
| `brand-tile`, `auth-card` | the login card's mark tile and the card itself |
| `brand-mark` | the app mark on the login card |

Class hooks of the same kind: `reasoning-trigger`, `reasoning-label`, `reasoning-seconds`, `reasoning-summary` and
`reasoning-content` (the thinking row and its opened body), `chat-composer-shell` (with `data-activity`
`stoppable` or `running` while the activity tab shows), `chat-messages-pane`, `chat-message` (with `user`,
`assistant`, …), `chat-activity-rail` (the activity tab's rail), `chat-activity-tab`, `prompt-input-button` (the
composer's icon buttons), `nav-divider`.

A hook's rule is scoped to its region where a rule must outweigh a generic one: a transcript hook is written under
`.chat-messages-pane`, a sidebar row under `[data-surface="sidebar"]`, so that it outweighs a colour mapping such as
`.dark\:text-gray-400`.

#### Theme data

What a theme draws is data in its definition, read by the component that draws it:

| field | type | stock | night |
|---|---|---|---|
| `composer` | `ComposerLayout` ([COMPOSER_LAYOUT.md](COMPOSER_LAYOUT.md)) | every control in the row | one flat row, Schedule and Clear context in the send key's hold menu |
| `sidebar.projectLinks` | `boolean` | `true`: Report issue (and the community link where the build shows one), the GitHub star badge, the version line | `false` |
| `transcript.avatars` | `boolean` | `true`: your avatar beside your message on wide screens | `false` |

The types are in `src/themes/chromeLayout.ts` (and `composerLayout.ts`); the values beside the theme
(`STOCK_*_LAYOUT` in `src/themes/default`, `NIGHT_*_LAYOUT` in `src/themes/families/night`). Components read the
active theme with `useActiveTheme()` (`src/shared/context/SkinContext.ts`); the transcript's rows read
`TranscriptLayoutContext`, which `ChatInterface` provides and which defaults to the stock layout outside it (an
exported document). The error and tool rows' markers ("!", the wrench) are not avatars and stay. Before, the night
family drew these parts and hid them in CSS: `display: none` on every `.rounded-full` in your message, on links
found by `href*=` and on the version line found as `:last-child > .text-center`. The hidden link's wrapper still
took its padding, and the hidden star badge still asked GitHub for its count on every launch.

#### Motion tokens

`tailwind.tokens.js` routes Tailwind's motion classes through tokens that have **no default**:

- every `transition*` class and every `duration-*`: `var(--motion-duration, <its own value>)`;
- every `ease-*` and the transition classes' curve: `var(--motion-ease, <its own curve>)`;
- `animate-pulse`: `pulse var(--pulse-duration, 2s) …`;
- `.shimmer` (`index.css`): `var(--shimmer-duration, 2s)`.

Unset, each class keeps its own value, so the stock stylesheet computes exactly as before. A theme that wants one
tempo sets the token once instead of overriding the classes; the night family sets `0.22s` on its spring curve, a
2.4 s pulse and a 2.6 s shimmer.

Reduced motion has one owner, `index.css`'s `prefers-reduced-motion: reduce` rule: animations end at once on their
last frame, and no transition starts (`transition: none`). A theme declares its own animations under
`prefers-reduced-motion: no-preference` only, so reduced motion starts none of them. (The rule used to set
`transition-duration: 0.01ms`: the same end state, but every restyled row still started a transition and cost a style
recalc when it ended; see [Selector cost](#selector-cost) for the numbers.) The drawer's slide and dim have one
owner, `index.css`'s `[data-surface="sidebar-overlay"]` rules, which a theme times through `--drawer-duration` and
`--drawer-ease`.

Before, the night family set `transition-duration: 0.22s !important` on four transition classes, which also flattened
every transition the family itself timed (a row's 0.28 s press spring, a menu item's 0.12 s wash) to 0.22 s; the
status dots' breath needed `!important` to outweigh the family's own `.animate-pulse { animation-duration: … !important }`;
a second reduced-motion rule (`* { animation: none !important; transition: none !important }`) competed with
`index.css`'s; and the drawer and its dim had a third timing of their own.

#### Colour by role

Where the stock design reads a token, the theme sets the token: a member's semantic tokens are its palette
(`--muted-foreground` is exactly `--n-text-2`, written as HSL channels), so `text-muted-foreground` needs no rule.

Where the stock markup hard-codes a Tailwind colour for a state (blue info, amber caution, green success, red
error) or for a dark surface or line, a palette token cannot recolour it by role. A token is one shade, and the
stock spends one shade on several roles: amber-500 is caution text and the attention dot, green-400 a success
label, a file-type icon and a diff sign, and blue-900/20 is a tint whose alpha the family replaces with its own.
Remapping those tokens would recolour the attention dot, the file icons and the diffs, and turn a 20% tint into a
pink wash. So the night family names its tones once, as tokens (`--n-tone-info`, `--n-tone-caution`,
`--n-tone-success`, `--n-tone-danger`), and one section of `night.css`, "Colour by role", maps the stock's classes
onto them: one exact class per selector (cheap to match: the browser files each under its class), grouped by role.
It is the only section that reads colour classes. A member can retune a tone without touching a rule.
A diff's counts (`DiffStatsBadge`: the files card, a tool card's header) are a role of their own, `--n-tone-added`
and `--n-tone-removed`, keyed on the badge's `data-slot="diff-added"` and `"diff-removed"`: green and red say which
way the lines went, where the success map would have turned the `+` white.

Beside it, "Control treatments" restyles kinds of controls on their semantic classes: a destructive button is a red
outline, a disabled accent fill a wash, a white fill the accent fill.

Before, two rules matched substrings of the class attribute: `[class*="bg-blue-"][class*="/"]` (any blue
background plus a slash anywhere in the class list, so a solid blue button with an unrelated `w-1/2` became a tint)
and `.rounded-full[class*="bg-green"]` (which also gave the green 10% pills a glow). They are now the exact tint
classes and the solid dot fills.

### Theme options

A theme can expose dials for its own signature elements (how strong a background texture is, whether edges are
chamfered, …), declared as data in its definition's `options`:

```ts
{ id: 'dotField', kind: 'select', default: 'faint', choices: [{ value: 'off' }, { value: 'faint' }, { value: 'normal' }, { value: 'strong' }] },
{ id: 'chamfers', kind: 'toggle', default: true },
```

- Settings › Appearance › Skin renders the controls **from the declaration** (a toggle per `toggle`, a `<select>`
  per `select`); no UI code per option. A theme with no options shows no card.
- Each option is applied as **`data-skin-<kebab-id>="<value>"` on `<html>`** (`dotField` → `data-skin-dot-field`),
  by `SkinProvider` and by the boot script. The stylesheet keys on it:

  ```css
  [data-skin="otsr"][data-skin-dot-field="off"] .chat-messages-pane { background-image: none; }
  [data-skin="otsr"]:not([data-skin-chamfers="false"]) [role="tablist"] { clip-path: var(--otsr-chamfer-sm); }
  ```

  Write selectors so that a **missing attribute means the default** (`:not([…="false"])`, or a rule for both the
  absent attribute and the default value).
- Values are stored per theme under the `skinOptions` preference (`{ otsr: { dotField: 'faint' } }`), so switching
  themes keeps each one's settings. Only declared options with declared values are read, written or applied; anything
  else falls back to the option's default.

### Theme effects

Generated content belongs to the theme that needs it, not to the app. A definition lists `effects`: React components
that `SkinProvider` renders while the theme is active, passing the theme's option values. Each one manages its own
DOM in an effect and renders nothing. Aztecan's sky is `aztecan/StarfieldEffect.ts`: it draws the starfield
(`aztecan/starfield.ts`, seeded, tested in `aztecan/tests/starfield.dom.test.ts`) into `#aztecan-starfield` once per page
load, again when the stars option changes, and removes it when the theme is left or the option is off. CSS does the
animating.

### Web fonts

`SkinProvider` keeps one `<link id="skin-web-fonts">` in `<head>` whose href follows the active theme's `webFonts`,
and removes it for a theme that needs none. BP Night uses the system fonts, so the default theme makes no font
request at all (the user is often behind a VPN where Google Fonts is slow). The stock families
(`STOCK_WEB_FONTS`, exported by `src/themes/default`) are named by the stock stylesheet, so a theme layered on it
lists them too. Use only freely licensed fonts (OFL or similar).

### i18n

Labels live in `src/modules/i18n/locales/<locale>/settings.json` under `appearanceSettings`:

- the theme's name at its definition's `labelKey` (`skin.bpNight`, `skin.default`, …); `skin.label` and
  `skin.description` are the picker's own. Theme names are not translated, except "Original";
- `skinOptions.<id>.<option>.label`, `.description`, and one key per select choice value
  (`skinOptions.otsr.dotField.faint`);
- `theme.darkOnly`: the note shown instead of the light/dark control, with the theme's name as `{{theme}}`.

Every string is read with a `defaultValue`, so a locale that lacks a key falls back to English rather than showing
the key. Translate at least `en`, `zh-CN` and `zh-TW`.

### What holds it together

- `src/themes/tests/registry.test.ts`: every definition sits in the folder named by its id, its stylesheet exists,
  its label key exists in `en`; the default and stock ids are registered; and no theme id appears in app code or
  `index.html` outside `src/themes/`.
- `src/shared/tests/bootScript.dom.test.ts`: the boot script and React agree (above).
- `src/shared/tests/skin.test.tsx`, `skinOptions.test.tsx`, `assistantBubble.test.tsx`, `themeContext.test.tsx`: the
  store, the attributes, the bubble default and the dark-only rule.

### The registered themes

| id | name | look | source | design package |
|---|---|---|---|---|
| `bp-night` (default) | BP Night | two colours: a layered near-black (almost-off OLED canvas, raised surfaces one step up) and one hot pink, with white and greys; surfaces drawn by pink hairlines, poster-type labels, SF Pro / SF Mono, no avatars or reply bubble; dark only | designed for this app on an iPhone Duo (outer and unfolded) | none: the stylesheet is the source, see below |
| `volt` | Volt | BP Night's structure in electric lime: an olive-black canvas, raised olive-grey surfaces drawn by lime hairlines, one chartreuse accent with a two-ring glow on the key accents, pale lime for names; dark only | designed for this app from an energy-slash reference (lime on black) | none: the stylesheet is the source, see [Volt](#volt) |
| `default` (stock) | Original | the unthemed stylesheet | upstream CloudCLI | none |
| `otsr` | OTSR | lab white and near-black, copper, square corners | the [OTSR](https://github.com/Aztech-Lab/OTSR) application (`src/tokens.css`) | [`themes/otsr`](../../themes/otsr/README.md) |
| `aztecan` | Aztecan | a starfield and halo behind frosted glass panels, cyan, Inter, pill tabs | the [Aztech Labs website](https://aztecan.net/) (`styles.bundle.css`); dark only on the site, light derived | [`themes/aztecan`](../../themes/aztecan/README.md) |

The choice is stored on the server, so it follows the user to every device. Choosing "Original" is how to see the
app without the BP Night look.

## BP Night

`src/themes/bp-night/bp-night.css` is the look the user ran for months as `theme/night.css`, injected into the
installed build by an external `apply-theme.sh`. It became a theme with one mechanical change: every `html.dark`
became **`html.dark:where([data-skin="bp-night"])`**. `:where()` adds no specificity, so every rule weighs exactly
what it did as an injected stylesheet, and it comes after the bundle, KaTeX included, where the injected `<link>`
sat. Every rule needs both the attribute and dark mode, and a dark-only theme is always dark.

Since Volt, the rules live in the night family (`src/themes/families/night/night.css`, scoped to
`html.dark:where([data-skin-family="night"])`, the same weight) and `bp-night.css` holds BP Night's palette and its
signature: the pink glows (as `--n-send-glow` and `--n-composer-focus-*`) and its drawing of the
composer sweep. The split was proved pixel- and computed-style-identical to the single stylesheet (see
[Selector cost](#selector-cost) for the method).

The theme was called `night` until it was renamed BP Night (`bp-night`). A stored `skin: "night"` is no longer a
registered id, so it resolves to the default theme, which is BP Night: no migration is needed (tested in
`skin.test.tsx` and `bootScript.dom.test.ts`). The `--n-*` custom properties keep their prefix (n for night, now the
family's); they are internal. The accent and the name colour are named by role (`--n-accent*`, `--n-name`), not by hue.

The night family styles the components through their hooks and declares what it draws as data (see [Hooks, theme
data and tokens](#hooks-theme-data-and-tokens)); when a component's markup changes, its hooks stay.

Colours outside the palette are brought into it by role, not one by one (see [Colour by role](#colour-by-role)):
status tones (blue info and amber, yellow and orange caution text pink, green and teal success text white, red error
text the theme's red), destructive buttons as a red outline, a white fill as the pink primary fill, and the Claude
mark, wherever the session's `›_` tile does not replace it, as a white mark on a faint white tile instead of the
brand orange.

### BP Night colour and type

Two colours, used with restraint: a layered near-black and one saturated, slightly cool hot pink,
with white and a few greys between them. Bold and confident, never candy. The canvas was pure black
until 2026-12; one flat black field tired the eye, so it is now an almost-off `#0b0b0d` (OLED
pixels barely lit, so nearly all of the battery saving stays) with cards, the composer, menus and
dialogs one step up at `#1c1c1f`. The values are the tokens at the top of `bp-night.css`; the
ratios are WCAG contrast on the canvas, then on a card.

| Token | Value | Role |
|---|---|---|
| `--n-0` (`--n-0-rgb`) | `#0b0b0d` | the canvas: bars, sidebar, the transcript |
| `--n-1` | `#1c1c1f` | the raised surface: cards, composer, menus, dialogs, fields |
| `--n-3`, `--n-4`, `--n-row-press` | `#2a2a2e`, `#36363b`, `#303034` | press wash, segmented thumb, a pressed list row: each a step above the raised surface |
| `--n-text` (`--n-text-rgb`), `--n-text-2`, `--n-text-3` | `#f2f2f3` 17.6 / 15.2:1, `#b4b4b9` 9.5 / 8.2:1, `#8b8b91` 5.8 / 5.0:1 | text, secondary text, the smallest captions |
| `--n-accent` (`--n-accent-rgb`) | `#edaac1` 10.4 / 9:1 | the accent, a soft neon-sign pink: pink text, the send key, switches, the caret, focus |
| `--n-accent-strong` | `#d690a9` | a pressed pink fill |
| `--n-accent-tint` | pink at 12% | washes: the open session, a disabled send key |
| `--n-accent-line` | pink at 30% | the faint hairline around raised surfaces |
| `--n-accent-ink` | `#1a0b11`, 10:1 on pink | ink on a pink fill |
| `--n-name` (`--n-name-rgb`) | `#f6d5e0` 15:1 | a pale blush for names: agent card labels, live tokens |
| `--n-red` (`--n-red-rgb`) | `#ff5a52` 6.8:1 | errors, and a diff's removed count: warmer than the pink (hue 3 against 335), the same weight |
| `--n-green-rgb` | `#62c98a` 9.6:1 | a diff's added count only: a muted sage, not a candy green |

- **Pink is precious.** Large surfaces stay black. Cards, the composer, menus, dialogs, the
  strip and the login card are black with a faint pink hairline, not grey fills. The send key is
  the only solid colour block on screen (flat pink, near-black glyph); the other pink goes on the
  open session, links, the caret and the selection, the focus ring and glow, and a few key
  accents (the thinking label, card icons, list markers, the progress bar).
- **States differ by pink intensity and white, not by hue.** Running and the current step
  breathe pink, background work breathes white; the composer's two menu pills are quiet capsules (mono type,
  no outline, a 16% wash of their own colour): model in its family's hue with the effort green to red after it, mode pink, both with a chevron; plan usage has no capsule, a 28px ring of the used share with the percent inside and the countdown beside it, deepening every 5% from white through 藕荷, pink and 粉红 to 大红; a link is pink text, inline code is white on a pink-edged chip.
- **Type with attitude.** Prose is SF Pro. Small labels (CLAUDE, THOUGHT, task kinds, card and
  section captions, every non-mono `uppercase` caption) are poster type: SF Pro, bold,
  uppercase, tracked 0.12em, at the size each already had. Machine information (times,
  counters, token counts, paths, tool calls) is SF Mono.
- **No glows on icons.** The pink is vivid enough on an OLED; only the status dots breathe.

`<html lang>` follows the interface language (`src/modules/i18n/config.ts`), so the browser picks Chinese glyphs
and line breaking by it.

BP Night has no `themes/` package: a package describes a design for any UI, and BP Night was designed directly
against this one, so its header comment (palette by role, contrast ratios) and its rules are the source.

### BP Night radii

One radius per level, as tokens at the top of `bp-night.css`; no literal radius elsewhere in the
file (the scrollbar thumb aside). A surface keeps its radius while it opens, closes or is pressed:
the press wash in the transcript takes the element's own shape, and a card's clip (its continuous
curve, see below) clips its square header and body.

**Nested corners are concentric, as iOS draws them.** Where a rounded box sits in a rounded
container's corner, its radius is the container's less the gap between them (the container's line
and padding): `inner = outer - inset`. The radius is written as that sum, from the sizes it depends
on, never as a second literal:

- the composer: `--n-r-composer = --n-composer-key / 2 + --n-composer-gap` (28px: the send key's
  radius plus its inset); the round tools at the bottom-left take the inset that puts them on the
  same centre (`--n-r-composer - --n-composer-tool / 2`, 12px);
- a menu's rows: `--n-r-card - --n-round-hair - --n-menu-pad` (one padding, 4px, for every menu);
- the segmented controls: the thumb's 6px inside an 8px frame with 2px of padding;
- a box flush in a container (a card's header and body, a code block's body, the checklist panel's
  header) has no corners of its own: the container clips it, which gives it the concentric inner
  curve.

| Token | Value | Surface |
|---|---|---|
| `--n-r-surface` | 20px | user bubble, background-tasks strip |
| `--n-r-composer` | 28px | composer (concentric with the send key, see above) |
| `--n-r-card` | 12px | transcript card, code block, menu, dialog, steps card, activity tab |
| — | 0 | card header and body, clipped by the card |
| `--n-r-inner` | 8px | box inside a card (task, result, nested command), list row, icon button, field |
| `--n-r-chip` | 6px | inline code, badge, small tile, segmented thumb |
| `--n-r-pill` | 999px | composer pills, send key, strip chips |

`--radius` (Tailwind's `rounded-lg/md/sm`) stays at 10px: it shapes every component that has no
slot, and moving it would reshape them all at once.

### Continuous corners

**The curve is iOS's, not CSS's.** CSS `border-radius` draws a circular arc: where the straight
edge meets it, the curvature jumps from 0 to 1/r, a kink an iOS eye sees at once. UIKit's
`cornerCurve = .continuous` eases the curvature in and out over about 1.6r of each edge; at the
same radius its corner sits up to 0.1r further in (2.7px at the composer's 28px, measured).
Safari has no `corner-shape: squircle` yet, so the night family draws every rounded surface's
outline itself:

- `shared/continuousCorners.ts` (pure geometry): each corner is the Figma corner-smoothing
  construction (a cubic, a shortened circular arc, a cubic) at a smoothing of 0.6, which matches
  UIKit. A box too small for the full ease (a one-line bubble) shrinks the smoothing first, so the
  corner tends to a circular arc, as UIKit's capsule does. The border's inner edge is the box inset
  by each side's width, each corner's radius less the wider of its two sides, as CSS defines it.
- `shared/ui/ContinuousCorners.tsx`: rendered as a surface's first children. It reads the surface's
  own border-box size, four radii and four border widths (so radii stay theme tokens) and writes
  the paths straight into the DOM, on every resize of the surface and for every outline at once on
  a theme switch or a new device pixel ratio; never through React state. Two layers, as CSS paints
  a box: the fill under the content (it casts the shadow), the line over it. It also sets
  `--corner-clip`, the same shape half a pixel larger, as a clip-path.
- Cost (measured with `scripts/smoke/perf.mjs --bench long`, 2026-12-09): every outline shares one
  ResizeObserver, and a batch (a page of transcript rows mounting) reads every surface's CSS before
  it writes any path; host-by-host read-then-write recalculated the page's styles once per surface.
  `--corner-clip` is registered `inherits: false` (`@property` in night.css): inherited, every
  descendant of every rounded surface carried the long `path()` string and restyled with it.
  Together they cut style recalculation while paging older rows from 7.9 to 5.9 s and while
  scrolling 300 rows from 4.9 to 3.2 s (4× CPU), close to the 5.2 / 2.7 s with no outlines at all.
- The theme opts in (base CSS hides the outline). In the night family a surface names its paint
  (`--corner-fill`, `--corner-line`, and `--corner-shadow`, a `drop-shadow()` filter, which follows
  the curve where a `box-shadow` would follow the circle) and keeps a transparent border of the
  line's width, so its layout is unchanged.
- A surface whose children reach into its corners (transcript card, code block, checklist panel,
  dialog) clips them with `--corner-clip` instead of a circular `overflow: hidden`, which would also
  clip the line drawn in the border area. A clip cuts the surface's own shadow too, so those cast
  none, or their wrapper casts it (the checklist).
- A scrolling surface would scroll its outline away: the composer's menus scroll an inner list
  (`composer-menu-scroll`) inside a surface that does not scroll.

Surfaces drawn this way: composer, user bubble, background-tasks strip, transcript cards, code
blocks, the queue, the checklist panel, the activity tab, menus, readout panels, dialogs and the
bottom sheet. Small radii (chips, pills, rows) stay CSS: under 8px the two curves differ by less
than a device pixel, and a capsule is a circle at its ends in both.

### What became of apply-theme.sh

| apply-theme.sh did | now |
|---|---|
| inject `theme/night.css` as `custom-theme.css` after the bundle | `src/themes/bp-night/bp-night.css`, the default theme, bundled after the app and KaTeX |
| `apply-theme.sh off` | Settings › Appearance › Skin › Original |
| `pin-dark.js`: patch `matchMedia` so "system" always answers dark | BP Night's `appearance: 'dark-only'`, read by `themeMode.ts` and the boot script; stricter now: an explicit Light is ignored too |
| `steer-by-default.js`: tap = steer, long-press = menu, Enter = steer | native in `ComposerSendMenu` (tap or click steers while the turn can be steered; a hold of 450 ms or a right-click opens the menu; `usePressAndHold`). Enter already steers natively. The callout/selection suppression moved onto the trigger. |
| `--app-name` + `h1 { font-size: 0 } ::before { content: var(--app-name) }` | `APP_NAME` in `src/shared/constants.ts`: the sidebar wordmark and the default tab title |
| rewrite `<title>`, `apple-mobile-web-app-title`, `theme-color` in `index.html` | written in `index.html` |
| rewrite `name`, `short_name`, `background_color`, `theme_color` in `manifest.json` | written in `public/manifest.json` |
| copy `theme/brand` icons over the stock ones, bust the cache with `?v=` | `public/icons/brand-icon-<rev>-*.png`, `public/brand-favicon-<rev>.{svg,png}`: the pink factory on black. Every file name carries a revision (`REV` in the script, now `v3`), because the server caches PNG/SVG for a year as immutable and iOS keeps home-screen icons. Sources: `public/icons/brand-icon.svg`, `public/brand-favicon-<rev>.svg` (served by name, so it is renamed with each revision); `scripts/render-brand-icons.sh` renders the PNGs and the iOS launch screens (`public/icons/brand-launch-<rev>-<w>x<h>.png`, black with the icon centred, plus their `apple-touch-startup-image` block in `index.html`) from its `SCREENS` table, deletes the previous revision's renders and points `index.html` and the manifest at the current one. |
| strip the Google Fonts `<link>` | BP Night's `webFonts: []`; the stock, OTSR and Aztecan themes load theirs |

`src/shared/tests/branding.test.ts` checks that `index.html`, the manifest and `APP_NAME` agree and that every icon
they name exists. The `theme-color` meta starts at `#000000`; once React runs, `ThemeContext` writes the dark
default `#141414` or the theme's `--app-theme-color-dark`. BP Night sets it to `#0b0b0d`, the canvas, so the status
bar and the page meet without a seam; OTSR and Aztecan keep their own.

## Volt

`src/themes/volt/volt.css` is the night family in electric lime: the same hooks, layout, radii, type, touch targets
and motion as BP Night (the family's stylesheet), with its own palette, surfaces and glows, scoped to
`html.dark:where([data-skin="volt"])`. Its signature rules are the energy slash on the composer, the activity label's
shimmer, the strip's token count, diffs and toasts. Its own extra tokens are `--v-*`; everything else is the family's
`--n-*` (below, with Volt's values). A markup change is made once, in the family.

Colour comes from an energy slash in acid lime on black: a near-white core (`#f2ffd0`), a
chartreuse edge (`#d4ff2a`/`#ccff00`), a lime body (`#a8e000`–`#8cc800`) falling off into deep
olive (`#3f5a00`), on black with an olive cast. Full-strength `#ccff00` everywhere would be the
loudest thing on the screen, so the accent is eased off it, and the glow is spent only on the key
accents. Ratios are WCAG contrast on the canvas / on the raised surface.

| Token | Value | Role |
|---|---|---|
| `--n-0` (`--n-0-rgb`) | `#050703` | the canvas: bars, sidebar, transcript, fields; also the theme-color under the status bar and the first paint |
| `--n-1` | `#0b0e07` | the raised surface: cards, code blocks, composer, activity tab, menus, dialogs, sheets, the strip, toasts |
| `--n-3`, `--n-4` | `#182012`, `#242b1b` | press wash, segmented-control thumb |
| `--n-row-press` | `#2b3420` | a sidebar list row under the finger |
| `--n-text` (`--n-text-rgb`), `--n-text-2`, `--n-text-3` | `#eef2e6` 17.8 / 17.1:1, `#b3b9a7` 10.0 / 9.6:1, `#8b9180` 6.2 / 6.0:1 | text, secondary text, the smallest captions |
| `--n-accent` (`--n-accent-rgb`) | `#d4f54a` 16.3 / 15.7:1 | the accent: the send key, focus, the open session, the active state, links, the caret, switches |
| `--n-accent-strong` | `#b5dc2c` | a pressed lime fill |
| `--n-accent-tint`, `--n-accent-line` | lime at 9%, 24% | washes (lime text on it 13:1), the hairline around raised surfaces |
| `--n-accent-ink` | `#0e1503`, 15:1 on lime | ink on a lime fill |
| `--n-name` (`--n-name-rgb`) | `#e8f5bf` 17.6 / 16.9:1 | names: agent card labels, live tokens |
| `--v-core-rgb` | `#f2ffd0` | the slash's near-white core: the send key's lit edge, the shimmer's core |
| `--v-halo`, `--v-aura` | lime at 42%, 16% | the glow's two rings; all of the glow's intensity lives in these two |
| `--n-red` (`--n-red-rgb`), `--v-red-pale` | `#ff5a52` 6.6 / 6.3:1, `#ffc9c4` | errors; removed lines in a diff (12:1 on their wash) |

- **The glow is the signature, and it is rationed.** The send key (a lit top edge, the halo and
  the aura), the focused composer, the status dots' breath, the activity shimmer's core and the
  energy slash that sweeps the composer's top edge while a turn started here runs. No glow on
  icons, text or surfaces; your bubble is a filled surface with no edge.
- **Surfaces in two steps.** The canvas is nearly pixels-off; what floats on it sits one step up
  in olive grey with a lime hairline, so cards and menus read as objects without grey slabs.
- **States by lime intensity and white**, as in BP Night: model pill in its family's hue with the effort green to red, mode pill lime,
  plan usage a ring of the used share with the percent inside (no capsule), deepening every 5% from white through lime to red; running dots breathe lime, background work breathes white.
- **Diffs** are pale lime on a lime wash with a lime `+`, pale red on a red wash with a red `-`.
- **Looping motion is compositor-only**: the slash and the dots move by transform and opacity,
  the shimmer's colours change but its motion stays the shared transform sweep. Under reduced
  motion the slash is hidden and the dots rest lit.
- The activity tab's elapsed time and token count are solid `--n-text-3` (6.0:1) in both members (a family rule);
  the stock `text-muted-foreground/60` they carry is 3.9:1 on Volt's surface and 4.0:1 on BP Night's black.

## Selector cost

Blink files every rule under the key of its last compound (an id, a class, an attribute name or a tag) and tests it
only on elements with that key; a rule whose last compound is only `:is()`, `:has()`, `*` or a pseudo-element is tested
on every element at every style recalc, and so is a rule ending in an attribute selector on `class` (every element has
one). Ancestors are then checked right to left: classes in an ancestor compound let the browser's ancestor filter
reject most elements at once, a class substring has to be compared on every ancestor. Opening a long session restyles
a few thousand elements, and a write to `<html>` (the keyboard offset on each viewport resize) restyles all of them.
So, in a theme stylesheet:

- End every selector on a compound with its own class, attribute or tag: `B .a, B .b`, not `B :is(.a, .b)`. Expand
  an `:is()` only where its arguments weigh the same, or where the computed styles prove the weight does not matter;
  `:is()` takes its heaviest argument's weight, and an expansion can let a later, lighter rule win (it did once:
  the sidebar's h3 rule keeps its `:is()`).
- No `:has()` where a hook can say it: put a `data-slot`, or a `data-state` on the element that changes.
- No `[class*=…]`: key on a hook, or, in "Colour by role" only, on the exact classes (every class is written out in
  `src`, so `grep -o` lists them).
- Prove a selector rewrite: the old and new builds' computed styles, element by element, on the same screens.

What is left, with its share of the selector-matching time on a BP Night page (Chrome's selector stats over four
session opens and switches, 466×678):

| rule | share | why it stays |
|---|---|---|
| `B ::selection`, `B ::-webkit-scrollbar` | 7%, 3% | a pseudo-element must be matched on every element; WebKit does not inherit `::selection` from the root |
| `B *` (tap highlight, thin scrollbar) | 3% | `scrollbar-width` is not inherited, and there is no hook for "every scroll container" |
| OTSR's and Aztecan's rules (inactive) | 12% | standalone themes, see [Stylesheets](#stylesheets) |

Before and after the night family and these rewrites (same instance, synthetic sessions, headless Chrome, 466×678,
touch emulation; three interleaved runs for BP Night, two for Volt):

| | before | after |
|---|---|---|
| style recalc, four session opens and switches, BP Night | 1,003 ms (985–1,022) | 632 ms (610–646) |
| the same, Volt | 1,029 ms | 625 ms |
| the same, stock stylesheet | 327 ms | 327 ms |
| main-thread task time for the four, BP Night | 1,912 ms | 1,599 ms |
| selector-matching time (traced, with stats overhead), BP Night page | 1,705 ms, theme rules 1,235 ms | 741 ms, theme rules 384 ms |
| CSS bundle | 371 KB (58.7 KB gzip) | 320 KB (51.6 KB gzip) |

The theme's own share of an open fell from about 170 ms to about 75 ms.

The Claude tile's `:has()` (about 9% of the selector-matching time) and the sidebar rows' class substrings (about 5%)
then became hooks ([Hooks, theme data and tokens](#hooks-theme-data-and-tokens)), and reduced motion stopped
starting transitions. The same four switches through the drawer (466×678, touch emulation, headless Chrome, synthetic
sessions, the two builds interleaved run by run, median of five; the absolute numbers are not comparable with the
table above, which was a different machine load and data set):

| style recalc, four session switches | before | after |
|---|---|---|
| BP Night, reduced motion | 324 ms, 35 recalcs | 249 ms, 30 recalcs |
| Volt, reduced motion | 343 ms, 35 | 259 ms, 31 |
| stock stylesheet, reduced motion | 489 ms, 36 | 256 ms, 30 |
| BP Night, motion on | 442 ms | 376 ms |
| Volt, motion on | 453 ms | 364 ms |
| stock stylesheet, motion on | 396 ms | 388 ms |

## Looping animations

An animation that runs for as long as a turn does animates only `transform` and `opacity`. The compositor
runs those without the main thread. Any other property (`box-shadow`, `background-position`, colours, sizes) is a
style recalc and a repaint on every frame for the whole turn. Two did that, and on the phone they cost more than
everything else on the screen combined:

| | Before | Now |
|---|---|---|
| Status dot breath (BP Night) | `box-shadow` keyframes on the dot | the dot fades; its glow is two static layers: `::before` (the resting 4px halo) fades out, `::after` (the full two-ring halo) grows from scale 0.55 to 1 |
| Shimmer label (shared, every theme) | `background-position` sweep on `background-clip: text` | the label breathes: one opacity keyframe, dim to lit and back (`index.css`, "Shimmer"). A first compositor version slid a bright copy of the text over it; on some labels the copy drifted out of line and the text looked doubled, so it was replaced (2026-12-01). |

Measured with a running turn on the activity indicator (466×678, touch emulation, headless Chrome, 3 interleaved
runs): main thread 180–250 ms/s became 31–50 ms/s, style recalcs about 59/s became 7–10/s, paints 120–180/s became
2/s. The rest is the off-screen sidebar's SVG spinner (SVG transforms are not composited) and the 1 s
elapsed-time render.

**Keeping the look.** A box-shadow breath cannot be reproduced exactly
by opacity and scale, so the dot's two layers were fitted: a harness rendered the box-shadow keyframes paused at
each point of the cycle next to candidate layer settings and scored them by pixel RMS. Two-keyframe linear settings
were chosen. They differ from the box-shadow by an RMS of 0.48 grey levels averaged over the cycle (the
straight crossfade of the two halos scored 0.78 and looked softer at mid-breath). Per-frame curves would reach
0.44: not worth extra keyframes.

**Reduced motion.** The shimmer rests fully lit. The night family's dot rests lit with its resting glow: its
animations, like every animation of the family's own (the composer sweep, the send key's arm, the activity tab's
entrance, the menus' pop, the session list's fade), are declared only under `prefers-reduced-motion: no-preference`
(see [Motion tokens](#motion-tokens)). At rest Volt hides the sweep and BP Night leaves its light at the left end of
the top edge's straight run.

**Behind the closed drawer.** `index.css` pauses every animation inside the closed mobile drawer, and the status
dots by their hook as well: a theme's `animation` shorthand resets the play state, and its `::before`/`::after`
layers are not matched by `*`. Before, each recently active session's dot kept its three animations running behind
the closed drawer: 60 style recalcs a second and 100–160 ms of main thread per second whenever anything else
was drawing frames (466×678, headless Chrome); now none. The pause outweighs a theme's `html.dark …` selectors by
its `:root` prefix; a theme's `!important` animation shorthand would still escape it, so a theme should not use one.

## The theme library

The design a theme implements lives in [`themes/`](../../themes/README.md) (at the repository root, not `src/themes/`)
as a **theme package**: the values by semantic role (`theme.json`), the aesthetic rules (`README.md`) and a procedure
for applying the design to any UI (`apply.md`), with `examples/cloudcli.md` recording how this app applied it. A
theme module in `src/themes/` is one target of a package; when you change a theme's values, change the package first
and record why.

## Not themeable yet

- Syntax highlighting (Prism styles in chat code blocks) and the CodeMirror editor theme (`@codemirror/theme-one-dark`
  and `src/modules/code-editor/utils/editorStyles.ts`): third-party theme objects.
- The mobile terminal selection handle and menu (`src/modules/shell/utils/mobileTerminalSelection.ts`, inline styles).
- Categorical colours that are data, not theme: git graph lanes (`src/modules/git-panel/utils/commitGraph.ts`),
  provider/brand logos.
- Box shadows and tap-highlight colours (neutral black at low opacity).

## Verifying "no visible change"

Any change to the token layer must keep the stock theme identical. Build before and after, then compare:

```bash
npm run build:client && cp dist/assets/index-*.css /tmp/before.css   # on the base commit
# ... apply the change ...
npm run build:client && node scripts/check-theme-equivalence.mjs /tmp/before.css dist/assets/index-*.css
```

The script substitutes every new `:root` token with its default, normalises colour syntax, and compares the two
stylesheets selector by selector: the declarations of every selector present in both files must match, wherever
the rule sits and however the minifier groups selectors. Rule order therefore does not matter, and selectors that
exist in only one file (utility classes the change added or no longer uses) are listed for information but do not
fail the check. It reports `EQUIVALENT` or lists the differing declarations. The
only tolerated difference is the minifier's 8-bit alpha rounding (`#xxxxxx4d` = 0.302 before, exact 0.3 through a
variable), which is below half a display step.
