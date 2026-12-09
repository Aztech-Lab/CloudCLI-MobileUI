#!/usr/bin/env node
// Perf benches of a built CloudCLI, in the smoke check's sandbox (docs/fork/SMOKE.md, "Perf").
// Each runs on the folded Duo with the CPU slowed down like a phone's and prints one JSON line,
// so two builds can be compared on the same machine.
//   launch  cold load of a short session, median of --runs
//   long    a 1,000-row session: open it, page in older rows, scroll, type, take new turns
// --profile adds, per phase of `long`, the functions that took the most CPU (self time).
// usage: node scripts/smoke/perf.mjs [--bench launch|long] [--app <dir>] [--runs 5] [--cpu 4] [--profile]
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { CdpPage, VIEWPORTS, sleep } from './cdp.mjs';
import { Sandbox } from './sandbox.mjs';
import { LOGIN, SESSIONS, appendTurn, longSession, registerUser, writeTranscripts } from './seed.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { values: args } = parseArgs({
  options: {
    bench: { type: 'string', default: 'launch' },
    app: { type: 'string', default: repoRoot },
    runs: { type: 'string', default: '5' },
    cpu: { type: 'string', default: '4' },
    profile: { type: 'boolean', default: false },
  },
});
const CPU = Number(args.cpu);

const LONG_TURNS = 200;
const LONG = longSession(LONG_TURNS);
const DEEP_ROWS = 300;

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const percentile = (values, p) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))] ?? 0;
const round = (record) => Object.fromEntries(Object.entries(record).map(([k, v]) => [k, Math.round(v)]));

/** In-page: resolves with performance.now() once the pane shows `text`. */
const whenShown = (text) => `new Promise((resolve) => {
  const shown = () => document.querySelector('.chat-messages-pane')?.innerText.includes(${JSON.stringify(text)});
  if (shown()) return resolve(performance.now());
  new MutationObserver((_, observer) => { if (shown()) { observer.disconnect(); resolve(performance.now()); } })
    .observe(document.body, { childList: true, subtree: true, characterData: true });
})`;

/** A fresh tab, logged in, with the HTTP cache off and the CPU slowed. */
const openPage = async ({ cdpPort, origin, token }, cpu) => {
  const page = await CdpPage.open(cdpPort, VIEWPORTS.phone);
  await page.send('Network.enable');
  await page.send('Network.setCacheDisabled', { cacheDisabled: true });
  await page.send('Performance.enable');
  await page.navigate(`${origin}/`);
  await page.eval(`localStorage.setItem('auth-token', ${JSON.stringify(token)}), true`);
  await page.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  return page;
};

const METRICS = { scriptMs: 'ScriptDuration', styleMs: 'RecalcStyleDuration', layoutMs: 'LayoutDuration', taskMs: 'TaskDuration' };

/** Chrome's running totals of script, style, layout and task time, in ms. */
const scriptAndTaskMs = async (page) => {
  const { metrics } = await page.send('Performance.getMetrics');
  return Object.fromEntries(Object.entries(METRICS).map(([key, name]) => [key, metrics.find((m) => m.name === name).value * 1000]));
};

/** Where a phase's main-thread time went: the change in Chrome's totals across it. */
const timeSpent = async (page, since) => {
  const now = await scriptAndTaskMs(page);
  return { spent: Object.fromEntries(Object.keys(now).map((key) => [key, now[key] - since[key]])), now };
};

// ---- launch -------------------------------------------------------------------------------

const [shortSession] = SESSIONS;

const launchOnce = async (ctx, cpu) => {
  const page = await openPage(ctx, cpu);
  await page.navigate(`${ctx.origin}/session/${shortSession.id}`);
  const transcriptMs = await page.eval(whenShown(shortSession.expect.at(-1)));
  const loads = await page.eval(`(() => {
    const js = performance.getEntriesByType('resource').filter((r) => r.name.endsWith('.js'));
    return {
      fcpMs: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0,
      jsKB: js.reduce((sum, r) => sum + r.decodedBodySize, 0) / 1024,
      jsFiles: js.length,
    };
  })()`);
  const record = { transcriptMs, ...loads, ...(await scriptAndTaskMs(page)) };
  await page.close();
  return record;
};

const launch = async (ctx) => {
  // A first load warms the server (its session index, the file cache), not the browser.
  await launchOnce(ctx, 1);
  const runs = [];
  for (let i = 0; i < Number(args.runs); i += 1) runs.push(await launchOnce(ctx, CPU));
  return { runs: runs.length, ...round(Object.fromEntries(Object.keys(runs[0]).map((key) => [key, median(runs.map((r) => r[key]))]))) };
};

// ---- long ---------------------------------------------------------------------------------

/** In-page: starts recording long tasks and frame gaps into window.__perf. */
const START_RECORDING = `(() => {
  const perf = (window.__perf = { longTasks: [], frames: [], last: performance.now() });
  new PerformanceObserver((list) => list.getEntries().forEach((e) => perf.longTasks.push(e.duration))).observe({ type: 'longtask' });
  const tick = (now) => { perf.frames.push(now - perf.last); perf.last = now; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  return true;
})()`;

/** In-page: what was recorded since the last call, then starts over. */
const TAKE_RECORDING = `(() => {
  const { longTasks, frames } = window.__perf;
  window.__perf.longTasks = []; window.__perf.frames = []; window.__perf.last = performance.now();
  return { longTasks, frames };
})()`;

/**
 * The functions with the most self time in a CPU profile, `ms name file:line:col`. A native call
 * (getBoundingClientRect, a forced layout) counts toward the script function that made it.
 */
const topFunctions = ({ nodes, samples, timeDeltas }, count = 20) => {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const parentOf = new Map(nodes.flatMap((node) => (node.children ?? []).map((child) => [child, node.id])));
  const isNative = ({ callFrame: { url, functionName } }) => url === '' && !functionName.startsWith('(');
  const owner = (id) => (isNative(byId.get(id)) && parentOf.has(id) ? owner(parentOf.get(id)) : id);
  const self = new Map();
  samples.forEach((sample, i) => {
    const { functionName, url, lineNumber, columnNumber } = byId.get(owner(sample)).callFrame;
    const key = `${functionName || '(anonymous)'} ${url.split('/').pop()}:${lineNumber + 1}:${columnNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + timeDeltas[i] / 1000);
  });
  return [...self].sort((a, b) => b[1] - a[1]).slice(0, count).map(([key, ms]) => `${Math.round(ms)}ms ${key}`);
};

/** Runs `phase`, under the CPU profiler when --profile is on; returns its result and the profile's top. */
const profiled = async (page, phase) => {
  if (!args.profile) return { result: await phase(), top: undefined };
  await page.send('Profiler.enable');
  await page.send('Profiler.setSamplingInterval', { interval: 500 });
  await page.send('Profiler.start');
  const result = await phase();
  const { profile } = await page.send('Profiler.stop');
  return { result, top: topFunctions(profile) };
};

const summarize = ({ longTasks, frames }) => ({
  longTaskMs: longTasks.reduce((a, b) => a + b, 0),
  maxTaskMs: Math.max(0, ...longTasks),
  frames: frames.length,
  // A frame that took two or more vsyncs at 60 Hz is a visible stutter.
  jankFrames: frames.filter((f) => f > 34).length,
  p95FrameMs: percentile(frames, 0.95),
});

const SCROLLER = `(() => {
  let el = document.querySelector('[data-slot="transcript-rows"]');
  while (el && !(el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
  return el;
})()`;
const ROW_COUNT = `document.querySelectorAll('[data-slot="transcript-rows"] > [data-message-timestamp]').length`;

const long = async (ctx) => {
  const page = await openPage(ctx, CPU);
  await page.navigate(`${ctx.origin}/session/${LONG.id}`);
  const openMs = await page.eval(whenShown(`All ${40 + LONG_TURNS - 1} tests pass.`));
  await page.eval(START_RECORDING);
  await sleep(1500);
  await page.eval(TAKE_RECORDING);

  // Older pages: scroll to the top until DEEP_ROWS rows are mounted, as reading back does.
  let mark = await scriptAndTaskMs(page);
  const spentSince = async () => {
    const { spent, now } = await timeSpent(page, mark);
    mark = now;
    return round(spent);
  };
  const pagingStart = Date.now();
  const { top: pagingTop } = await profiled(page, async () => {
    for (let rows = await page.eval(ROW_COUNT), tries = 0; rows < DEEP_ROWS && tries < 40; tries += 1) {
      await page.eval(`(${SCROLLER}).scrollTop = 0, true`);
      await page.poll('an older page', ROW_COUNT, (n) => n > rows, 15_000).catch(() => rows);
      rows = await page.eval(ROW_COUNT);
    }
  });
  const deepRows = await page.eval(ROW_COUNT);
  const paging = { ms: Date.now() - pagingStart, ...summarize(await page.eval(TAKE_RECORDING)), ...(await spentSince()) };

  // Scroll: from the top to the bottom through every mounted row, in 120 rAF steps (a fling).
  const { top: scrollTop } = await profiled(page, () => page.eval(`new Promise((resolve) => {
    const el = ${SCROLLER};
    const step = (el.scrollHeight - el.clientHeight) / 120;
    let n = 0;
    const tick = () => { el.scrollTop += step; n += 1; n < 120 ? requestAnimationFrame(tick) : resolve(true); };
    requestAnimationFrame(tick);
  })`));
  const scroll = { ...summarize(await page.eval(TAKE_RECORDING)), ...(await spentSince()) };

  // Typing: 40 characters into the composer, 80 ms apart; latency from keydown to the next frame.
  await page.eval(`(() => {
    const box = document.querySelector('.chat-composer-shell textarea');
    box.focus();
    window.__keys = [];
    box.addEventListener('keydown', () => { const t = performance.now(); requestAnimationFrame(() => setTimeout(() => window.__keys.push(performance.now() - t))); });
    return true;
  })()`);
  for (const char of 'streams every batch and keeps the retry'.padEnd(40, '.')) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: char, text: char });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: char });
    await sleep(80);
  }
  await sleep(500);
  const keys = await page.eval('window.__keys');
  const typing = { p50KeyMs: percentile(keys, 0.5), p95KeyMs: percentile(keys, 0.95), maxKeyMs: Math.max(...keys), ...summarize(await page.eval(TAKE_RECORDING)), ...(await spentSince()) };

  // New turns: five appended to the transcript while it is open, as a running CLI writes them.
  for (let i = 0; i < 5; i += 1) {
    appendTurn(ctx.sandbox, LONG, `Perf turn ${i}`);
    await sleep(1500);
  }
  await page.eval(whenShown('Perf turn 4'));
  const arrivals = { ...summarize(await page.eval(TAKE_RECORDING)), ...(await spentSince()) };
  const totals = await scriptAndTaskMs(page);
  await page.close();
  return {
    openMs: Math.round(openMs),
    deepRows,
    paging: round(paging),
    scroll: round(scroll),
    typing: round(typing),
    arrivals: round(arrivals),
    total: round(totals),
    ...(args.profile && { profile: { paging: pagingTop, scroll: scrollTop } }),
  };
};

const BENCHES = {
  launch: { sessions: SESSIONS, run: launch },
  long: { sessions: [...SESSIONS, LONG], run: long },
};

const main = async () => {
  const bench = BENCHES[args.bench];
  if (!bench) throw new Error(`unknown bench "${args.bench}"; one of ${Object.keys(BENCHES).join(', ')}`);
  const sandbox = new Sandbox(path.resolve(args.app));
  ['SIGINT', 'SIGTERM'].forEach((signal) => process.once(signal, () => {
    sandbox.dispose();
    process.exit(130);
  }));
  try {
    writeTranscripts(sandbox, bench.sessions);
    const origin = await sandbox.startServer();
    await registerUser(origin);
    const { token } = await fetch(`${origin}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(LOGIN),
    }).then((r) => r.json());
    const cdpPort = await sandbox.startBrowser();
    const result = await bench.run({ sandbox, origin, token, cdpPort });
    console.log(`${args.bench}  ${path.resolve(args.app)}  (CPU ÷${CPU})`);
    console.log(JSON.stringify(result));
  } finally {
    sandbox.dispose();
  }
};

await main();
