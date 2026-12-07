// Run by electron (not node): a hidden window stands in for the person's phone panel, the built app opens its desktop
// driver, and the probe prints what the driver is, how the panel follows it and what the panel is pointed at.
import { app, BrowserWindow } from 'electron';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { lendBuilt } from './lent-library.mjs';

const [, , repoRoot] = process.argv.filter((a) => !a.startsWith('--'));
await lendBuilt(join(repoRoot, 'dist-electron'));
const { openDesktopDriver } = await import(pathToFileURL(join(repoRoot, 'dist-electron/addons/assistant/main/electron/actuate.js')).href);
const { followPhone, revealInPhone } = await import(pathToFileURL(join(repoRoot, 'dist-electron/addons/assistant/main/electron/phone-follow.js')).href);

const page = (title, body) => `<!doctype html><title>${title}</title><body style="margin:0">${body}</body>`;
const server = createServer((req, res) => {
  res.setHeader('content-type', 'text/html');
  res.setHeader('set-cookie', 'probe=shared; Path=/');
  if (req.url === '/b') res.end(page('b', '<h1>b</h1><div style="height:3000px"></div><button id="deep">Pricing</button><div style="height:3000px"></div>'));
  else res.end(page('a', '<h1>a</h1>'));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const phone = new BrowserWindow({ show: false, useContentSize: true, width: 390, height: 700, webPreferences: { partition: 'persist:phone-probe', sandbox: true, contextIsolation: true } });
  await phone.webContents.loadURL(`${base}/a`);
  const driver = await openDesktopDriver(phone.webContents);
  const stop = followPhone(driver, phone.webContents);
  await driver.loadURL(`${base}/a`);
  const identity = await driver.executeJavaScript('({ w: innerWidth, h: innerHeight, ua: navigator.userAgent, mobile: navigator.userAgentData && navigator.userAgentData.mobile, cookie: document.cookie })');
  const driverWindow = BrowserWindow.fromWebContents(driver);
  const visibleAnywhere = BrowserWindow.getAllWindows().some((w) => w.isVisible());

  await driver.loadURL(`${base}/b`);
  await sleep(500);
  const phoneUrlAfterFollow = phone.webContents.getURL();
  const hit = await revealInPhone(phone.webContents, 'Pricing');
  const scrollY = await phone.webContents.executeJavaScript('scrollY');
  const outline = await phone.webContents.executeJavaScript('document.getElementById("deep").style.outline');
  const miss = await revealInPhone(phone.webContents, 'No such thing');

  // A page the person opens in the panel reaches the driver.
  await phone.webContents.loadURL(`${base}/a`);
  await sleep(500);
  const driverUrlAfterPhone = driver.getURL();
  stop();
  driverWindow.destroy();
  console.log(`PROBE_RESULT ${JSON.stringify({ base, identity, visibleAnywhere, phoneUrlAfterFollow, hit, scrollY, outline, miss, driverUrlAfterPhone, phoneDestroyed: phone.isDestroyed() })}`);
  server.close();
  app.exit(0);
});
