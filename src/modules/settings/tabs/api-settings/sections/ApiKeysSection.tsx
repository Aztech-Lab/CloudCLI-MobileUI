import { ExternalLink, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsSection from '@/modules/settings/SettingsSection';
import { Button, Input } from '@/shared/ui';
import type { ApiKeyItem } from '@/shared/types';

type ApiKeysSectionProps = {
  apiKeys: ApiKeyItem[];
  showNewKeyForm: boolean;
  newKeyName: string;
  onShowNewKeyFormChange: (value: boolean) => void;
  onNewKeyNameChange: (value: string) => void;
  onCreateApiKey: () => void;
  onCancelCreateApiKey: () => void;
  onToggleApiKey: (keyId: string, isActive: boolean) => void;
  onDeleteApiKey: (keyId: string) => void;
};

/** Rendered by CredentialsSettingsTab to list, create and revoke CloudCLI API keys. */
export default function ApiKeysSection({
  apiKeys,
  showNewKeyForm,
  newKeyName,
  onShowNewKeyFormChange,
  onNewKeyNameChange,
  onCreateApiKey,
  onCancelCreateApiKey,
  onToggleApiKey,
  onDeleteApiKey,
}: ApiKeysSectionProps) {
  const { t } = useTranslation('settings');

  return (
    <SettingsSection
      title={t('apiKeys.title')}
      description={t('apiKeys.description')}
      action={
        <Button size="sm" onClick={() => onShowNewKeyFormChange(!showNewKeyForm)}>
          <Plus />
          {t('apiKeys.newButton')}
        </Button>
      }
    >
      <a
        href="/api-docs.html"
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
      >
        {t('apiKeys.apiDocsLink')}
        <ExternalLink className="h-3 w-3" />
      </a>

      {showNewKeyForm && (
        <SettingsCard className="p-4">
          <Input
            placeholder={t('apiKeys.form.placeholder')}
            value={newKeyName}
            onChange={(event) => onNewKeyNameChange(event.target.value)}
            className="mb-2"
          />
          <div className="flex gap-2">
            <Button onClick={onCreateApiKey}>{t('apiKeys.form.createButton')}</Button>
            <Button variant="outline" onClick={onCancelCreateApiKey}>
              {t('apiKeys.form.cancelButton')}
            </Button>
          </div>
        </SettingsCard>
      )}

      <SettingsCard divided>
        {apiKeys.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">{t('apiKeys.empty')}</p>
        ) : (
          apiKeys.map((key) => (
            <div key={key.id} className="flex items-center justify-between gap-3 p-4">
              <div className="min-w-0 flex-1">
                <div className="font-medium">{key.key_name}</div>
                <code className="text-xs text-muted-foreground">{key.api_key}</code>
                <div className="mt-1 text-xs text-muted-foreground">
                  {t('apiKeys.list.created')} {new Date(key.created_at).toLocaleDateString()}
                  {key.last_used
                    ? ` - ${t('apiKeys.list.lastUsed')} ${new Date(key.last_used).toLocaleDateString()}`
                    : ''}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant={key.is_active ? 'outline' : 'secondary'}
                  onClick={() => onToggleApiKey(key.id, key.is_active)}
                >
                  {key.is_active ? t('apiKeys.status.active') : t('apiKeys.status.inactive')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => onDeleteApiKey(key.id)}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </div>
          ))
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
