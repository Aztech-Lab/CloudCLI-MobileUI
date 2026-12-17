# Composer layout

A theme says where the composer's controls go, as data in its definition. The composer renders each
control from one table, in that order, so a theme's stylesheet only styles the controls. It never
reorders or hides them.

## Why

The night family (BP Night, Volt) used to reshape the stock toolbar in CSS alone:

- `display: contents` on the two clusters, to flatten them into one row;
- `order` on every control;
- `display: none` on Schedule, Clear context and the send hint;
- selectors on markup it does not own: `svg.lucide-message-square` (the commands button),
  `.relative.inline-block > button` (the tooltip wrapper around every icon button),
  `:has(> [data-slot="composer-attach"])`.

Any markup change upstream could silently break the row. Worse, the hidden controls became
unreachable: in BP Night and Volt, nothing in the composer could schedule a message, and Clear
context was only reachable by typing `/clear`, which skips the confirmation the button asks for.

## The model

`src/themes/composerLayout.ts`:

```ts
COMPOSER_ACTIONS = ['attach', 'voice', 'clearContext', 'commands', 'clearInput',
                    'schedule', 'model', 'mode', 'planUsage'];
SEND_MENU_ACTIONS = ['schedule', 'clearContext'];   // actions that also have a menu-row form

type ComposerLayout = {
  start: readonly ComposerAction[];      // the cluster at the start of the row, in order
  end: readonly ComposerAction[];        // the cluster at the end, in order, before the send key
  sendMenu: readonly SendMenuAction[];   // rows of the send key's hold menu
  submitHint: boolean;                   // the "Enter to send" caption on large screens
};
```

Every `ThemeDefinition` has a `composer: ComposerLayout`.

- **Stock, OTSR and Aztecan** use `STOCK_COMPOSER_LAYOUT` (`src/themes/default/index.ts`), which is
  exactly the stock markup:
  - `start`: attach, voice, clear context, commands, clear input;
  - `end`: schedule, model, mode, plan usage;
  - no hold menu; the hint shows.
- **BP Night and Volt** use `NIGHT_COMPOSER_LAYOUT` (`src/themes/families/night/index.ts`):
  - `start`: attach, commands, voice, clear input;
  - `end`: model, mode, plan usage;
  - `sendMenu`: schedule, clear context;
  - no hint.

The send key is not an action. It always ends the row, because it hosts the hold menu.

`registry.test.ts` checks that every theme places every action exactly once, across `start`, `end`
and `sendMenu`. If an action is left out, it can't be reached; if it is placed twice, it is drawn
twice. Adding an action to `COMPOSER_ACTIONS` therefore fails that test until every theme places it.

### No per-width placement

An earlier sketch had a placement per width (`{ phone, wide }`). Only one control depends on the
width today: the stock component hides clear input below 640px (`hidden sm:flex`), in every theme.
That is the control's own behaviour, so it stays on the control, and one placement per theme is
enough. If a theme ever needs a different row on the phone, the layout can grow a `phone`
override then.

### Two densities, chosen by room

The controls' labels have two densities (`composer/composerFit.ts`):

| | Full | Compact |
|---|---|---|
| Model | `Opus 5.5 · High` | `Opus 5.5` |
| Mode | `Auto Mode` | `Auto` (`codex.modesShort`, never another language's) |
| Plan usage | `37% · 4h04m` | `37%` (the ring alone in the night family) |

`useComposerFit` measures the footer, not the viewport. A Duo spanned across both screens is
890px wide with a 594px composer, and a laptop with the editor docked leaves less than a phone.
The toolbar is compact when the tools and actions as rendered, plus any text cut off with an
ellipsis, are wider than the footer's content box. It returns to full only when the full
toolbar fits with 36px to spare, the width the clear button adds on the first keystroke, so
typing never flips it. The compact toolbar can't measure the full labels, so the hook keeps the
difference it saw when it went compact. That difference is keyed by model, effort and mode: a
change to any of them while compact discards it, and full is tried again. Every decision is
made in a layout effect or a ResizeObserver callback, before paint, so a wrong guess is never
seen.

`ChatComposer` provides the result through `ComposerCompactContext`; the three pills read it
with `useComposerCompact()`. The mode is always named. An earlier upstream rule hid the name
behind the icon when it did not fit, but the night family hides that icon, which left an empty
chevron. Now the model name takes the ellipsis instead.

## Rendering

`ChatComposer` builds a dispatch table, `controls: Record<ComposerAction, ReactNode>`. Each entry is
the control's JSX, or null while the action is unavailable (no voice service, no clearable session,
no plan usage). Because the table is typed by the union, TypeScript rejects a missing action.

The footer is then:

```tsx
<PromptInputTools>{placeControls(layout.start)}</PromptInputTools>
<div data-slot="prompt-input-actions">{placeControls(layout.end)}{sendKey}</div>
{layout.submitHint && <hint />}
```

With the stock layout this is the stock markup, element for element.

`sendMenuEntries: Record<SendMenuAction, SendKeyMenuEntry | null>` holds each menu-able action's row
in the hold menu:

- **Schedule** is a page: "Send later…" replaces the menu's rows with the quick times and the
  picker (`ScheduleTimes`, the same component the Schedule popover shows).
- **Clear context** is an action. It calls the same handler as the button, so it asks for
  confirmation first, and it is disabled while a turn writes to the context.

The ChatInterface passes the active theme's `composer` to the composer, from `useActiveTheme()`.

## Why the send key's hold menu

The brief offered two places for Schedule and Clear context in the night themes: the send key's hold
menu, or a minimal overflow button. An overflow button would add a control to a row the user wants
unchanged. The hold menu adds none, and long-pressing the send key to send later is the platform's
own gesture (iMessage's Send Later, Telegram's Schedule Message).

The hold menu now exists in two places:

- **While a turn runs or background work runs**, and the composer has text, the send key is
  `ComposerSendMenu` as before. The theme's rows sit above the destructive last row (Stop or Send
  anyway), between separators.
- **While idle**, with something to send, the plain send key becomes hold-able (`SendKeyWithMenu`)
  only when the theme has `sendMenu` rows. It keeps the same look, slot and `data-state="send"`, so
  its arm animation still plays. A tap submits the form, exactly as before (`requestSubmit`, as
  `ComposerSendMenu` already did). With the stock layout, `sendMenu` is empty and the key is the
  plain `PromptInputSubmit`.

One limit: an empty composer's send key is disabled, so it has no hold menu. In the night themes,
Clear context is then reachable through the commands menu (`/clear`). Schedule needs text anyway.
The one-tap Stop (a running turn, empty composer) is left without a hold, so Stop stays one safe tap.

`useSendKeyMenu` (`src/modules/chat/hooks`) owns the menu's open state, its anchor, its page and the
press-and-hold handlers. `SendKeyMenu.tsx` has the surface, the entry rows and the hold-able key.
`ComposerSendMenu` uses the same pieces, so both keys share one tap/hold behaviour.

## What the night CSS keeps

Only styling, keyed on hooks:

| hook | what |
|---|---|
| `[data-slot="prompt-input-footer"]`, `[data-slot="prompt-input-tools"]`, `[data-slot="prompt-input-actions"]` | the row, its two clusters (gap 6px; the end cluster gives way first) |
| `.prompt-input-button` | the composer's icon buttons (round, quiet, 32px) |
| `composer-model-pill`, `composer-mode-pill`, `composer-plan-usage-pill`, `composer-send` | pills and the send key |
| `composer-commands-count` | the commands count badge (not drawn in the night family) |

Gone:

- `display: contents`, every `order`;
- the `display: none` on Schedule, Clear context and the hint;
- the class-chain and `svg.lucide-*` selectors;
- every `:has()` in the composer, the frame's included (see THEMING.md, "The composer frame").
