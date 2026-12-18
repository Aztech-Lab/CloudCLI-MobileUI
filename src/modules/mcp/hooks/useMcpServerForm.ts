import { type FormEvent, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { MCP_SUPPORTED_SCOPES, MCP_SUPPORTED_TRANSPORTS } from '@/shared/constants';
import type { McpFormState, McpProject, McpProvider, McpScope, McpTransport, ProviderMcpServer } from '@/shared/types';
import {
  formatKeyValueLines,
  getErrorMessage,
  getProjectPath,
  isMcpTransport,
  parseKeyValueLines,
  parseListLines,
} from '@/modules/mcp/utils/mcpFormatting';

type UseMcpServerFormArgs = {
  provider: McpProvider;
  editingServer: ProviderMcpServer | null;
  currentProjects: McpProject[];
  supportedScopes?: McpScope[];
  supportedTransports?: McpTransport[];
  unsupportedTransportMessage?: (transport: McpTransport) => string;
  onSubmit: (formData: McpFormState, editingServer: ProviderMcpServer | null) => Promise<void>;
};

type JsonServerDefinition = { type?: unknown; transport?: unknown; command?: unknown; url?: unknown };

/** The field a pasted JSON definition must fill for each transport, and the message when it does not. */
const REQUIRED_JSON_FIELD: Record<McpTransport, 'command' | 'url'> = { stdio: 'command', http: 'url', sse: 'url' };
const REQUIRED_FIELD_MESSAGE: Record<McpTransport, string> = {
  stdio: 'mcpForm.validation.stdioRequiresCommand',
  http: 'mcpForm.validation.httpRequiresUrl',
  sse: 'mcpForm.validation.httpRequiresUrl',
};

type MultilineFieldText = {
  args: string;
  env: string;
  headers: string;
  envVars: string;
  envHttpHeaders: string;
};

const DEFAULT_MCP_FORM: McpFormState = {
  name: '',
  scope: 'user',
  workspacePath: '',
  transport: 'stdio',
  command: '',
  args: [],
  env: {},
  cwd: '',
  url: '',
  headers: {},
  envVars: [],
  bearerTokenEnvVar: '',
  envHttpHeaders: {},
  importMode: 'form',
  jsonInput: '',
};

const cloneDefaultForm = (
  provider: McpProvider,
  supportedScopes = MCP_SUPPORTED_SCOPES[provider],
  supportedTransports = MCP_SUPPORTED_TRANSPORTS[provider],
): McpFormState => ({
  ...DEFAULT_MCP_FORM,
  scope: supportedScopes[0],
  transport: supportedTransports[0],
  args: [],
  env: {},
  headers: {},
  envVars: [],
  envHttpHeaders: {},
});

const createFormStateFromServer = (
  provider: McpProvider,
  server: ProviderMcpServer,
  supportedScopes?: McpScope[],
  supportedTransports?: McpTransport[],
): McpFormState => ({
  ...cloneDefaultForm(provider, supportedScopes, supportedTransports),
  name: server.name,
  scope: server.scope,
  workspacePath: server.workspacePath || '',
  transport: server.transport,
  command: server.command || '',
  args: server.args || [],
  env: server.env || {},
  cwd: server.cwd || '',
  url: server.url || '',
  headers: server.headers || {},
  envVars: server.envVars || [],
  bearerTokenEnvVar: server.bearerTokenEnvVar || '',
  envHttpHeaders: server.envHttpHeaders || {},
});

const createMultilineTextFromForm = (formData: McpFormState): MultilineFieldText => ({
  args: formData.args.join('\n'),
  env: formatKeyValueLines(formData.env),
  headers: formatKeyValueLines(formData.headers),
  envVars: formData.envVars.join('\n'),
  envHttpHeaders: formatKeyValueLines(formData.envHttpHeaders),
});

const normalizeScope = (supportedScopes: McpScope[], value: McpScope): McpScope => (
  supportedScopes.includes(value) ? value : supportedScopes[0]
);

const normalizeTransport = (supportedTransports: McpTransport[], value: McpTransport): McpTransport => (
  supportedTransports.includes(value) ? value : supportedTransports[0]
);

export function useMcpServerForm({
  provider,
  editingServer,
  currentProjects,
  supportedScopes = MCP_SUPPORTED_SCOPES[provider],
  supportedTransports = MCP_SUPPORTED_TRANSPORTS[provider],
  unsupportedTransportMessage,
  onSubmit,
}: UseMcpServerFormArgs) {
  const { t } = useTranslation('settings');
  // The server being edited, loaded into the form, or the blank form for a new one.
  const buildFormData = () => (
    editingServer
      ? createFormStateFromServer(provider, editingServer, supportedScopes, supportedTransports)
      : cloneDefaultForm(provider, supportedScopes, supportedTransports)
  );
  const [formData, setFormData] = useState<McpFormState>(buildFormData);
  const [multilineText, setMultilineText] = useState<MultilineFieldText>(() => createMultilineTextFromForm(formData));
  const [jsonValidationError, setJsonValidationError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const isEditing = Boolean(editingServer);

  // The modal is mounted only while open, so the initializers above load the form on
  // mount; a new edit target reloads it, adjusted during render.
  const [formSource, setFormSource] = useState({ editingServer, provider, supportedScopes, supportedTransports });
  if (
    formSource.editingServer !== editingServer
    || formSource.provider !== provider
    || formSource.supportedScopes !== supportedScopes
    || formSource.supportedTransports !== supportedTransports
  ) {
    setFormSource({ editingServer, provider, supportedScopes, supportedTransports });
    setJsonValidationError('');
    const nextFormData = buildFormData();
    setFormData(nextFormData);
    setMultilineText(createMultilineTextFromForm(nextFormData));
  }

  const projectOptions = useMemo(() => (
    currentProjects
      .map((project) => ({
        value: getProjectPath(project),
        // Fall back to projectId (DB primary key) when no display name is set.
        label: project.displayName || project.projectId,
      }))
      .filter((project) => project.value)
  ), [currentProjects]);

  const updateForm = <K extends keyof McpFormState>(key: K, value: McpFormState[K]) => {
    setFormData((prev) => ({ ...prev, [key]: value }));
  };

  const updateScope = (scope: McpScope) => {
    setFormData((prev) => ({
      ...prev,
      scope: normalizeScope(supportedScopes, scope),
      workspacePath: scope === 'user' ? '' : prev.workspacePath,
    }));
  };

  const updateTransport = (transport: McpTransport) => {
    setFormData((prev) => ({ ...prev, transport: normalizeTransport(supportedTransports, transport) }));
  };

  /** What is wrong with a pasted JSON server definition, or '' when nothing is. */
  const jsonInputError = (value: string): string => {
    if (!value.trim()) return '';

    let parsed: JsonServerDefinition;
    let transport: unknown;
    try {
      parsed = JSON.parse(value) as JsonServerDefinition;
      transport = parsed.transport || parsed.type; // throws on a JSON null, like a parse error
    } catch {
      return t('mcpForm.validation.invalidJson');
    }
    if (!isMcpTransport(transport)) return t('mcpForm.validation.missingType');
    if (!supportedTransports.includes(transport)) {
      return unsupportedTransportMessage?.(transport) ?? `${provider} does not support ${transport} MCP servers`;
    }
    return parsed[REQUIRED_JSON_FIELD[transport]] ? '' : t(REQUIRED_FIELD_MESSAGE[transport], { type: transport });
  };

  const validateJsonInput = (value: string) => setJsonValidationError(jsonInputError(value));

  const updateJsonInput = (value: string) => {
    setFormData((prev) => ({ ...prev, jsonInput: value }));
    validateJsonInput(value);
  };

  const updateMultilineText = <K extends keyof MultilineFieldText>(key: K, value: MultilineFieldText[K]) => {
    setMultilineText((prev) => ({ ...prev, [key]: value }));
  };

  const createSubmitFormData = (): McpFormState => ({
    ...formData,
    args: parseListLines(multilineText.args),
    env: parseKeyValueLines(multilineText.env),
    headers: parseKeyValueLines(multilineText.headers),
    envVars: parseListLines(multilineText.envVars),
    envHttpHeaders: parseKeyValueLines(multilineText.envHttpHeaders),
  });

  const canSubmit = useMemo(() => {
    if (!formData.name.trim()) {
      return false;
    }

    if (formData.scope !== 'user' && !formData.workspacePath.trim()) {
      return false;
    }

    if (formData.importMode === 'json') {
      return Boolean(formData.jsonInput.trim()) && !jsonValidationError;
    }

    if (formData.transport === 'stdio') {
      return Boolean(formData.command.trim());
    }

    return Boolean(formData.url.trim());
  }, [formData, jsonValidationError]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsSubmitting(true);

    try {
      // Textareas keep raw strings while editing so users can create blank
      // lines or partial KEY=value entries without the form rewriting them.
      await onSubmit(createSubmitFormData(), editingServer);
    } catch (error) {
      alert(`Error: ${getErrorMessage(error)}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  return {
    formData,
    multilineText,
    projectOptions,
    isEditing,
    isSubmitting,
    jsonValidationError,
    canSubmit,
    updateForm,
    updateScope,
    updateTransport,
    updateJsonInput,
    updateMultilineText,
    handleSubmit,
  };
}
