import type { ReactNode } from 'react';

import { cn } from '@/shared/utils';

type SettingsSectionProps = {
  title: string;
  description?: string;
  /** A control that acts on the whole section, such as "New key", set at the title's right. */
  action?: ReactNode;
  children: ReactNode;
  className?: string;
};

/** Used by every settings tab to title a block of settings, with an optional section-wide action. */
export default function SettingsSection({ title, description, action, children, className }: SettingsSectionProps) {
  return (
    <div className={cn('space-y-3', className)}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
            {title}
          </h3>
          {description && (
            <p className="mt-1 text-sm text-muted-foreground">{description}</p>
          )}
        </div>
        {action && <div className="flex-shrink-0">{action}</div>}
      </div>
      {children}
    </div>
  );
}
