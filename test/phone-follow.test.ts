/** addons/assistant/main/electron/phone-follow.ts: the phone panel follows the hidden driver's pages, and a page opened in the panel reaches the driver. */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { followPhone, revealInPhone, type FollowGate } from '../main/electron/phone-follow.js';

/** A WebContents stand-in: `loadURL` records the load and settles when the test says the load is over. */
class FakeContents extends EventEmitter {
  loads: string[] = [];
  private current: string;
  private settlers: Array<() => void> = [];
  destroyed = false;
  loading = false;
  scriptResults: unknown[] = [];
  scripts: string[] = [];
  constructor(readonly id: number, url = 'about:blank') {
    super();
    this.current = url;
  }
  getURL() {
    return this.current;
  }
  isDestroyed() {
    return this.destroyed;
  }
  isLoading() {
    return this.loading;
  }
  loadURL(url: string): Promise<void> {
    this.loads.push(url);
    return new Promise((resolve) => this.settlers.push(resolve));
  }
  /** The page committed (as a redirect or the end of a load would). */
  navigate(url: string, event = 'did-navigate', ...rest: unknown[]) {
    this.current = url;
    this.emit(event, {}, url, ...rest);
  }
  finishLoads() {
    for (const s of this.settlers.splice(0)) s();
  }
  mainFrame = { executeJavaScript: async (script: string) => {
    this.scripts.push(script);
    return this.scriptResults.shift();
  } };
}
const as = <T>(c: FakeContents) => c as unknown as T;
const tick = () => new Promise((r) => setImmediate(r));

test('the panel loads the page the driver navigated to, once', () => {
  const driver = new FakeContents(1);
  const phone = new FakeContents(2, 'https://a.test/');
  followPhone(as(driver), as(phone));
  driver.navigate('https://a.test/menu');
  assert.deepEqual(phone.loads, ['https://a.test/menu']);
  driver.navigate('https://a.test/menu#x', 'did-navigate-in-page', true);
  assert.deepEqual(phone.loads, ['https://a.test/menu', 'https://a.test/menu#x']);
});

test('a page the panel is already on, a subframe, and a non-web url do not load', () => {
  const driver = new FakeContents(1);
  const phone = new FakeContents(2, 'https://a.test/');
  followPhone(as(driver), as(phone));
  driver.navigate('https://a.test/');
  driver.navigate('https://a.test/frame', 'did-navigate-in-page', false);
  driver.navigate('about:blank');
  assert.deepEqual(phone.loads, []);
});

test('the navigations a followed load causes (redirects included) do not bounce back into the driver', async () => {
  const driver = new FakeContents(1, 'https://a.test/');
  const phone = new FakeContents(2, 'https://a.test/');
  followPhone(as(driver), as(phone));
  driver.navigate('https://a.test/next');
  phone.navigate('https://m.a.test/next');
  assert.deepEqual(driver.loads, [], 'the panel\'s mobile redirect is not a person opening a page');
  phone.finishLoads();
  await tick();
  phone.navigate('https://a.test/typed');
  assert.deepEqual(driver.loads, ['https://a.test/typed'], 'after the load, the panel\'s navigations are the person\'s');
});

test('a page the person opens in the panel is loaded in the driver, and does not bounce back', async () => {
  const driver = new FakeContents(1, 'https://a.test/');
  const phone = new FakeContents(2, 'https://a.test/');
  followPhone(as(driver), as(phone));
  phone.navigate('https://a.test/clicked');
  assert.deepEqual(driver.loads, ['https://a.test/clicked']);
  driver.navigate('https://a.test/clicked');
  driver.navigate('https://a.test/clicked-redirect');
  assert.deepEqual(phone.loads, [], 'the driver\'s load of the person\'s page is not the Assistant\'s');
  driver.finishLoads();
  await tick();
  driver.navigate('https://a.test/assistant');
  assert.deepEqual(phone.loads, ['https://a.test/assistant']);
});

test('the reload gate is told before the panel is loaded for the run', () => {
  const driver = new FakeContents(1);
  const phone = new FakeContents(2);
  const marked: number[] = [];
  followPhone(as(driver), as(phone), { beforePhoneLoad: (p) => marked.push(p.id) });
  driver.navigate('https://a.test/x');
  assert.deepEqual(marked, [2]);
});

test('stopping the follow detaches both sides; a destroyed panel is left alone', () => {
  const driver = new FakeContents(1);
  const phone = new FakeContents(2);
  const stop = followPhone(as(driver), as(phone));
  stop();
  driver.navigate('https://a.test/x');
  phone.navigate('https://a.test/y');
  assert.deepEqual([phone.loads, driver.loads], [[], []]);
  assert.equal(driver.listenerCount('did-navigate'), 0);

  const driver2 = new FakeContents(3);
  const phone2 = new FakeContents(4);
  followPhone(as(driver2), as(phone2));
  phone2.destroyed = true;
  driver2.navigate('https://a.test/x');
  assert.deepEqual(phone2.loads, []);
});

test('revealInPhone reports whether the page had a match, and looks once more for a page that renders late', async () => {
  const phone = new FakeContents(2);
  phone.scriptResults = [true];
  assert.equal(await revealInPhone(as(phone), 'Menu'), true);
  assert.match(phone.scripts[0]!, /"Menu"/);

  const late = new FakeContents(3);
  late.scriptResults = [false, true];
  assert.equal(await revealInPhone(as(late), 'Menu'), true);
  assert.equal(late.scripts.length, 2);

  const miss = new FakeContents(4);
  miss.scriptResults = [false, false];
  assert.equal(await revealInPhone(as(miss), 'Menu'), false);
});

test('revealInPhone waits for a loading panel to stop', async () => {
  const phone = new FakeContents(2);
  phone.loading = true;
  phone.scriptResults = [true];
  const done = revealInPhone(as(phone), 'Menu');
  await tick();
  assert.equal(phone.scripts.length, 0, 'nothing runs in a page that is still loading');
  phone.loading = false;
  phone.emit('did-stop-loading');
  assert.equal(await done, true);
  assert.equal(phone.scripts.length, 1);
});

test('with a gate, a driver page reaches the panel only when the gate allows it, and the gate can push an accepted page later', () => {
  const driver = new FakeContents(1, 'https://a.test/');
  const phone = new FakeContents(2, 'https://a.test/');
  const allowed = new Set<string>();
  const gate: FollowGate = { mayShow: (url) => allowed.has(url), panelMoved: () => true };
  followPhone(as(driver), as(phone), {}, gate);
  driver.navigate('https://evil.test/landing');
  assert.deepEqual(phone.loads, [], 'a page the run has not accepted is never loaded into the person\'s signed-in panel');
  allowed.add('https://a.test/menu');
  driver.navigate('https://a.test/menu');
  assert.deepEqual(phone.loads, ['https://a.test/menu'], 'control: an accepted page goes');
  gate.show!('https://a.test/later');
  assert.deepEqual(phone.loads, ['https://a.test/menu', 'https://a.test/later'], 'the run can show a page once it has judged it');
  phone.current = 'https://a.test/later';
  gate.show!('https://a.test/later');
  assert.equal(phone.loads.length, 2, 'a page the panel is already on is not loaded again');
});

test('with a gate, a move in the panel reaches the driver only when the gate lets it, and is told whether the app\'s controls made it', () => {
  const driver = new FakeContents(1, 'https://a.test/');
  const phone = new FakeContents(2, 'https://a.test/');
  const asked: [string, boolean][] = [];
  const gate: FollowGate = { mayShow: () => true, panelMoved: (url, byApp) => (asked.push([url, byApp]), !url.includes('evil')) };
  let app = false;
  followPhone(as(driver), as(phone), { isAppMove: () => app }, gate);
  phone.navigate('https://evil.test/by-itself');
  assert.deepEqual(driver.loads, [], 'the driver does not follow a panel the gate holds back');
  app = true;
  phone.navigate('https://a.test/typed');
  assert.deepEqual(driver.loads, ['https://a.test/typed']);
  assert.deepEqual(asked, [['https://evil.test/by-itself', false], ['https://a.test/typed', true]]);

  const stop = followPhone(as(new FakeContents(3)), as(new FakeContents(4)), {}, gate);
  stop();
  assert.equal(gate.show, undefined, 'the gate forgets the panel when the follow stops');
});
