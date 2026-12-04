import type { LLMProvider } from '@/shared/types';
import { LLMProviderLogo } from '@/shared/ui/LLMProviderLogo';
import { cn } from '@/shared/utils';

type ProviderTileProps = {
  provider?: LLMProvider | string | null;
  /** The tile belongs to the open session. */
  selected?: boolean;
  /** The tile's size, shape and fill. */
  className: string;
  /** The logo's size. */
  logoClassName: string;
};

/**
 * A session's icon: its agent's logo on a small tile, in the sidebar's session lists, the
 * session sheet and the workspace header. Themes key on `data-slot="provider-tile"`, on
 * `data-provider` (which logo it shows) and on `data-state="selected"`, never on the logo's
 * own markup (docs/fork/THEMING.md, "Hooks").
 */
export function ProviderTile({ provider = 'claude', selected = false, className, logoClassName }: ProviderTileProps) {
  return (
    <span
      data-slot="provider-tile"
      data-provider={provider ?? 'claude'}
      data-state={selected ? 'selected' : undefined}
      className={cn('flex flex-shrink-0 items-center justify-center', className)}
    >
      <LLMProviderLogo provider={provider} className={logoClassName} />
    </span>
  );
}
