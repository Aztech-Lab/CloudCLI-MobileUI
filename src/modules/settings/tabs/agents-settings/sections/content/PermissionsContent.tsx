import { useState } from 'react';
import { AlertTriangle, Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';
import ClaudeSettingsFileRules from '@/modules/settings/tabs/agents-settings/sections/content/ClaudeSettingsFileRules';
import { Button, Input } from '@/shared/ui';
import type { CodexPermissionMode } from '@/shared/types';

const COMMON_CLAUDE_TOOLS = [
  'Bash(git log:*)',
  'Bash(git diff:*)',
  'Bash(git status:*)',
  'Write',
  'Read',
  'Edit',
  'Glob',
  'Grep',
  'MultiEdit',
  'Task',
  'TodoWrite',
  'TodoRead',
  'WebFetch',
  'WebSearch',
];

const COMMON_CURSOR_COMMANDS = [
  'Shell(ls)',
  'Shell(mkdir)',
  'Shell(cd)',
  'Shell(cat)',
  'Shell(echo)',
  'Shell(git status)',
  'Shell(git diff)',
  'Shell(git log)',
  'Shell(npm install)',
  'Shell(npm run)',
  'Shell(python)',
  'Shell(node)',
];

type PatternExample = { pattern: string; meaning: string };

const CLAUDE_EXAMPLES: PatternExample[] = [
  { pattern: 'Bash(git log:*)', meaning: 'permissions.toolExamples.bashGitLog' },
  { pattern: 'Bash(git diff:*)', meaning: 'permissions.toolExamples.bashGitDiff' },
  { pattern: 'Write', meaning: 'permissions.toolExamples.write' },
  { pattern: 'Bash(rm:*)', meaning: 'permissions.toolExamples.bashRm' },
];

const CURSOR_EXAMPLES: PatternExample[] = [
  { pattern: 'Shell(ls)', meaning: 'permissions.shellExamples.ls' },
  { pattern: 'Shell(git status)', meaning: 'permissions.shellExamples.gitStatus' },
  { pattern: 'Shell(npm install)', meaning: 'permissions.shellExamples.npmInstall' },
  { pattern: 'Shell(rm -rf)', meaning: 'permissions.shellExamples.rmRf' },
];

const CODEX_MODES: { mode: CodexPermissionMode; caution?: boolean }[] = [
  { mode: 'default' },
  { mode: 'acceptEdits' },
  { mode: 'bypassPermissions', caution: true },
];

function SkipPermissionsSection({ checked, onChange, description }: {
  checked: boolean;
  onChange: (value: boolean) => void;
  description: string;
}) {
  const { t } = useTranslation('settings');
  const label = t('permissions.skipPermissions.label');

  return (
    <SettingsSection title={t('permissions.title')}>
      <SettingsCard>
        <SettingsRow label={label} description={description}>
          <SettingsToggle checked={checked} onChange={onChange} ariaLabel={label} />
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}

/** Its strings live under permissions.<copy>: title, description, placeholder, empty, and quickAdd when it offers presets. */
type RuleListCopy = 'allowedTools' | 'blockedTools' | 'allowedCommands' | 'blockedCommands';

function RuleListSection({ copy, rules, onChange, presets }: {
  copy: RuleListCopy;
  rules: string[];
  onChange: (value: string[]) => void;
  presets?: string[];
}) {
  const { t } = useTranslation('settings');
  const [draft, setDraft] = useState('');

  const add = (value: string) => {
    const rule = value.trim();
    if (!rule || rules.includes(rule)) return;
    onChange([...rules, rule]);
    setDraft('');
  };

  return (
    <SettingsSection title={t(`permissions.${copy}.title`)} description={t(`permissions.${copy}.description`)}>
      <div className="flex gap-2">
        <Input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={t(`permissions.${copy}.placeholder`)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              add(draft);
            }
          }}
          className="h-10 min-w-0 flex-1"
        />
        <Button onClick={() => add(draft)} disabled={!draft.trim()} size="sm" className="h-10 px-4">
          <Plus className="mr-1.5 h-4 w-4" />
          {t('permissions.actions.add')}
        </Button>
      </div>

      {presets && (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">{t(`permissions.${copy}.quickAdd`)}</p>
          <div className="flex flex-wrap gap-2">
            {presets.map((preset) => (
              <Button
                key={preset}
                variant="outline"
                size="sm"
                onClick={() => add(preset)}
                disabled={rules.includes(preset)}
                className="h-8 font-mono text-xs"
              >
                {preset}
              </Button>
            ))}
          </div>
        </div>
      )}

      <SettingsCard divided>
        {rules.map((rule) => (
          <div key={rule} className="flex items-center justify-between gap-3 py-1.5 pl-4 pr-1.5">
            <span className="min-w-0 break-all font-mono text-sm text-foreground">{rule}</span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onChange(rules.filter((item) => item !== rule))}
              aria-label={`${t('common:buttons.delete')} ${rule}`}
              className="h-9 w-9 flex-shrink-0 p-0 text-muted-foreground"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        ))}
        {rules.length === 0 && (
          <p className="px-4 py-5 text-center text-sm text-muted-foreground">{t(`permissions.${copy}.empty`)}</p>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

function PatternExamplesSection({ title, examples }: { title: string; examples: PatternExample[] }) {
  const { t } = useTranslation('settings');

  return (
    <SettingsSection title={title}>
      <SettingsCard divided>
        {examples.map(({ pattern, meaning }) => (
          <div key={pattern} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5 text-sm">
            <code className="font-mono text-foreground">{pattern}</code>
            <span className="text-muted-foreground">{t(meaning)}</span>
          </div>
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}

type ClaudePermissionsProps = {
  agent: 'claude';
  skipPermissions: boolean;
  onSkipPermissionsChange: (value: boolean) => void;
  allowedTools: string[];
  onAllowedToolsChange: (value: string[]) => void;
  disallowedTools: string[];
  onDisallowedToolsChange: (value: string[]) => void;
};

function ClaudePermissions(props: Omit<ClaudePermissionsProps, 'agent'>) {
  const { t } = useTranslation('settings');

  return (
    <div className="space-y-8">
      <SkipPermissionsSection
        checked={props.skipPermissions}
        onChange={props.onSkipPermissionsChange}
        description={t('permissions.skipPermissions.claudeDescription')}
      />
      <RuleListSection copy="allowedTools" rules={props.allowedTools} onChange={props.onAllowedToolsChange} presets={COMMON_CLAUDE_TOOLS} />
      <RuleListSection copy="blockedTools" rules={props.disallowedTools} onChange={props.onDisallowedToolsChange} />
      <PatternExamplesSection title={t('permissions.toolExamples.title')} examples={CLAUDE_EXAMPLES} />
      {/* Below the examples, so they stay next to the two inputs whose syntax they explain. */}
      <ClaudeSettingsFileRules />
    </div>
  );
}

type CursorPermissionsProps = {
  agent: 'cursor';
  skipPermissions: boolean;
  onSkipPermissionsChange: (value: boolean) => void;
  allowedCommands: string[];
  onAllowedCommandsChange: (value: string[]) => void;
  disallowedCommands: string[];
  onDisallowedCommandsChange: (value: string[]) => void;
};

function CursorPermissions(props: Omit<CursorPermissionsProps, 'agent'>) {
  const { t } = useTranslation('settings');

  return (
    <div className="space-y-8">
      <SkipPermissionsSection
        checked={props.skipPermissions}
        onChange={props.onSkipPermissionsChange}
        description={t('permissions.skipPermissions.cursorDescription')}
      />
      <RuleListSection copy="allowedCommands" rules={props.allowedCommands} onChange={props.onAllowedCommandsChange} presets={COMMON_CURSOR_COMMANDS} />
      <RuleListSection copy="blockedCommands" rules={props.disallowedCommands} onChange={props.onDisallowedCommandsChange} />
      <PatternExamplesSection title={t('permissions.shellExamples.title')} examples={CURSOR_EXAMPLES} />
    </div>
  );
}

type CodexPermissionsProps = {
  agent: 'codex';
  permissionMode: CodexPermissionMode;
  onPermissionModeChange: (value: CodexPermissionMode) => void;
};

function CodexPermissions({ permissionMode, onPermissionModeChange }: Omit<CodexPermissionsProps, 'agent'>) {
  const { t } = useTranslation('settings');

  return (
    <SettingsSection title={t('permissions.codex.permissionMode')} description={t('permissions.codex.description')}>
      <SettingsCard divided>
        {CODEX_MODES.map(({ mode, caution }) => (
          <label key={mode} className="flex cursor-pointer items-start gap-3 px-4 py-4">
            <input
              type="radio"
              name="codexPermissionMode"
              checked={permissionMode === mode}
              onChange={() => onPermissionModeChange(mode)}
              className="mt-0.5 h-4 w-4 flex-shrink-0 accent-primary"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                {t(`permissions.codex.modes.${mode}.title`)}
                {caution && <AlertTriangle className="h-4 w-4 text-orange-500" />}
              </div>
              <div className="mt-0.5 text-sm text-muted-foreground">{t(`permissions.codex.modes.${mode}.description`)}</div>
            </div>
          </label>
        ))}
      </SettingsCard>

      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">{t('permissions.codex.technicalDetails')}</summary>
        <div className="mt-2 space-y-2 rounded-xl bg-muted/50 p-3 text-xs text-muted-foreground">
          {CODEX_MODES.map(({ mode }) => (
            <p key={mode}><strong>{t(`permissions.codex.modes.${mode}.title`)}:</strong> {t(`permissions.codex.technicalInfo.${mode}`)}</p>
          ))}
          <p className="opacity-75">{t('permissions.codex.technicalInfo.overrideNote')}</p>
        </div>
      </details>
    </SettingsSection>
  );
}

type PermissionsContentProps = ClaudePermissionsProps | CursorPermissionsProps | CodexPermissionsProps;

/** Rendered by AgentCategoryContentSection for the "permissions" category, one variant per agent provider. */
export default function PermissionsContent(props: PermissionsContentProps) {
  if (props.agent === 'claude') {
    return <ClaudePermissions {...props} />;
  }

  if (props.agent === 'cursor') {
    return <CursorPermissions {...props} />;
  }

  return <CodexPermissions {...props} />;
}
