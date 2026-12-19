import type { TFunction } from 'i18next';
import { Download, Loader2, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useProviderCliVersion } from '@/modules/settings/hooks/useProviderCliVersion';
import { Badge, Button } from '@/shared/ui';
import type { AgentProvider, ProviderCliUpdateResult } from '@/shared/types';

type ProviderCliVersionProps = {
  agent: AgentProvider;
  /** From the auth status, shown until the CLI status request answers. */
  installedVersion: string | null;
  textClass: string;
  subtextClass: string;
};

type UpdateResultProps = {
  result: ProviderCliUpdateResult;
  /** The newest npm release, when known; an unchanged version equal to it means there was nothing to update. */
  latestVersion: string | null;
};

type CliFailure = NonNullable<ProviderCliUpdateResult['failure']>;

/** What a failed update run says, by how it failed. */
const FAILURE_MESSAGE: Record<CliFailure, (result: ProviderCliUpdateResult, t: TFunction) => string> = {
  permission_denied: ({ command }, t) => t('agents.cli.result.permissionDenied', { command }),
  timed_out: ({ command }, t) => t('agents.cli.result.timedOut', { command }),
  // OpenCode's updater reports a failed upgrade and still exits 0.
  failed: ({ exitCode }, t) => {
    if (exitCode === null) return t('agents.cli.result.notStarted');
    return exitCode === 0 ? t('agents.cli.result.failedQuietly') : t('agents.cli.result.failed', { exitCode });
  },
};

/** What a run that did not fail says: the new version, that there was nothing to update, or the version it left. */
function outcomeMessage({ installedVersion }: ProviderCliUpdateResult, changed: boolean, latestVersion: string | null, t: TFunction): string {
  if (changed) return t('agents.cli.result.updated', { version: installedVersion });
  if (installedVersion && installedVersion === latestVersion) return t('agents.cli.result.alreadyUpToDate', { version: installedVersion });
  return installedVersion ? t('agents.cli.result.unchanged', { version: installedVersion }) : t('agents.cli.result.unchangedUnknown');
}

function UpdateResult({ result, latestVersion }: UpdateResultProps) {
  const { t } = useTranslation('settings');
  const changed = result.installedVersion !== null && result.installedVersion !== result.previousVersion;
  const message = result.failure
    ? FAILURE_MESSAGE[result.failure](result, t)
    : outcomeMessage(result, changed, latestVersion, t);

  const tone = result.failure
    ? 'text-red-600 dark:text-red-400'
    : changed
      ? 'text-green-700 dark:text-green-400'
      : 'text-foreground';

  return (
    <div className="mt-3 space-y-2" data-testid="provider-cli-update-result">
      <p role="status" className={`break-words text-sm ${tone}`}>{message}</p>
      {result.output && (
        <details className="rounded-md border border-border/60 bg-background/60">
          <summary className="cursor-pointer select-none px-3 py-1.5 text-xs text-muted-foreground">
            {t('agents.cli.output', { command: result.command })}
          </summary>
          <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words border-t border-border/60 px-3 py-2 font-mono text-xs text-foreground">
            {result.output}
          </pre>
        </details>
      )}
    </div>
  );
}

type CliVersionState = ReturnType<typeof useProviderCliVersion>;

/** The installed version, or what is known while there is none to show. */
function versionLabel(
  version: string | null,
  { status, statusFailed }: Pick<CliVersionState, 'status' | 'statusFailed'>,
  missing: boolean,
  t: TFunction,
): string {
  if (version) return t('agents.cli.installed', { version });
  if (status && !missing) return t('agents.cli.installedUnknown');
  return status || statusFailed ? t('agents.cli.versionUnavailable') : t('agents.cli.checking');
}

/** Why there is no updater, that npm has a newer release, or that the CLI is current; null when unknown. */
function updateDetail(status: CliVersionState['status'], version: string | null, t: TFunction): string | null {
  if (status?.updateUnavailableReason) return t(`agents.cli.${status.updateUnavailableReason}`);
  if (status?.updateAvailable && status.latestVersion) return t('agents.cli.updateAvailable', { version: status.latestVersion });
  return status?.latestVersion && version ? t('agents.cli.upToDate') : null;
}

function updateErrorText(updateError: CliVersionState['updateError'], t: TFunction): string | null {
  if (!updateError) return null;
  // The answer was lost, not refused: the update may have run all the same.
  if (updateError.kind === 'unconfirmed') return t('agents.cli.result.unconfirmed', { error: updateError.message });
  return updateError.code === 'PROVIDER_CLI_BUSY'
    ? t('agents.cli.result.busy')
    : t('agents.cli.result.requestFailed', { error: updateError.message });
}

/** The detail beside the version: a badge when an update is available, plain text otherwise. */
function UpdateDetail({ detail, updateAvailable }: { detail: string | null; updateAvailable: boolean }) {
  if (!detail) return null;
  if (updateAvailable) {
    return (
      <Badge
        variant="secondary"
        className="bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300"
      >
        {detail}
      </Badge>
    );
  }
  return <span className="text-muted-foreground">{detail}</span>;
}

/** The update button's icon and label: a spinner while it runs, else the version it updates to. */
function UpdateButtonContent({ updating, status }: Pick<CliVersionState, 'updating' | 'status'>) {
  const { t } = useTranslation('settings');
  if (updating) {
    return (
      <>
        <Loader2 className="animate-spin" />
        {t('agents.cli.updating')}
      </>
    );
  }
  const Icon = status?.updateAvailable ? Download : RefreshCw;
  return (
    <>
      <Icon />
      {status?.updateAvailable && status.latestVersion
        ? t('agents.cli.updateTo', { version: status.latestVersion })
        : t('agents.cli.runUpdater')}
    </>
  );
}

/**
 * Rendered by AccountContent under the connection status: the provider CLI's
 * installed version, whether npm has a newer release, and a button that runs
 * the CLI's own updater on the server. Keyed by agent there, so each agent's
 * row has its own request state.
 */
export default function ProviderCliVersion({ agent, installedVersion, textClass, subtextClass }: ProviderCliVersionProps) {
  const { t } = useTranslation('settings');
  const { status, statusFailed, updating, updateResult, updateError, runUpdate } = useProviderCliVersion(agent);

  // Nothing to say about a CLI that is not there; the status line above
  // already reports it. Unless an update this row showed left the CLI unable
  // to start: then the run's result and output say what happened.
  const missing = status !== null && !status.installed;
  if (missing && !updateResult && !updateError) {
    return null;
  }

  const version = status ? status.installedVersion : installedVersion;
  const versionText = versionLabel(version, { status, statusFailed }, missing, t);
  const detail = updateDetail(status, version, t);
  const updateCommand = status?.updateCommand ?? null;
  const updateErrorMessage = updateErrorText(updateError, t);

  return (
    <div className="border-t border-border/50 pt-4" data-testid="provider-cli-version">
      {/* The minimum width wraps the button under the version on phones instead of squeezing it. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-48 flex-1">
          <div data-slot="account-row-title" className={`font-medium ${textClass}`}>{t('agents.cli.title')}</div>
          <div data-slot="account-row-detail" className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-sm ${subtextClass}`}>
            <span className="break-all">{versionText}</span>
            <UpdateDetail detail={detail} updateAvailable={Boolean(status?.updateAvailable)} />
          </div>
        </div>
        {/* The server refuses to update a CLI it cannot start. */}
        {updateCommand && !missing && (
          <Button
            type="button"
            size="sm"
            variant={status?.updateAvailable ? 'default' : 'outline'}
            onClick={() => {
              void runUpdate();
            }}
            disabled={updating}
            title={t('agents.cli.runsCommand', { command: updateCommand })}
          >
            <UpdateButtonContent updating={updating} status={status} />
          </Button>
        )}
      </div>

      {updating && (
        <p role="status" className="mt-3 break-words text-sm text-muted-foreground">
          {t('agents.cli.updatingHint', { command: updateCommand })}
        </p>
      )}
      {!updating && updateResult && <UpdateResult result={updateResult} latestVersion={status?.latestVersion ?? null} />}
      {!updating && updateErrorMessage && (
        <p role="alert" className="mt-3 break-words text-sm text-red-600 dark:text-red-400">
          {updateErrorMessage}
        </p>
      )}
    </div>
  );
}
