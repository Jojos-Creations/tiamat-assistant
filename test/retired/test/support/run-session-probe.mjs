// Run by electron (not node): the Assistant's run session against the person's, with real windows and one local server
// answering for several names (a.test, b.test, rot.test). Prints one PROBE_RESULT line.
import { app, BrowserWindow, session } from 'electron';
import http from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { lendBuilt } from './lent-library.mjs';

app.commandLine.appendSwitch('host-resolver-rules', 'MAP *.test 127.0.0.1');
app.commandLine.appendSwitch('no-proxy-server');
// Each run's window is closed before the next opens; that must not quit the app.
app.on('window-all-closed', () => {});
const [, , repoRoot] = process.argv.filter((a) => !a.startsWith('--'));
const load = (rel) => import(pathToFileURL(join(repoRoot, 'dist-electron', rel)).href);
await lendBuilt(join(repoRoot, 'dist-electron'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// What each name's server saw: the Cookie header of every request, in order.
const seen = { 'a.test': [], 'b.test': [], 'rot.test': [] };
// A site that issues a new session token on every use and stops accepting the old one.
let valid = 'T1';
let issued = 1;
const server = http.createServer((req, res) => {
  const host = (req.headers.host ?? '').split(':')[0];
  const cookie = req.headers.cookie ?? '';
  if (seen[host]) seen[host].push(cookie);
  res.setHeader('content-type', 'text/html');
  if (host === 'rot.test' && req.url === '/me') {
    const sid = /(?:^|; )sid=([^;]*)/.exec(cookie)?.[1];
    if (sid === valid) {
      valid = `T${++issued}`;
      res.setHeader('set-cookie', `sid=${valid}; Path=/; HttpOnly`);
      return res.end('<title>in</title>signed in');
    }
    return res.end('<title>out</title>signed out');
  }
  if (req.url === '/file') {
    res.setHeader('content-type', 'application/octet-stream');
    res.setHeader('content-disposition', 'attachment; filename="x.bin"');
    return res.end('bytes');
  }
  if (req.url === '/geo') return res.end('<title>geo</title>geo');
  res.setHeader('set-cookie', 'planted=by-site; Path=/');
  return res.end(`<title>${host}</title>${host}`);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const at = (host, path = '/') => `http://${host}:${port}${path}`;

const { WEB_PARTITION } = await load('electron/ui-session.js');
const { RUN_PARTITION, leaseRunSession } = await load('addons/assistant/main/electron/run-session.js');
const { runTargetDeps } = await load('addons/assistant/main/electron/run-target.js');
const windows = await load('addons/assistant/main/electron/actuation-windows.js');
const { loadUBlockOrigin } = { loadUBlockOrigin: async () => undefined };
(await load('addons/assistant/main/electron/run-session.js')).setRunBlockerLoader(loadUBlockOrigin);

const open = async (wc, url) => {
  await wc.loadURL(url).catch(() => {});
  return wc.executeJavaScript('document.body.innerText');
};
const cookiesOf = async (ses) => (await ses.cookies.get({})).map((c) => ({ name: c.name, value: c.value, domain: c.domain }));
const settle = async (check) => {
  for (let i = 0; i < 40; i++) {
    if (await check()) return true;
    await sleep(100);
  }
  return false;
};

app.whenReady().then(async () => {
  const person = session.fromPartition(WEB_PARTITION);
  const runSession = session.fromPartition(RUN_PARTITION);
  const result = { persistent: runSession.isPersistent() };
  const personSet = (host, name, value, httpOnly = false) => person.cookies.set({ url: at(host), name, value, httpOnly });
  await personSet('a.test', 'sid', 'person-a', true);
  await personSet('b.test', 'sid', 'person-b', true);
  await personSet('rot.test', 'sid', 'T1', true);

  // A cookie left in the run session from before is gone before the run's first page.
  await runSession.cookies.set({ url: at('a.test'), name: 'left', value: 'over' });
  const deps = runTargetDeps(windows, undefined);
  const opened = await deps.openTarget();
  const wc = opened.webContents;
  result.leftOverBeforeRun = (await cookiesOf(runSession)).length;
  result.driverOnRunSession = wc.session === runSession && wc.session !== person;

  // Signed out: the person's cookie for the site is not sent.
  seen['a.test'].length = 0;
  await open(wc, at('a.test', '/who'));
  result.signedOut = [...seen['a.test']];

  // With the site's logins: the cookie goes, and the other site's does not.
  await deps.useLogins(wc, at('a.test'));
  seen['a.test'].length = 0;
  seen['b.test'].length = 0;
  await open(wc, at('a.test', '/who'));
  await open(wc, at('b.test', '/who'));
  result.withLogins = { a: [...seen['a.test']], b: [...seen['b.test']] };

  // A guarded site: only the exact host's login reaches the run, through the target's own hand-off.
  await personSet('mail.g.test', 'gsid', 'mail-g');
  await personSet('script.g.test', 'gsid', 'script-g');
  await deps.useLogins(wc, at('mail.g.test'), new Set(['g.test']));
  result.guardedCopy = (await cookiesOf(runSession)).filter((c) => c.name === 'gsid').map((c) => `${c.domain}=${c.value}`).sort();

  // A permission a page asks for is refused, and a download it starts is cancelled.
  await open(wc, at('a.test', '/geo'));
  result.geolocation = await wc.executeJavaScript('new Promise((r) => navigator.geolocation.getCurrentPosition(() => r("granted"), (e) => r("denied " + e.code)))');
  let download = null;
  runSession.on('will-download', (e) => { download = { prevented: e.defaultPrevented }; });
  await wc.loadURL(at('a.test', '/file')).catch(() => {});
  await sleep(500);
  result.download = download;

  // When the run's window goes, the run session is empty, and the person's cookie is as it was.
  deps.destroy(wc);
  result.emptiedAfterRun = await settle(async () => (await cookiesOf(runSession)).length === 0);
  result.personAfter = (await cookiesOf(person)).filter((c) => c.name === 'sid').map((c) => `${c.domain}=${c.value}`).sort();
  result.personPlanted = (await cookiesOf(person)).some((c) => c.name === 'planted');

  // A site that rotates its token on use: what the run was given is used up, and the person's own cookie is not touched.
  const rot = await deps.openTarget();
  await deps.useLogins(rot.webContents, at('rot.test'));
  result.rotRun = await open(rot.webContents, at('rot.test', '/me'));
  deps.destroy(rot.webContents);
  await sleep(500);
  await settle(async () => (await cookiesOf(runSession)).length === 0);
  result.rotPersonCookie = (await cookiesOf(person)).filter((c) => c.domain === 'rot.test').map((c) => `${c.name}=${c.value}`);
  result.rotRunSessionAfter = (await cookiesOf(runSession)).length;

  // What the person's own session meets next on that site: the run used up the token it was given.
  const own = new BrowserWindow({ show: false, webPreferences: { partition: WEB_PARTITION } });
  result.rotPersonNext = await open(own.webContents, at('rot.test', '/me'));
  own.destroy();

  console.log(`PROBE_RESULT ${JSON.stringify(result)}`);
  app.exit(0);
}).catch((err) => {
  console.log(`PROBE_ERROR ${err?.stack ?? err}`);
  app.exit(1);
});
