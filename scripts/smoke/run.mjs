#!/usr/bin/env node
// End-to-end smoke check of a built CloudCLI: starts dist + dist-server in an isolated sandbox,
// drives headless Chrome through STEPS and exits non-zero on the first failure.
// usage: node scripts/smoke/run.mjs [--app <dir with dist/ and dist-server/>]   (see docs/fork/SMOKE.md)
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { CdpPage, ErrorLog, VIEWPORTS } from './cdp.mjs';
import { Sandbox } from './sandbox.mjs';
import { ALLOWED_ERRORS, STEPS } from './steps.mjs';

const STEP_TIMEOUT_MS = 45_000;
const SERVER_LOG_LINES = 15;

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { values: args } = parseArgs({ options: { app: { type: 'string', default: repoRoot } } });
const appRoot = path.resolve(args.app);

const missingBuild = ['dist/index.html', 'dist-server/server/index.js'].filter((file) => !existsSync(path.join(appRoot, file)));
if (missingBuild.length) {
  console.error(`smoke: ${appRoot} is not built (missing ${missingBuild.join(', ')}); run npm run build first.`);
  process.exit(2);
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;
const indent = (text) => text.split('\n').map((line) => `        ${line}`).join('\n');

const withTimeout = (promise, ms, what) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not finish within ${seconds(ms)}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

const unexpectedErrors = (entries, step) => entries.filter(
  (entry) => !ALLOWED_ERRORS.some((allowed) => allowed.step === step.name && allowed.pattern.test(entry.text)),
);

const describeErrors = (entries) => entries.map((e) => `[${e.viewport}] ${e.source}: ${e.text}`).join('\n');

/**
 * Runs one step and returns why it failed, or null: its own check, and any browser error it
 * caused that the allow-list does not name (reported with a failed check too: often its cause).
 */
const runStep = async (step, ctx) => {
  const mark = ctx.errors.entries.length;
  const checkFailure = await withTimeout(step.run(ctx), STEP_TIMEOUT_MS, step.name).then(() => null, (error) => error.message);
  const unexpected = unexpectedErrors(ctx.errors.since(mark), step);
  const browserFailure = unexpected.length ? `the browser reported:\n${describeErrors(unexpected)}` : null;
  return [checkFailure, browserFailure].filter(Boolean).join('\n') || null;
};

const main = async () => {
  const sandbox = new Sandbox(appRoot);
  const dispose = () => sandbox.dispose();
  ['SIGINT', 'SIGTERM'].forEach((signal) => process.once(signal, () => {
    dispose();
    process.exit(130);
  }));

  const errors = new ErrorLog();
  const ctx = {
    sandbox,
    errors,
    async openPage(viewportName) {
      const page = await CdpPage.open(ctx.cdpPort, VIEWPORTS[viewportName]);
      errors.attach(page, viewportName);
      return page;
    },
  };

  const startedAt = performance.now();
  console.log(`CloudCLI smoke check of ${appRoot}`);
  let failed = null;
  try {
    for (const step of STEPS) {
      const stepStart = performance.now();
      const failure = await runStep(step, ctx);
      const took = seconds(performance.now() - stepStart);
      console.log(failure ? `  FAIL  ${step.name}  (${took})\n${indent(failure)}` : `  PASS  ${step.name}  (${took})`);
      if (failure) {
        failed = step;
        break;
      }
    }
    if (failed) console.log(`  server log (last ${SERVER_LOG_LINES} lines):\n${indent(sandbox.server.tail(SERVER_LOG_LINES))}`);
  } finally {
    dispose();
  }
  console.log(`SMOKE ${failed ? 'FAIL' : 'PASS'} in ${seconds(performance.now() - startedAt)}`);
  return failed ? 1 : 0;
};

process.exit(await main());
