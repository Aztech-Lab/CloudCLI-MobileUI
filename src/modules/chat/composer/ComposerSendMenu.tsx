import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { SendHorizonalIcon } from 'lucide-react';

import { useComposerMenuAnchor } from '@/modules/chat/hooks/useComposerMenuAnchor';
import { usePressAndHold } from '@/modules/chat/hooks/usePressAndHold';
import { Button } from '@/shared/ui/Button';
import {
  ComposerMenuItem,
  ComposerMenuSeparator,
  ComposerMenuSurface,
} from '@/modules/chat/composer/ComposerMenuPrimitives';

const isApplePlatform = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

// Same symbol the OS shows on its own menus; no textual word to translate, so
// this stays out of i18n (unlike the row's label and description).
const SIDE_QUESTION_SHORTCUT = isApplePlatform ? '⌥↵' : 'Alt+↵';

export type ComposerSendMenuState = 'responding' | 'background';
// [local] `sendNow`: steer, read at once rather than at the next tool call.
export type ComposerSendMenuChoice = 'queue' | 'steer' | 'sendNow' | 'sideQuestion' | 'stop' | 'send';

type ComposerSendMenuProps = {
  /** Whether a turn is still being written, or only background work runs. */
  state: ComposerSendMenuState;
  /** Queue and Send anyway need text or an attachment; Stop never does. */
  hasInput: boolean;
  /** Side question cannot carry attachments, so it needs non-whitespace text on its own; defaults to `hasInput` so existing callers and tests, which never had attachment-only input, keep working. */
  hasText?: boolean;
  /** Whether the viewed session can currently be interrupted. Only gates the Stop row (`state === 'responding'`); "Send anyway" over background work does not stop anything, so it keeps the existing background-state rule regardless. Defaults to true so existing callers and tests, which never had a non-interruptible turn, keep working. */
  canAbortSession?: boolean;
  /** False until the capability matrix has loaded, or for a provider it does not list; the side-question row is left out rather than offered and then refused. */
  supportsSideQuestions?: boolean;
  /** Same gate for the Steer row: whether the provider can take a message into the turn being written. Only `responding` has a turn to steer, so the row never shows for background work. [local] With it, Send (steer) and Send now come first and Queue follows. */
  supportsSteering?: boolean;
  /** [local] "Send now" stops the current step and starts a new turn with the message (Codex) rather than being read inside the turn (Claude). Only changes the row's description. */
  sendNowInterruptsTurn?: boolean;
  /**
   * [local] Whether a send over background work joins the session's running
   * process rather than stopping the work. Only changes the `background`
   * state's last row: a plain Send, not destructive, that Enter also does.
   * Defaults to false, so the row stays "Send anyway" for every provider and
   * every message (an edit, a slash command) that still stops the work.
   */
  adoptsBackground?: boolean;
  /** Mirrors the composer's "send with Ctrl+Enter" setting, so Queue's hint names the key that actually sends; defaults to false, Enter-to-send, like the composer's own default. */
  sendByCtrlEnter?: boolean;
  /** [local] Drawn in place of the arrow while a send waits on its uploads. */
  busyGlyph?: ReactNode;
  onSelect: (choice: ComposerSendMenuChoice) => void;
};

/**
 * One `<kbd>` styling, shared by every row's hint instead of repeated three
 * times: hidden unless the pointer is fine and can hover, same as the
 * side-question hint had before the other rows got one.
 */
function ShortcutHint({ children }: { children: string }) {
  return (
    <kbd className="hidden rounded border border-border/60 px-1 text-[10px] text-muted-foreground/70 [@media(hover:hover)_and_(pointer:fine)]:inline-block">
      {children}
    </kbd>
  );
}

/**
 * Rendered by chat's ChatComposer in place of the send button while a turn is
 * written or only background work runs. The destructive choice (Stop, or
 * Send anyway over background work) is last and red, as in the
 * background-send dialog, so a tap on the first row can never stop or
 * override anything.
 *
 * [local] The trigger is the send key: a tap sends exactly as Enter does (it
 * submits the composer's form, so steering, joining background work or asking
 * first all follow the same rules), and a long-press or right-click opens the
 * menu for the other choices.
 */
export default function ComposerSendMenu({ state, hasInput, hasText = hasInput, supportsSideQuestions = false, supportsSteering = false, sendNowInterruptsTurn = false, adoptsBackground = false, canAbortSession = true, sendByCtrlEnter = false, busyGlyph, onSelect }: ComposerSendMenuProps) {
  const { t } = useTranslation('chat');
  const [isOpen, setIsOpen] = useState(false);
  const close = useCallback(() => setIsOpen(false), []);
  const { triggerRef, menuRef, anchor, updateAnchor } = useComposerMenuAnchor(isOpen, close);

  const triggerLabel = t('sendMenu.trigger', { defaultValue: 'Send options' });
  const select = (choice: ComposerSendMenuChoice) => {
    setIsOpen(false);
    onSelect(choice);
  };
  const openMenu = () => {
    updateAnchor();
    setIsOpen(true);
  };

  // [local] Over background work, a send that joins the running process stops
  // nothing: it is the plain Send, not the destructive "Send anyway".
  const sendKeepsBackgroundWork = state === 'background' && adoptsBackground;
  const enterShortcut = sendByCtrlEnter ? (isApplePlatform ? '⌘↵' : 'Ctrl+↵') : '↵';
  const lastLabel = state === 'responding'
    ? t('sendMenu.stop.label', { defaultValue: 'Stop' })
    : sendKeepsBackgroundWork
      ? t('sendMenu.sendKeepsWork.label', { defaultValue: 'Send' })
      : t('sendMenu.sendAnyway.label', { defaultValue: 'Send anyway' });
  const lastDescription = state === 'responding'
    ? t('sendMenu.stop.description', { defaultValue: 'End the response being written' })
    : sendKeepsBackgroundWork
      ? t('sendMenu.sendKeepsWork.description', { defaultValue: 'Send now; the background work keeps running' })
      : t('sendMenu.sendAnyway.description', { defaultValue: 'Send now; this stops the background work' });
  const lastChoice: ComposerSendMenuChoice = state === 'responding' ? 'stop' : 'send';
  const queueDescription = state === 'responding'
    ? t('sendMenu.queue.descriptionResponding', { defaultValue: 'Send when this turn ends' })
    : sendKeepsBackgroundWork
      // [local] Stage 4: a queued message joins the running process too.
      ? t('sendMenu.queue.descriptionBackgroundKeepsWork', { defaultValue: 'Send when no reply is being written; the work keeps running' })
      : t('sendMenu.queue.descriptionBackground', { defaultValue: 'Send when the background work ends' });
  // Enter only queues while a turn is written; during background work it
  // opens the "send anyway?" confirm dialog instead, so Queue gets no hint
  // there, matching that row's own description above.
  // [local] While a turn is written, a plain send steers when the provider can
  // (as Enter does in the official client), so the hint moves to that row.
  const steersByDefault = state === 'responding' && supportsSteering;
  const queueShortcut = state === 'responding' && !steersByDefault ? enterShortcut : null;
  // Esc stops a running turn; background work has no key for Send anyway,
  // so the last row's hint follows the same gate as Queue's.
  // [local] A send that keeps the work running is what Enter does there.
  const lastShortcut = state === 'responding' ? 'esc' : sendKeepsBackgroundWork ? enterShortcut : null;
  // [local] A tap is the plain send, the composer's own submit (what Enter does);
  // the menu is a long-press or a right-click away.
  const press = usePressAndHold({
    onTap: () => triggerRef.current!.form!.requestSubmit(),
    onHold: openMenu,
  });

  return (
    <>
      <Button
        ref={triggerRef}
        type="button"
        variant="default"
        size="icon"
        {...press}
        // Keeps the focus (and the keyboard) in the composer: a blur here would
        // drop the lifted composer under the finger before the click lands.
        onMouseDown={(event) => event.preventDefault()}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-busy={Boolean(busyGlyph)}
        aria-label={triggerLabel}
        data-slot="composer-send"
        data-state="options"
        title={t('sendMenu.triggerSteers', { defaultValue: 'Send · hold or right-click for more' })}
        className="h-10 w-10 shrink-0 select-none rounded-lg [-webkit-touch-callout:none]"
      >
        {busyGlyph ?? <SendHorizonalIcon className="h-4 w-4" />}
      </Button>

      {isOpen && anchor && createPortal(
        <ComposerMenuSurface anchor={anchor} menuRef={menuRef} ariaLabel={triggerLabel}>
          {steersByDefault && (
            // [local] First: what a plain send does during a turn. Neither of
            // the two steer rows stops anything, so a tap that lands early
            // still does no harm.
            <>
              <ComposerMenuItem
                disabled={!hasInput}
                isSelected={false}
                role="menuitem"
                label={t('sendMenu.steer.label', { defaultValue: 'Send' })}
                description={t('sendMenu.steer.description', { defaultValue: 'Read at the next tool call; the reply keeps going' })}
                trailing={<ShortcutHint>{enterShortcut}</ShortcutHint>}
                onSelect={() => select('steer')}
              />
              <ComposerMenuItem
                disabled={!hasInput}
                isSelected={false}
                role="menuitem"
                label={t('sendMenu.sendNow.label', { defaultValue: 'Send now' })}
                description={sendNowInterruptsTurn
                  ? t('sendMenu.sendNow.descriptionInterrupts', { defaultValue: 'Stop the current step and send it right away' })
                  : t('sendMenu.sendNow.description', { defaultValue: 'Read right away; a running command or agent moves to the background' })}
                onSelect={() => select('sendNow')}
              />
            </>
          )}
          <ComposerMenuItem
            disabled={!hasInput}
            isSelected={false}
            role="menuitem"
            label={t('sendMenu.queue.label', { defaultValue: 'Queue' })}
            description={queueDescription}
            trailing={queueShortcut ? <ShortcutHint>{queueShortcut}</ShortcutHint> : undefined}
            onSelect={() => select('queue')}
          />
          {supportsSideQuestions && (
            <ComposerMenuItem
              disabled={!hasText}
              isSelected={false}
              role="menuitem"
              label={t('sendMenu.sideQuestion.label', { defaultValue: 'Side question' })}
              description={t('sendMenu.sideQuestion.description', { defaultValue: 'Ask on the side now; the session never sees it' })}
              trailing={<ShortcutHint>{SIDE_QUESTION_SHORTCUT}</ShortcutHint>}
              onSelect={() => select('sideQuestion')}
            />
          )}
          <ComposerMenuSeparator />
          <ComposerMenuItem
            // Background state keeps its own input-only rule: "Send anyway"
            // does not stop anything. Only Stop (`responding`) depends on
            // whether the session can actually be interrupted — matching the
            // activity indicator's own Stop button, which hides for the same
            // `canInterrupt: false` case.
            disabled={state === 'background' ? !hasInput : !canAbortSession}
            isSelected={false}
            role="menuitem"
            label={lastLabel}
            description={lastDescription}
            trailing={lastShortcut ? <ShortcutHint>{lastShortcut}</ShortcutHint> : undefined}
            onSelect={() => select(lastChoice)}
            destructive={!sendKeepsBackgroundWork}
          />
        </ComposerMenuSurface>,
        document.body,
      )}
    </>
  );
}
