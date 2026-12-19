import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import express from 'express';

import {
  describeGitFailure,
  PUBLISH_FAILURES,
  PULL_FAILURES,
  PUSH_FAILURES,
} from '@/modules/git/git-remote-failures.js';
import { createGitRouter } from '@/modules/git/git.routes.js';

const REJECTED_PUSH_STDERR = [
  'To github.com:example/repo.git',
  ' ! [rejected]        main -> main (fetch first)',
  "error: failed to push some refs to 'github.com:example/repo.git'",
].join('\n');

test('describeGitFailure returns the first rule whose fragments all appear', () => {
  assert.deepEqual(describeGitFailure(REJECTED_PUSH_STDERR, PUSH_FAILURES, 'Push failed'), {
    error: 'Push rejected',
    details: 'The remote has newer commits. Pull first to merge changes before pushing.',
  });
  assert.equal(
    describeGitFailure('CONFLICT (content): Merge conflict in a.txt', PULL_FAILURES, 'Pull failed').error,
    'Merge conflicts detected',
  );
  assert.equal(
    describeGitFailure("fatal: 'upstream' does not appear to be a git repository", PUBLISH_FAILURES, 'Publish failed')
      .error,
    'Remote not configured',
  );
});

test('describeGitFailure falls back to the operation headline and git text', () => {
  assert.deepEqual(describeGitFailure('fatal: something new', PUSH_FAILURES, 'Push failed'), {
    error: 'Push failed',
    details: 'fatal: something new',
  });
});

test('push classifies the failure from git stderr, not only the thrown message', async () => {
  const spawnProcess = ((_command: string, args: string[]) => {
    const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    process.nextTick(() => {
      const failed = args[0] === 'push' || args.some((arg) => arg.endsWith('@{upstream}'));
      if (args.includes('--is-inside-work-tree')) child.stdout.write('true\n');
      if (args.includes('--show-toplevel')) child.stdout.write('/workspace/repo\n');
      if (args[0] === 'symbolic-ref') child.stdout.write('main\n');
      if (args[0] === 'push') child.stderr.write(REJECTED_PUSH_STDERR);
      child.stdout.end();
      child.stderr.end();
      child.emit('close', failed ? 1 : 0);
    });
    return child;
  }) as Parameters<typeof createGitRouter>[0]['spawnProcess'];
  const unexpectedProvider = async (): Promise<never> => { throw new Error('unexpected provider call'); };
  const app = express();
  app.use(express.json());
  app.use('/api/git', createGitRouter({
    fileSystem: { access: async () => undefined } as unknown as Parameters<typeof createGitRouter>[0]['fileSystem'],
    spawnProcess,
    resolveProjectPathById: () => '/workspace/repo',
    queryClaude: unexpectedProvider,
    queryCursor: unexpectedProvider,
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/api/git/push`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project: 'project-1' }),
    });
    assert.equal(response.status, 500);
    assert.equal((await response.json() as { error: string }).error, 'Push rejected');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
