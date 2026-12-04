// The smoke check as data: an ordered list of steps, each a name and a check that throws on
// failure. Later steps build on earlier ones through `ctx`, so the run stops at the first failure.
import { dom } from './cdp.mjs';
import { LOGIN, SESSIONS, appendTurn, registerUser, writeTranscripts } from './seed.mjs';

const LOGIN_STEP = 'home: login, the sidebar lists both sessions';

/**
 * Browser errors that are expected in this isolated setup. Anything else the browser reports
 * during a step (exception, console.error, error-level log entry) fails that step.
 * Each entry names the step it is allowed in and a pattern on the error text; the comment above
 * it says why it is expected.
 */
export const ALLOWED_ERRORS = [
  // PluginsProvider and TasksSettingsProvider wrap the whole app, the login screen included, and
  // fetch once on mount, so on a logged-out first load these requests go out without a token:
  // the plugin list,
  { step: LOGIN_STEP, pattern: /status of 401 \(Unauthorized\) \(http:\/\/127\.0\.0\.1:\d+\/api\/plugins\)$/ },
  // the TaskMaster installation status,
  { step: LOGIN_STEP, pattern: /status of 401 \(Unauthorized\) \(http:\/\/127\.0\.0\.1:\d+\/api\/taskmaster\/installation-status\)$/ },
  // and TasksSettingsProvider's console line for that 401.
  { step: LOGIN_STEP, pattern: /^Failed to check TaskMaster installation status$/ },
];

const COMPOSER = dom.css('.chat-composer-shell textarea');
const SEND = dom.css('[data-slot="composer-send"]');
const MENU = dom.css('button[aria-label="Open menu"]');
const EMPTY_STATE = 'Continue your conversation';

const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};

/** In-page snapshot of the transcript: its rows' timestamps, which `texts` it lacks, the empty state. */
const transcriptState = (texts) => `(() => {
  const pane = document.querySelector('.chat-messages-pane');
  const text = pane ? pane.innerText : '';
  return {
    rows: [...document.querySelectorAll('[data-slot="transcript-rows"] > [data-message-timestamp]')]
      .map((row) => row.dataset.messageTimestamp),
    missing: ${JSON.stringify(texts)}.filter((t) => !text.includes(t)),
    emptyState: document.body.innerText.includes(${JSON.stringify(EMPTY_STATE)}),
  };
})()`;

/**
 * Waits until the transcript shows all of `texts` or the SessionStore logs an error (a transient
 * empty state while it loads is fine), then requires the rows, no empty state and no such error.
 */
const expectTranscript = async (page, errors, texts, what) => {
  const storeErrors = () => errors.entries.filter((e) => e.text.includes('[SessionStore]'));
  const state = await page.poll(`${what} to show its rows`, transcriptState(texts), (s) => s.missing.length === 0 || storeErrors().length > 0);
  expect(storeErrors().length === 0, `${what}: the SessionStore logged an error`);
  expect(!state.emptyState, `${what} shows the "${EMPTY_STATE}" empty state`);
  return state;
};

const [session, otherSession] = SESSIONS;

/** In-page snapshot of the Conversations list: each row's title and age, top to bottom. */
const conversationRows = `[...document.querySelectorAll('[data-testid="recent-conversations-list"] [data-testid="recent-conversation-row"]')]
  .map((row) => ({ title: row.innerText.split('\\n')[0].trim(), age: row.querySelector('time')?.textContent.trim() ?? null }))`;

/** Opens the drawer on the Conversations tab and waits for its rows, the first being `title`. */
const openConversations = async (page, title) => {
  await page.tap(MENU);
  await page.tap(dom.text('Conversations'));
  return page.poll(`the Conversations list led by "${title}"`, conversationRows, (rows) => rows[0]?.title === title);
};

export const STEPS = [
  {
    name: 'synthetic project is written',
    async run(ctx) {
      writeTranscripts(ctx.sandbox);
    },
  },
  {
    name: 'server starts in isolation',
    async run(ctx) {
      ctx.origin = await ctx.sandbox.startServer();
    },
  },
  {
    name: 'test user registers',
    async run(ctx) {
      await registerUser(ctx.origin);
    },
  },
  {
    name: 'headless chrome starts',
    async run(ctx) {
      ctx.cdpPort = await ctx.sandbox.startBrowser();
      ctx.phone = await ctx.openPage('phone');
    },
  },
  {
    name: LOGIN_STEP,
    async run({ phone, origin }) {
      await phone.navigate(`${origin}/`);
      await phone.poll('the login form', dom.shown(dom.css('#username')), Boolean);
      await phone.type(dom.css('#username'), LOGIN.username);
      await phone.type(dom.css('#password'), LOGIN.password);
      await phone.tap(dom.css('form button[type="submit"]'));
      await phone.poll('the app after login', dom.shown(MENU), Boolean);
      // On a phone the session list lives in a drawer.
      await phone.tap(MENU);
      await phone.poll('both sessions listed in the sidebar', `${dom.shown(dom.text(session.title))} && ${dom.shown(dom.text(otherSession.title))}`, Boolean);
    },
  },
  {
    name: 'open a session: its transcript renders',
    async run({ phone, errors }) {
      await phone.tap(dom.text(session.title));
      await expectTranscript(phone, errors, session.expect, `session "${session.title}"`);
    },
  },
  {
    // A fresh page load straight into a session, as a reload or a PWA resume does: the socket
    // opens (and its first frames arrive) while the session is already the one in view.
    name: 'reload: the session renders on a fresh load',
    async run({ phone, origin, errors }) {
      await phone.navigate(`${origin}/session/${session.id}`);
      await expectTranscript(phone, errors, session.expect, `session "${session.title}" after a reload`);
    },
  },
  {
    name: 'send: the user row appears, earlier rows stay',
    async run({ phone, errors }) {
      const before = await phone.eval(transcriptState([]));
      const text = `Smoke check ${Date.now()}: reply with OK.`;
      await phone.type(COMPOSER, text);
      await phone.poll('the send button to enable', `!(${SEND}).disabled`, Boolean);
      await phone.tap(SEND);
      // The sandbox has no Claude CLI and no credentials, so the run ends at once with an error
      // row after the user's row; a run that ends is what covers the client's error path too.
      const settled = (s) => s.missing.length === 0 && s.rows.length >= before.rows.length + 2;
      await phone.poll('the sent row and the run\'s error row', transcriptState([text]), settled, 30_000);
      await phone.poll('the composer to be idle again', `(${SEND}).dataset.state === 'send'`, Boolean);
      const after = await expectTranscript(phone, errors, [...session.expect, text], 'the transcript after the send');
      const lost = before.rows.filter((timestamp) => !after.rows.includes(timestamp));
      expect(lost.length === 0, `${lost.length} of ${before.rows.length} rows from before the send are gone`);
    },
  },
  {
    // The older session gets a turn (written to its transcript, as a running CLI does) while the
    // list is open: its row must move to the top with a fresh age, without a reload and after one.
    name: 'conversations: a session with a new turn moves to the top, live and after a reload',
    async run({ phone, origin, sandbox }) {
      await openConversations(phone, session.title);
      appendTurn(sandbox, otherSession, `Smoke activity ${Date.now()}`);
      const isFresh = (rows) => rows[0]?.title === otherSession.title && rows[0].age === '<1m';
      await phone.poll(`"${otherSession.title}" on top, active now`, conversationRows, isFresh);
      await phone.navigate(`${origin}/`);
      await phone.poll('the app after a reload', dom.shown(MENU), Boolean);
      const rows = await openConversations(phone, otherSession.title);
      expect(isFresh(rows), `after a reload the top row is ${JSON.stringify(rows[0])}`);
    },
  },
  {
    name: 'spanned 890x626: the session renders',
    async run(ctx) {
      const page = await ctx.openPage('spanned');
      await page.navigate(`${ctx.origin}/session/${session.id}`);
      await expectTranscript(page, ctx.errors, session.expect, `session "${session.title}" at 890x626`);
      await page.close();
    },
  },
];
