// PACE on the owner's phone (Phase 6, Part 6b), in two real browsers, in Demo mode.
//
// One browser is the app window at the computer (`http://127.0.0.1:<port>`). The other is "the
// phone": a second Edge, 390 wide with touch, that is told to find the made-up name
// `pace-phone.example-net.ts.net` at 127.0.0.1. Between the phone and the app stands a small HTTPS
// forwarder that this file starts: it does what Tailscale Serve does to a request (keeps `Host`,
// replaces the forwarding headers, sends it on to the app's remote door), with a self-signed
// certificate the test makes for itself when it starts (`e2e/fixtures/testCertificate.ts`); no key is kept on disk.
//
// What this proves: the app's side of the whole path. A device at another, secure origin gets the
// pairing screen and nothing else; pairing works with the code from the computer's window; the app
// then runs at that origin (its cookie, its own token, the job stream, a review sitting, a code
// question left for the computer) and never asks for a 127.0.0.1 address; removing the device
// cuts it off. What it does not prove: anything about Tailscale itself (its network, its
// certificate, who can reach the address), a real phone's browser, its on-screen keyboard, its
// notch, the microphone, or adding the app to a home screen. Those need a real phone.
//
// No Tailscale command is run and none is read: the server is told what "Ask Tailscale" finds.
// Set PACE_PHONE_SHOTS to a folder to save screenshots as it goes.
import { mkdirSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer, type Server } from 'node:https';
import { join } from 'node:path';
import { chromium, expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { expectKeyboardReach, expectNamedControls, staticProblems } from './a11y';
import { testCertificate } from './fixtures/testCertificate';

const PORT = Number(process.env.PACE_E2E_PORT ?? 5399);
/** The app's remote door: two above its own port unless PACE_REMOTE_PORT says otherwise (apps/server/src/main.ts). */
const DOOR = PORT + 2;
const STANDIN_PORT = PORT + 3;
const NAME = 'pace-phone.example-net.ts.net';
const HOST = `${NAME}:${STANDIN_PORT}`;
const ADDRESS = `https://${HOST}`;
const SHOTS = process.env.PACE_PHONE_SHOTS;
const PROFILE = 'Phone Owner';
const DEVICE = 'Test phone';

test.describe.configure({ mode: 'serial' });

let standIn: Server;
let phoneBrowser: Browser;
let phoneContext: BrowserContext;
let phone: Page;
/** Every address the phone asked for, to show that none of them is the computer's own. */
const phoneAsked: string[] = [];
/** Every answer the phone was given before it was paired: address, status and body. */
const beforePairing: { url: string; status: number; body: string }[] = [];
let paired = false;

/** Stands in for Tailscale Serve: HTTPS in, plain HTTP on to the app's remote door, `Host` kept, forwarding headers replaced. */
function startStandIn(): Promise<Server> {
  const server = createServer(testCertificate(NAME), (req, res) => {
    const headers = { ...req.headers };
    for (const name of Object.keys(headers)) if (/^(x-forwarded-|forwarded$|tailscale-)/.test(name)) delete headers[name];
    headers['x-forwarded-host'] = req.headers.host ?? '';
    headers['x-forwarded-proto'] = 'https';
    headers['x-forwarded-for'] = '100.64.0.7';
    const upstream = httpRequest({ host: '127.0.0.1', port: DOOR, method: req.method, path: req.url, headers, agent: false }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
      // The app cut the connection (a removed device): the device's side is cut too.
      const cut = (): void => {
        if (!answer.complete) res.destroy();
      };
      answer.on('error', cut);
      answer.on('aborted', cut);
      answer.on('close', cut);
    });
    upstream.on('error', () => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    });
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });
  return new Promise((resolve) => server.listen(STANDIN_PORT, '127.0.0.1', () => resolve(server)));
}

test.beforeAll(async () => {
  standIn = await startStandIn();
  // Headless, like the rest of the suite. The one extra instruction: where the made-up name is.
  phoneBrowser = await chromium.launch({ channel: 'msedge', headless: true, args: [`--host-resolver-rules=MAP ${NAME} 127.0.0.1`] });
  phoneContext = await phoneBrowser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, ignoreHTTPSErrors: true, baseURL: ADDRESS });
  phone = await phoneContext.newPage();
  phone.on('request', (r) => phoneAsked.push(r.url()));
  phone.on('response', async (r) => {
    if (!paired) beforePairing.push({ url: r.url(), status: r.status(), body: await r.text().catch(() => '') });
  });
});

test.afterAll(async () => {
  await phoneBrowser?.close();
  await new Promise((resolve) => standIn?.close(resolve));
});

async function openAs(page: Page, name: string) {
  await page.goto('/');
  const picker = page.getByTestId('profile-picker');
  const welcome = page.getByRole('heading', { name: 'Welcome to PACE' });
  await expect(picker.or(welcome)).toBeVisible({ timeout: 30_000 });
  if (await welcome.isVisible()) {
    if ((await page.getByTestId('toggle-demo').textContent())?.includes('Use Demo mode')) await page.getByTestId('toggle-demo').click();
    await expect(page.getByText('Demo mode is on')).toBeVisible();
  } else if (await picker.getByRole('button', { name, exact: true }).count()) {
    await picker.getByRole('button', { name, exact: true }).click();
    await expect(page.getByRole('heading', { name: `Hello, ${name}` })).toBeVisible();
    return;
  } else {
    await page.getByRole('button', { name: 'Add a profile' }).click();
  }
  await page.getByPlaceholder('What should the app call you?').fill(name);
  await page.getByRole('button', { name: 'Create profile' }).click();
  await expect(page.getByRole('heading', { name: `Hello, ${name}` })).toBeVisible();
}

/** Calls the app's own API from inside a page, as the profile that window is using. */
async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ([m, p, b]) => {
      const session = await (await fetch('/api/session', { headers: { 'x-pace-launch-proof': localStorage.getItem('pace.launch') ?? '' } })).json();
      const headers: Record<string, string> = { 'x-pace-token': session.token, 'x-pace-profile': localStorage.getItem('pace.profile') ?? '' };
      if (b !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(p as string, { method: m as string, headers, body: b === undefined ? undefined : JSON.stringify(b) });
      return res.json();
    },
    [method, path, body] as const,
  ) as Promise<T>;
}

const SIZES = [
  [1360, 900, 'light'],
  [1360, 900, 'dark'],
  [390, 844, 'light'],
  [390, 844, 'dark'],
] as const;

/** What a machine can decide about one screen. At the computer: both widths, both schemes. On the phone: its own width, both schemes. */
/**
 * `decorated`: the card on Today that holds the reviews has a picture drawn partly outside its own clipped edge, for
 * looks. Three of the checks read that as a spill; whether the page itself spills is checked for every screen below.
 */
async function checkScreen(page: Page, root: Locator, what: string, name: string, sizes: readonly (readonly [number, number, 'light' | 'dark'])[] = SIZES, decorated = false) {
  const skipped = decorated ? /state description|text description of the state|text alternative|svg is neither|wider than its column|sticks out/ : /state description|text description of the state|text alternative/;
  for (const [width, height, scheme] of sizes) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(350);
    const where = `${what} at ${width} ${scheme}`;
    // Not a widget: the checks that ask for a widget's state in words do not apply.
    expect((await staticProblems(root)).filter((p) => !skipped.test(p)), where).toEqual([]);
    await expectNamedControls(root, where);
    await expectKeyboardReach(page, root, where);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${where}: the page does not scroll sideways`).toBeLessThanOrEqual(1);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: join(SHOTS, `${name}-${width}-${scheme}.jpg`), type: 'jpeg', quality: 82, fullPage: true });
    }
  }
  await page.setViewportSize({ width: sizes[0]![0], height: sizes[0]![1] });
  await page.emulateMedia({ colorScheme: 'light' });
}
const PHONE_SIZES = [
  [390, 844, 'light'],
  [390, 844, 'dark'],
] as const;

interface StepLike {
  type: string;
  phase?: string;
  attempts?: unknown[];
  text?: string | null;
  canContinue?: boolean;
  problem?: { stem: string } | null;
  exercise?: { id: string; type: string; prompt_md: string; code?: { language: string } };
}
interface PlayLike {
  view: { completed: boolean; steps: StepLike[] } | null;
  error?: string;
}
const FULL = 'It holds because the same rate applies to every hundred in the number.';
const percent = (stem: string): string => {
  const m = /(\d+(?:\.\d+)?)% of (\d+(?:\.\d+)?)/.exec(stem);
  return m ? String((Number(m[1]) * Number(m[2])) / 100) : '0';
};

/** Takes a lesson's steps over the API, the way a learner who knows the material would, until `stop` or the end. */
async function advance(page: Page, lessonId: string, stop: (step: StepLike) => boolean = () => false): Promise<PlayLike> {
  let dto = await api<PlayLike>(page, 'POST', `/api/lessons/${lessonId}/start`, {});
  for (let i = 0; i < 300 && dto.view && !dto.view.completed; i++) {
    const step = dto.view.steps.at(-1)!;
    if (stop(step)) break;
    let action: Record<string, unknown>;
    if (step.type === 'read' || step.type === 'explain') action = { type: 'continue' };
    else if (step.type === 'predict') action = step.attempts?.length ? { type: 'continue' } : { type: 'commit', text: 'a first guess' };
    else if (step.type === 'self_explain' || step.type === 'analogy') action = step.text === null ? { type: 'commit', text: FULL } : { type: 'continue' };
    else if (step.type === 'exercise') action = step.canContinue ? { type: 'continue' } : { type: 'tell' };
    else if (step.type === 'ladder') action = step.canContinue ? { type: 'continue' } : step.problem ? { type: 'ladder_answer', text: percent(step.problem.stem) } : { type: 'ladder_step', text: 'a guess' };
    else if (step.phase === 'graded') action = { type: 'continue' };
    else if (step.phase === 'confidence') action = { type: 'confidence', value: 70 };
    else if (step.phase === 'grading') action = { type: 'regrade' };
    else if (step.exercise?.code) action = { type: 'answer', response: { type: step.exercise.type, code: '', run: null } };
    else if (step.exercise?.type === 'worked_problem') action = { type: 'answer', response: { type: 'worked_problem', text: 'ten percent first, then build up', final: percent(step.exercise.prompt_md) } };
    else action = { type: 'answer', response: { type: step.exercise?.type ?? 'free_recall', text: FULL } };
    dto = await api<PlayLike>(page, 'POST', `/api/lessons/${lessonId}/act`, { action });
    if (dto.error) throw new Error(dto.error);
  }
  return dto;
}

/** At the computer: a new course, with its outline approved. Returns the skill's id once its first lesson is ready. */
async function course(page: Page, name: string): Promise<{ skillId: string; lessonId: string }> {
  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByTestId('new-skill').click();
  await page.getByTestId('new-skill-form').getByLabel('What do you want to learn?').fill(name);
  await page.getByTestId('new-skill-form').getByRole('button', { name: 'Check and plan this' }).click();
  await page.getByTestId('confirm-scope').click({ timeout: 20_000 });
  await page.getByTestId('approve-outline').click({ timeout: 20_000 });
  const skillId = new URL(page.url()).pathname.split('/').pop()!;
  // A lesson that holds code is published only once this window has run that code in its sandbox.
  await expect.poll(async () => (await api<{ lessons: { id: string; status: string }[] }>(page, 'GET', `/api/skills/${skillId}`)).lessons[0]?.status, { timeout: 120_000 }).toBe('ready');
  const skill = await api<{ lessons: { id: string }[] }>(page, 'GET', `/api/skills/${skillId}`);
  return { skillId, lessonId: skill.lessons[0]!.id };
}

const openDevices = async (page: Page): Promise<Locator> => {
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'Other devices', exact: true }).click();
  const root = page.getByTestId('other-devices');
  await expect(root).toBeVisible();
  return root;
};

test('it is off until the owner turns it on; the page says what it protects and shows the command without running it', async ({ page }) => {
  await openAs(page, PROFILE);
  // The suite has used much of the day's allowance of AI calls by now (counted in Demo mode too).
  const engine = await api<{ config: Record<string, unknown> }>(page, 'GET', '/api/engine');
  await api(page, 'PUT', '/api/engine/config', { ...engine.config, dailyCallCap: 5000 });

  const root = await openDevices(page);
  await expect(root).toContainText('Off');
  await expect(root.getByTestId('remote-on')).toBeVisible();
  // Off: the remote door is not even listening, and the stand-in has nothing to forward to.
  const closed = await phone.goto('/').catch((e: Error) => e);
  expect(closed instanceof Error ? 502 : closed?.status()).toBe(502);

  // The honest words: who can reach it, what a paired device can open, where things stay, and never Funnel.
  const honest = root.getByTestId('remote-honest');
  await expect(honest).toContainText('Devices on your Tailscale network can reach a pairing screen and nothing else');
  await expect(honest).toContainText('Every profile on this copy of PACE. Profiles have no PINs');
  await expect(honest).toContainText('still stored on this computer and nowhere else');
  await expect(honest).toContainText('Never use Tailscale Funnel for this');
  await checkScreen(page, root, 'Other devices, off', 'devices-off');

  await root.getByTestId('remote-on').click();
  await expect(root).toContainText(`listening on this computer’s port ${DOOR}`);
  // Tailscale could not be asked: the page says so, and says how to choose a port by hand without replacing anything.
  await expect(root).toContainText('PACE could not ask Tailscale what it publishes');
  await expect(root.getByTestId('serve-command')).toHaveText(`tailscale serve --bg --https=PORT http://127.0.0.1:${DOOR}`);
  // With nothing known about the ports, the command that takes it away names no port either: it would remove whatever is there.
  await expect(root.getByTestId('serve-off-command')).toHaveText('tailscale serve --https=PORT off');

  // Two of the three ports are taken by other things: the command is for the free one, and the others are left alone.
  await api(page, 'POST', '/api/test/serve-status', {
    json: { TCP: { '443': { HTTPS: true }, '8443': { HTTPS: true } }, Web: { 'other.example-net.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8719' } } }, 'other.example-net.ts.net:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:4317' } } } } },
  });
  await root.getByTestId('look-tailscale').click();
  await expect(root.getByTestId('serve-command')).toHaveText(`tailscale serve --bg --https=10000 http://127.0.0.1:${DOOR}`);
  await expect(root).toContainText('Ports 443 and 8443 are already used by other things you publish with Tailscale. This command does not touch them.');
  await expect(root.getByTestId('serve-off-command')).toHaveText('tailscale serve --https=10000 off');
  await expect(root).toContainText('Looking only reads what Tailscale publishes. It changes nothing.');
  await checkScreen(page, root, 'Other devices, the command', 'devices-command');

  // A wrong address is refused, in words.
  await root.getByTestId('remote-address').fill('http://192.168.1.20:5317');
  await root.getByTestId('save-address').click();
  await expect(root).toContainText('The address must start with https://');
  // An address saved on a port that something else is using (a slip of the hand) changes no command on the page:
  // "take it away" still names the free port only, never the port of the other thing.
  await root.getByTestId('remote-address').fill('https://other.example-net.ts.net');
  await root.getByTestId('save-address').click();
  await expect(root.getByTestId('remote-address')).toHaveValue('https://other.example-net.ts.net');
  await expect(root.getByTestId('serve-off-command')).toHaveCount(1);
  await expect(root.getByTestId('serve-off-command')).toHaveText('tailscale serve --https=10000 off');

  // The owner has run the command: the look finds the address, and the owner chooses to use it.
  await api(page, 'POST', '/api/test/serve-status', { json: { TCP: { [String(STANDIN_PORT)]: { HTTPS: true } }, Web: { [HOST]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${DOOR}` } } } } } });
  await root.getByTestId('look-tailscale').click();
  await expect(root.getByTestId('found-address')).toHaveText(ADDRESS);
  await root.getByTestId('use-address').click();
  await expect(root.getByTestId('remote-address')).toHaveValue(ADDRESS);
  await expect(root.getByTestId('no-devices')).toBeVisible();
});

test('an unpaired phone gets a pairing screen and nothing else; the code from the computer pairs it, once', async ({ page }) => {
  await openAs(page, PROFILE);
  const root = await openDevices(page);

  // The phone opens the address, and a page deep inside the app: both are the pairing screen.
  for (const path of ['/', '/settings/devices']) {
    await phone.goto(path);
    await expect(phone.getByRole('heading', { name: 'Pair this device' })).toBeVisible();
  }
  await expect(phone.locator('#root')).toHaveCount(0);
  await checkScreen(phone, phone.locator('main'), 'The pairing screen', 'pair-screen', PHONE_SIZES);
  // It asks the app for nothing it may not have, and what it does ask is refused.
  const refused = await phone.evaluate(async () => {
    const out: Record<string, number> = {};
    for (const path of ['/api/session', '/api/profiles', '/api/remote', '/api/remote/code', '/api/jobs/stream']) out[path] = (await fetch(path)).status;
    return out;
  });
  expect(refused).toEqual({ '/api/session': 401, '/api/profiles': 401, '/api/remote': 401, '/api/remote/code': 401, '/api/jobs/stream': 401 });

  // A code is shown at the computer, for a named device.
  await root.getByTestId('device-name').fill(DEVICE);
  await root.getByTestId('show-code').click();
  const live = root.getByTestId('pairing-live');
  await expect(live.getByTestId('pair-address')).toHaveText(ADDRESS);
  const code = (await live.getByTestId('pairing-code').innerText()).replace(/\D/g, '');
  expect(code).toMatch(/^\d{8}$/);
  await checkScreen(page, root, 'Other devices, a code showing', 'devices-code');

  // A wrong code on the phone: refused in words, and counted at the computer.
  const wrong = code === '00000000' ? '11111111' : '00000000';
  await phone.getByLabel('Pairing code').fill(wrong);
  await phone.getByRole('button', { name: 'Pair this device' }).click();
  await expect(phone.getByRole('status')).toContainText('That code did not work');
  await expect(live).toContainText('4 wrong tries left');

  // Everything the phone has been sent so far: the pairing screen's own few files and refusals. No app, no token, no code.
  // (While the setting was off the stand-in had nothing to forward to: those 502s are its own, not the app's.)
  const before = beforePairing.filter((r) => r.url.startsWith(ADDRESS) && r.status !== 502);
  expect(before.length).toBeGreaterThan(5);
  for (const r of before) {
    const path = new URL(r.url).pathname;
    const pairingFile = ['/pair/pair.js', '/pair/pair.css', '/manifest.webmanifest', '/icon-192.png', '/apple-touch-icon.png'].includes(path);
    if (!path.startsWith('/api/') && !pairingFile) expect(r.body, r.url).toContain('<title>Pair this device with PACE</title>');
    expect(r.body, r.url).not.toContain(code);
    expect(r.body, r.url).not.toContain('"token"');
    expect(r.body, r.url).not.toContain('id="root"');
  }
  expect(before.some((r) => /\/assets\//.test(r.url))).toBe(false);

  // The right code: the phone is let in, and lands in the app itself.
  await phone.getByLabel('Pairing code').fill(code);
  paired = true;
  await phone.getByRole('button', { name: 'Pair this device' }).click();
  await expect(phone.getByTestId('profile-picker')).toBeVisible({ timeout: 30_000 });
  await phone.getByTestId('profile-picker').getByRole('button', { name: PROFILE, exact: true }).click();
  await expect(phone.getByRole('heading', { name: `Hello, ${PROFILE}` })).toBeVisible();

  // The computer's window says so by itself, and the code is gone.
  await expect(root.getByTestId('paired-device-name')).toHaveText(DEVICE, { timeout: 10_000 });
  await expect(root.getByTestId('pairing-live')).toHaveCount(0);
  await expect(root).toContainText('That code was used: the device is paired.');
  await checkScreen(page, root, 'Other devices, a device paired', 'devices-paired');

  // The phone holds a cookie scripts cannot read, a token that is not the computer's, and no sandbox address.
  const mine = await api<{ token: string }>(page, 'GET', '/api/session');
  const theirs = await api<{ token: string; remote?: boolean; sandboxOrigin: string | null; deviceName?: string }>(phone, 'GET', '/api/session');
  expect(theirs).toMatchObject({ remote: true, sandboxOrigin: null, deviceName: DEVICE });
  expect(theirs.token).not.toBe(mine.token);
  expect(await phone.evaluate(() => document.cookie)).toBe('');
  const cookie = (await phoneContext.cookies(ADDRESS)).find((c) => c.name === '__Host-pace-device')!;
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Strict', path: '/', domain: NAME });
  // The computer's token is worth nothing through the remote address.
  expect(await phone.evaluate(async (token) => (await fetch('/api/profiles', { headers: { 'x-pace-token': token } })).status, mine.token)).toBe(401);

  // On the phone the same tab says which device this is, and offers nothing that belongs to the computer.
  await phone.getByRole('link', { name: 'Settings', exact: true }).click();
  await phone.getByRole('link', { name: 'Other devices', exact: true }).click();
  const self = phone.getByTestId('this-device');
  await expect(self.getByTestId('this-device-name')).toHaveText(DEVICE);
  await expect(phone.getByTestId('show-code')).toHaveCount(0);
  await expect(phone.getByTestId('remote-off')).toHaveCount(0);
  await checkScreen(phone, self, 'This device, on the phone', 'phone-this-device', PHONE_SIZES);
  // It can be added to the home screen: a manifest that opens it without browser bars, and its icons.
  const manifest = await phone.evaluate(async () => (await fetch(document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!.href)).json());
  expect(manifest).toMatchObject({ display: 'standalone', start_url: '/', scope: '/' });
  expect(manifest.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);
  for (const icon of ['/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png']) {
    expect(await phone.evaluate(async (src) => (await fetch(src)).headers.get('content-type'), icon), icon).toBe('image/png');
  }
  expect(await phone.evaluate(() => navigator.serviceWorker?.getRegistrations().then((r) => r.length))).toBe(0);
  expect(await phone.evaluate(() => window.isSecureContext)).toBe(true);

  // A link to a page of the app, followed from somewhere else. The browser holds the device's cookie back on that
  // first request, so what comes is the pairing screen; it asks from its own origin, learns the device is paired,
  // and opens the app at the page the link was for.
  await phone.goto(`data:text/html,<a id="go" href="${ADDRESS}/skills">A link to PACE</a>`);
  // Its text is read as it arrives: the pairing screen moves on by itself, and the page's text goes with it.
  const first = phone.waitForResponse((r) => r.url() === `${ADDRESS}/skills`).then((r) => r.text());
  await phone.click('#go');
  expect(await first).toContain('<title>Pair this device with PACE</title>');
  await expect(phone.getByRole('link', { name: 'Skills', exact: true })).toBeVisible({ timeout: 20_000 });
  expect(new URL(phone.url()).pathname).toBe('/skills');
  await expect(phone.getByRole('heading', { name: 'Pair this device' })).toHaveCount(0);
});

test('a review sitting on the phone, start to finish, through the remote address', async ({ page }) => {
  await openAs(page, PROFILE);
  // At the computer: a course, its first lesson taken, and three days gone by, so reviews are due.
  const { lessonId } = await course(page, 'Decimals and rounding');
  expect((await advance(page, lessonId)).view?.completed).toBe(true);
  await api(page, 'POST', '/api/test/clock', { advanceDays: 3.01 });

  // On the phone: Today, at its own width.
  await phone.goto('/');
  await expect(phone.getByRole('heading', { name: `Hello, ${PROFILE}` })).toBeVisible({ timeout: 30_000 });
  await expect(phone.getByTestId('today-reviews')).toContainText('reviews are ready');
  await checkScreen(phone, phone.getByTestId('today-reviews'), 'Today, on the phone', 'phone-today', PHONE_SIZES, true);
  await phone.getByTestId('start-reviews').click();

  // The sitting: recall, how sure, the result, the next one, to the end.
  const item = phone.getByTestId('review-item');
  await expect(item).toContainText('From memory');
  await checkScreen(phone, item, 'A review question, on the phone', 'phone-review', PHONE_SIZES);
  for (let i = 0; i < 12; i++) {
    if (!(await phone.getByTestId('review-position').count())) break;
    await phone.getByLabel('Your answer').fill(FULL);
    await phone.getByTestId('submit-review').click();
    await expect(phone.getByTestId('review-confidence')).toBeVisible();
    await phone.getByRole('button', { name: 'Pretty sure' }).click();
    await expect(phone.getByTestId('review-result')).toBeVisible({ timeout: 20_000 });
    if (i === 0) await checkScreen(phone, phone.getByTestId('review-result'), 'A review result, on the phone', 'phone-review-result', PHONE_SIZES);
    await phone.getByTestId('review-continue').click();
    await expect(phone.getByTestId('review-result')).toHaveCount(0);
  }
  await expect(phone.getByTestId('review-position')).toHaveCount(0);
  // Back on Today there is nothing left to review.
  await phone.goto('/');
  await expect(phone.getByTestId('start-reviews')).toHaveCount(0);

  // Everything the phone asked for, it asked of the remote address: the app, its data, the job stream. Nothing of 127.0.0.1.
  const elsewhere = phoneAsked.filter((url) => !url.startsWith(`${ADDRESS}/`) && !/^(data|blob):/.test(url));
  expect(elsewhere).toEqual([]);
  expect(phoneAsked.some((url) => url === `${ADDRESS}/api/jobs/stream`)).toBe(true);
  expect(phoneAsked.some((url) => /\/api\/reviews\/[^/]+\/act$/.test(url))).toBe(true);
});

test('a code question on the phone is left for the computer, and that is not counted', async ({ page }) => {
  await openAs(page, PROFILE);
  const { lessonId } = await course(page, 'Python programming');
  // Up to the first code question, at the computer.
  const at = await advance(page, lessonId, (step) => step.type === 'exercise' && !!step.exercise?.code);
  expect(at.view?.steps.at(-1)?.exercise?.code).toBeTruthy();

  // The same lesson on the phone: no editor and no runner. The question says where it is done.
  await phone.goto(`/lessons/${lessonId}`);
  const step = phone.locator('[aria-current="step"]');
  const panel = step.getByTestId('code-at-computer');
  await expect(panel).toContainText('This one is done at the computer');
  await expect(panel).toContainText('Nothing here counts against you.');
  await expect(step.getByTestId('code-editor')).toHaveCount(0);
  await expect(step.getByTestId('run-code')).toHaveCount(0);
  await expect(phone.getByTestId('code-sandbox')).toHaveCount(0);
  await checkScreen(phone, step, 'A code question, on the phone', 'phone-code', PHONE_SIZES);

  await panel.getByTestId('code-later').click();
  await expect(step.getByTestId('attempt-result')).toContainText('Left for the computer');
  await expect(step.getByTestId('attempt-result')).toContainText('it does not count against you');
  await expect(step.getByTestId('attempt-result')).not.toContainText('Not quite');
  await expect(step.getByTestId('code-later')).toHaveCount(0);
  // It can be passed over.
  await expect(step.getByRole('button', { name: 'Move on' })).toBeVisible();
  // The phone never claims the queue that runs lesson code, and no frame was ever asked for.
  expect(phoneAsked.some((url) => url.includes('/api/code-checks/'))).toBe(false);
  expect(phoneAsked.some((url) => url.includes('runner.html'))).toBe(false);
  // At the computer the same question is still open, with its editor.
  await page.goto(`/lessons/${lessonId}`);
  await expect(page.locator('[aria-current="step"]').getByTestId('code-answer')).toBeVisible({ timeout: 30_000 });
});

test('removing the device at the computer cuts the phone off at once; turning the setting off closes the door', async ({ page }) => {
  await openAs(page, PROFILE);
  const root = await openDevices(page);
  await phone.goto('/');
  await expect(phone.getByRole('heading', { name: `Hello, ${PROFILE}` })).toBeVisible({ timeout: 30_000 });

  await root.getByTestId('remove-device').click();
  await root.getByTestId('confirm-remove-device').click();
  await expect(root.getByTestId('no-devices')).toBeVisible();

  // The phone's next step inside the app is refused: it finds it is no longer paired, and is put on the pairing screen.
  // (A device that is in the middle of being sent something, a lesson being written or the tutor's reply, is cut at
  // once without a tap: apps/server/src/remote.door.test.ts shows that over real sockets. A device sitting on a quiet
  // page finds out at its next request, or at the app's own once-a-minute heartbeat.)
  await phone.getByRole('link', { name: 'Settings', exact: true }).click();
  await phone.getByRole('link', { name: 'Other devices', exact: true }).click();
  await expect(phone.getByRole('heading', { name: 'Pair this device' })).toBeVisible({ timeout: 20_000 });
  expect(await phone.evaluate(async () => (await fetch('/api/profiles')).status)).toBe(401);
  // Its old cookie is still in its browser, and is worth nothing.
  expect((await phoneContext.cookies(ADDRESS)).some((c) => c.name === '__Host-pace-device')).toBe(true);
  await phone.goto('/settings/devices');
  await expect(phone.getByRole('heading', { name: 'Pair this device' })).toBeVisible();

  // Off again: the door closes, and the address answers nothing at all. The rest of the suite runs as it always has.
  await root.getByTestId('remote-off').click();
  await root.getByTestId('confirm-remote-off').click();
  await expect(root.getByTestId('remote-on')).toBeVisible();
  await expect
    .poll(async () => {
      const res = await phone.goto('/').catch((e: Error) => e);
      return res instanceof Error ? 502 : res?.status();
    })
    .toBe(502);
});
