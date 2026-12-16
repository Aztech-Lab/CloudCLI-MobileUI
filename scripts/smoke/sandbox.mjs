// The isolated world of one smoke run: a temp root holding the server's HOME and Chrome's
// profile, and two transient systemd user units (server, browser) under hard limits. Nothing
// here reads or writes the real HOME, ~/.cloudcli, ~/.claude, port 3001 or the production unit.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { sleep } from './cdp.mjs';

const UNIT_LIMITS = ['MemoryMax=2G', 'MemorySwapMax=0', 'CPUQuota=100%'];
const CHROME = '/usr/bin/google-chrome';
const START_TIMEOUT_MS = 30_000;

/** How many ports startServer tries before it gives up (see startServer). */
const SERVER_PORT_ATTEMPTS = 3;

const freePort = () => new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

const run = (command, args) => {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${command} failed (${result.status}): ${result.stderr.trim()}`);
};

/** A writable XDG base-directory set under `home`; the read-only system search paths are left alone. */
const xdgEnv = (home) => ({
  XDG_CONFIG_HOME: path.join(home, '.config'),
  XDG_DATA_HOME: path.join(home, '.local/share'),
  XDG_STATE_HOME: path.join(home, '.local/state'),
  XDG_CACHE_HOME: path.join(home, '.cache'),
  XDG_RUNTIME_DIR: path.join(home, '.run'),
});

/** Creates `home` with its XDG directories (the runtime one private, as the spec requires). */
const makeHome = (home) => {
  const xdg = xdgEnv(home);
  Object.values(xdg).forEach((dir) => mkdirSync(dir, { recursive: true }));
  mkdirSync(xdg.XDG_RUNTIME_DIR, { mode: 0o700, recursive: true });
  return {
    HOME: home,
    USERPROFILE: home,
    ...xdg,
    // Nothing in the run may reach the desktop session's bus (keyring, notifications).
    DBUS_SESSION_BUS_ADDRESS: 'disabled:',
  };
};

/** One transient `systemd-run --user` service with the smoke limits, logging to a file. */
class Unit {
  constructor(name, log) {
    this.name = name;
    this.log = log;
  }

  start({ cwd, env, argv }) {
    const properties = [...UNIT_LIMITS, `StandardOutput=append:${this.log}`, `StandardError=append:${this.log}`];
    run('systemd-run', [
      '--user', '--collect', '--quiet', `--unit=${this.name}`,
      ...properties.flatMap((p) => ['-p', p]),
      `--working-directory=${cwd}`,
      ...Object.entries(env).flatMap(([key, value]) => ['-E', `${key}=${value}`]),
      ...argv,
    ]);
  }

  isActive() {
    return spawnSync('systemctl', ['--user', 'is-active', '--quiet', this.name]).status === 0;
  }

  /**
   * Whether this unit's own process listens on `port`. A port that answers proves nothing alone:
   * another run may hold it, and then this unit's process fails to bind and exits.
   */
  listensOn(port) {
    const mainPid = spawnSync('systemctl', ['--user', 'show', '-p', 'MainPID', '--value', this.name], { encoding: 'utf8' }).stdout.trim();
    const listeners = spawnSync('ss', ['-Hltnp', `sport = :${port}`], { encoding: 'utf8' }).stdout;
    return mainPid !== '' && mainPid !== '0' && [...listeners.matchAll(/pid=(\d+)/g)].some(([, pid]) => pid === mainPid);
  }

  /** Stops the unit; a unit that already exited (and was collected) makes this a no-op. */
  stop() {
    spawnSync('systemctl', ['--user', 'stop', this.name]);
  }

  tail(lines) {
    return existsSync(this.log) ? readFileSync(this.log, 'utf8').trimEnd().split('\n').slice(-lines).join('\n') : '(no output)';
  }

  /** Polls `probe` until it yields a value; fails at once if the unit's process exits. */
  async until(what, probe) {
    const deadline = Date.now() + START_TIMEOUT_MS;
    for (;;) {
      const value = await probe();
      if (value) return value;
      if (!this.isActive()) throw new Error(`${this.name} exited before ${what}:\n${this.tail(20)}`);
      if (Date.now() > deadline) throw new Error(`${this.name}: no ${what} after ${START_TIMEOUT_MS / 1000}s:\n${this.tail(20)}`);
      await sleep(200);
    }
  }
}

export class Sandbox {
  constructor(appRoot) {
    this.appRoot = appRoot;
    this.root = mkdtempSync(path.join(os.tmpdir(), 'cloudcli-smoke-'));
    this.home = path.join(this.root, 'home');
    this.claudeDir = path.join(this.home, '.claude');
    this.workspaces = path.join(this.home, 'workspaces');
    const id = path.basename(this.root).slice('cloudcli-smoke-'.length).toLowerCase();
    this.server = new Unit(`cloudcli-smoke-${id}-server`, path.join(this.root, 'server.log'));
    this.browser = new Unit(`cloudcli-smoke-${id}-chrome`, path.join(this.root, 'chrome.log'));
  }

  /**
   * Starts the built server (dist + dist-server of `appRoot`) and resolves its origin once its own
   * process answers there. The port comes from freePort, which only finds one free a moment
   * before the server binds it; another run (two sessions testing at once) can take it in
   * between. The server then exits on EADDRINUSE while the other run's server answers in its
   * place, and the whole run would talk to a server that goes away with that run. So the answer
   * counts only from this unit's own listener, and a lost port is tried again with a new one.
   *
   * `env` is added to the server's environment: CLAUDE_CLI_PATH pointing at the stand-in CLI
   * (server/modules/providers/tests/fixtures/fake-claude-cli.mjs) and its FAKE_* knobs give a
   * check a turn that runs as long as it needs to look at the live state.
   */
  async startServer(env = {}) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.#startServerOn(await freePort(), env);
      } catch (error) {
        this.server.stop();
        if (attempt === SERVER_PORT_ATTEMPTS) throw error;
      }
    }
  }

  async #startServerOn(port, extraEnv) {
    const origin = `http://127.0.0.1:${port}`;
    const env = {
      ...makeHome(this.home),
      PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
      DATABASE_PATH: path.join(this.home, '.cloudcli/auth.db'),
      CLAUDE_CONFIG_DIR: this.claudeDir,
      WORKSPACES_ROOT: this.workspaces,
      SERVER_PORT: String(port),
      HOST: '127.0.0.1',
      NODE_ENV: 'production',
      ...extraEnv,
    };
    mkdirSync(path.dirname(env.DATABASE_PATH), { recursive: true });
    this.server.start({ cwd: this.home, env, argv: [process.execPath, path.join(this.appRoot, 'dist-server/server/index.js')] });
    const answers = () => fetch(`${origin}/api/auth/status`).then((r) => r.ok, () => false);
    await this.server.until('an HTTP answer from its own process', async () => (await answers()) && this.server.listensOn(port));
    return origin;
  }

  /** Starts headless Chrome on its own profile and resolves the DevTools port it picked. */
  async startBrowser() {
    const chromeHome = path.join(this.root, 'chrome-home');
    const profile = path.join(this.root, 'chrome-profile');
    this.browser.start({
      cwd: this.root,
      env: makeHome(chromeHome),
      argv: [
        CHROME, '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
        '--no-first-run', '--no-default-browser-check', '--password-store=basic', '--disable-gpu',
        '--disable-extensions', '--disable-background-networking', '--disable-sync', '--mute-audio',
        '--hide-scrollbars',
        // A touch device: no hover, coarse pointer, matching the emulated Surface Duo.
        '--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2',
        'about:blank',
      ],
    });
    const portFile = path.join(profile, 'DevToolsActivePort');
    return this.browser.until('a DevTools port', () => existsSync(portFile) && Number(readFileSync(portFile, 'utf8').split('\n')[0]));
  }

  dispose() {
    this.browser.stop();
    this.server.stop();
    rmSync(this.root, { recursive: true, force: true });
  }
}
