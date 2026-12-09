#!/usr/bin/env node
// Launch-speed bench of a built CloudCLI, in the smoke check's sandbox (docs/fork/SMOKE.md, "Perf").
// Cold-loads a session on the folded Duo with the CPU slowed down like a phone's, and prints the
// median of each measure over the runs, so two builds can be compared on the same machine.
// usage: node scripts/smoke/perf.mjs [--app <dir with dist/ and dist-server/>] [--runs 5] [--cpu 4]
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { CdpPage, VIEWPORTS } from './cdp.mjs';
import { Sandbox } from './sandbox.mjs';
import { LOGIN, SESSIONS, registerUser, writeTranscripts } from './seed.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { values: args } = parseArgs({
  options: {
    app: { type: 'string', default: repoRoot },
    runs: { type: 'string', default: '5' },
    cpu: { type: 'string', default: '4' },
  },
});

const [session] = SESSIONS;
const FINAL_ANSWER = session.expect.at(-1);

/** In-page: resolves, once the session's final answer is shown, with what this load cost. */
const LAUNCH_MEASURES = `new Promise((resolve) => {
  const shown = () => document.querySelector('.chat-messages-pane')?.innerText.includes(${JSON.stringify(FINAL_ANSWER)});
  const report = () => {
    const resources = performance.getEntriesByType('resource');
    const js = resources.filter((r) => r.name.endsWith('.js'));
    resolve({
      transcriptMs: performance.now(),
      fcpMs: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null,
      jsKB: js.reduce((sum, r) => sum + r.decodedBodySize, 0) / 1024,
      jsFiles: js.length,
    });
  };
  if (shown()) return report();
  new MutationObserver((_, observer) => { if (shown()) { observer.disconnect(); report(); } })
    .observe(document.body, { childList: true, subtree: true, characterData: true });
})`;

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** One cold load of the session in a fresh tab: no HTTP cache, the CPU slowed by `cpu`. */
const measureLaunch = async (cdpPort, origin, token, cpu) => {
  const page = await CdpPage.open(cdpPort, VIEWPORTS.phone);
  await page.send('Network.enable');
  await page.send('Network.setCacheDisabled', { cacheDisabled: true });
  await page.send('Performance.enable');
  await page.navigate(`${origin}/`);
  await page.eval(`localStorage.setItem('auth-token', ${JSON.stringify(token)}), true`);
  await page.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  await page.navigate(`${origin}/session/${session.id}`);
  const measures = await page.eval(LAUNCH_MEASURES);
  const { metrics } = await page.send('Performance.getMetrics');
  const metric = (name) => metrics.find((m) => m.name === name).value * 1000;
  await page.close();
  return { ...measures, scriptMs: metric('ScriptDuration'), taskMs: metric('TaskDuration') };
};

const main = async () => {
  const sandbox = new Sandbox(path.resolve(args.app));
  ['SIGINT', 'SIGTERM'].forEach((signal) => process.once(signal, () => {
    sandbox.dispose();
    process.exit(130);
  }));
  try {
    writeTranscripts(sandbox);
    const origin = await sandbox.startServer();
    await registerUser(origin);
    const { token } = await fetch(`${origin}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(LOGIN),
    }).then((r) => r.json());
    const cdpPort = await sandbox.startBrowser();
    // A first load warms the server (its session index, the file cache), not the browser.
    await measureLaunch(cdpPort, origin, token, 1);
    const runs = [];
    for (let i = 0; i < Number(args.runs); i += 1) runs.push(await measureLaunch(cdpPort, origin, token, Number(args.cpu)));
    const report = Object.fromEntries(Object.keys(runs[0]).map((key) => [key, Math.round(median(runs.map((r) => r[key])))]));
    console.log(`${path.resolve(args.app)}  (median of ${runs.length}, CPU ÷${args.cpu})`);
    console.log(JSON.stringify(report));
  } finally {
    sandbox.dispose();
  }
};

await main();
