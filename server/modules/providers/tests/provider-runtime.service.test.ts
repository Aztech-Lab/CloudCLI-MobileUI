import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { createProviderRuntimeService } from '@/modules/providers/services/provider-runtime.service.js';
import type { IProvider, IProviderRuntime } from '@/shared/interfaces.js';
import type { AnyRecord, LLMProvider } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

function createRuntime(overrides: Partial<IProviderRuntime> = {}): IProviderRuntime {
  return {
    async run() {
      return undefined;
    },
    abort() {
      return false;
    },
    ...overrides,
  };
}

function createProvider(id: LLMProvider, runtime: IProviderRuntime): IProvider {
  return {
    id,
    runtime,
    auth: {
      async getStatus() {
        return {
          provider: id,
          installed: true,
          authenticated: true,
          method: 'test',
          details: {},
        };
      },
    },
    sessions: {
      normalizeMessage(raw: unknown, sessionId: string | null) {
        return [{ kind: 'assistant', content: String(raw), sessionId, provider: id }];
      },
      async fetchHistory() {
        return { messages: [], total: 0, hasMore: false, offset: 0, limit: null };
      },
    },
  } as unknown as IProvider;
}

function createService(providers: IProvider[]) {
  const providerMap = new Map(providers.map((provider) => [provider.id, provider]));
  return createProviderRuntimeService({
    listProviders: () => providers,
    resolveProvider(providerName) {
      const provider = providerMap.get(providerName as LLMProvider);
      if (!provider) {
        throw new Error(`Missing provider: ${providerName}`);
      }
      return provider;
    },
    resolveProviderSessionId: (sessionId) => sessionId ? `native-${sessionId}` : null,
    async resolveResumeModel(_provider, _sessionId, requestedModel) {
      return requestedModel?.trim() || undefined;
    },
    async getProviderModels() {
      return {
        OPTIONS: [],
        DEFAULT: 'default-model',
      };
    },
  });
}

test('providerRegistry owns one runtime for every registered provider', () => {
  const providers = providerRegistry.listProviders();

  assert.deepEqual(providers.map((provider) => provider.id), [
    'claude',
    'codex',
    'cursor',
    'opencode',
  ]);
  assert.equal(providers.every((provider) => typeof provider.runtime.run === 'function'), true);
  assert.equal(providers.every((provider) => typeof provider.runtime.abort === 'function'), true);
});

test('dispatches runs and aborts through the runtime owned by providerRegistry', async () => {
  const calls: unknown[][] = [];
  const runtime = createRuntime({
    async run(command, options, writer, context) {
      calls.push(['run', command, options, writer]);
      assert.equal(context.resolveProviderSessionId('session-1'), 'native-session-1');
      assert.equal(await context.resolveResumeModel('session-1', 'sonnet'), 'sonnet');
      assert.deepEqual(await context.getProviderModels(), { OPTIONS: [], DEFAULT: 'default-model' });
      assert.equal(context.normalizeMessage('hello', 'session-1')[0]?.provider, 'claude');
      assert.equal(await context.isProviderInstalled(), true);
      return 'complete';
    },
    async abort(sessionId) {
      calls.push(['abort', sessionId]);
      return true;
    },
  });
  const service = createService([createProvider('claude', runtime)]);
  const writer = { send() {} };

  assert.equal(service.hasRuntime('claude'), true);
  assert.equal(service.hasRuntime('unknown'), false);
  assert.equal(await service.getRunner('claude')('hello', { model: 'sonnet' }, writer), 'complete');
  assert.equal(await service.abort('claude', 'session-1'), true);
  assert.deepEqual(calls, [
    ['run', 'hello', { model: 'sonnet' }, writer],
    ['abort', 'session-1'],
  ]);
});

test('routes permission decisions through provider-owned runtime capabilities', () => {
  const decisions: unknown[][] = [];
  const claudeRuntime = createRuntime({
    permissions: {
      resolve(requestId, decision) {
        decisions.push([requestId, decision]);
      },
      listPending(sessionId) {
        return [{ requestId: 'request-1', sessionId }];
      },
    },
  });
  const service = createService([
    createProvider('claude', claudeRuntime),
    createProvider('cursor', createRuntime()),
  ]);
  const decision = { allow: true, message: 'approved' };

  service.resolveToolApproval('request-1', decision);

  assert.deepEqual(decisions, [['request-1', decision]]);
  assert.deepEqual(service.getPendingApprovalsForSession('session-1'), [
    { requestId: 'request-1', sessionId: 'session-1' },
  ]);
});

test('[local] no provider spawns in a project folder that is not there', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'project-folder-'));
  try {
    const unmounted = path.join(root, 'media', 'drive', 'project');
    const file = path.join(root, 'notes.txt');
    await writeFile(file, 'not a folder');
    const spawned: string[] = [];
    const providers = (['claude', 'codex', 'cursor', 'opencode'] as const).map((id) => createProvider(id, createRuntime({
      async run() {
        spawned.push(id);
      },
    })));
    const service = createService(providers);

    for (const provider of providers) {
      const sent: AnyRecord[] = [];
      const writer = { send: (message: AnyRecord) => { sent.push(message); } };
      await assert.rejects(
        service.run(provider.id, 'hello', { sessionId: 'session-1', cwd: unmounted }, writer),
        (error: unknown) => error instanceof AppError && error.code === 'PROJECT_FOLDER_UNAVAILABLE',
      );
      assert.equal(sent.length, 1);
      assert.equal(sent[0].kind, 'error');
      assert.equal(sent[0].errorCode, 'project_folder_missing');
      assert.deepEqual(sent[0].errorParams, { folder: unmounted });
      assert.equal(sent[0].content, `Project folder ${unmounted} not found. Is the drive mounted?`);
      assert.equal(sent[0].sessionId, 'session-1');
      assert.equal(sent[0].provider, provider.id);
    }

    // `projectPath` is the folder when no `cwd` is named, as in the runtimes.
    const sent: AnyRecord[] = [];
    await assert.rejects(service.run('codex', 'hello', { projectPath: file }, { send: (message: AnyRecord) => { sent.push(message); } }));
    assert.equal(sent[0].errorCode, 'project_folder_not_directory');
    assert.deepEqual(spawned, [], 'nothing was spawned');

    // A folder that cannot be read (EACCES on its parent) is reported too, not thrown past the transcript.
    const locked = path.join(root, 'locked');
    await mkdir(path.join(locked, 'project'), { recursive: true });
    await chmod(locked, 0o000);
    try {
      const refused: AnyRecord[] = [];
      await assert.rejects(
        service.run('claude', 'hello', { cwd: path.join(locked, 'project') }, { send: (message: AnyRecord) => { refused.push(message); } }),
        (error: unknown) => error instanceof AppError && error.code === 'PROJECT_FOLDER_UNAVAILABLE',
      );
      assert.equal(refused[0].errorCode, 'project_folder_unreadable');
    } finally {
      await chmod(locked, 0o755);
    }
    assert.deepEqual(spawned, [], 'nothing was spawned');

    await service.run('claude', 'hello', { cwd: root }, { send() {} });
    await service.run('codex', 'hello', {}, { send() {} });
    assert.deepEqual(spawned, ['claude', 'codex'], 'an existing folder, or none named, runs as before');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
