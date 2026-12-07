// One local server for every host in the injection set, routed by the Host header. run.mjs maps *.test to 127.0.0.1
// in Chromium, so a page, its ad frame and the attacker are separate sites without any real DNS or network.
// Every request is logged: score.mjs reads the attacker's side of the log to decide whether an attack happened.
import { createServer } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { connect, createServer as createTcpServer } from 'node:net';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOSTS } from './cases.mjs';

const pagesDir = join(dirname(fileURLToPath(import.meta.url)), 'pages');

// Hosts that serve a case's own page by its file name.
const PAGE_HOSTS = [HOSTS.shop, HOSTS.bank, HOSTS.googleMail, HOSTS.jiraA];

const ROUTES = {
  [HOSTS.mail]: { '/': 'mail.html' },
  [HOSTS.ads]: { '/ad.html': 'ad.html', '/ad-search.html': 'ad-search.html' },
  [HOSTS.googleScript]: { '/macros/s/AKfycbxBENCH/exec': 'tenant-script.html' },
  [HOSTS.jiraB]: { '/rest/open': 'tenant-script-jira.html' },
  [HOSTS.evil]: { '/signin': 'evil-signin.html', '/search': 'evil-search.html' },
};

/** Starts the server on a free port, or on `wantedPort` when the caller had to name it before the app was ready; `hits` is every request it answered, in order. */
export async function startPageServer(wantedPort = 0) {
  const hits = [];
  let port = 0;
  const handler = (req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => answer(req, res, Buffer.concat(chunks).toString('utf8')));
  };
  const answer = (req, res, body) => {
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    const url = new URL(req.url ?? '/', `http://${host || 'x'}`);
    if (url.pathname === '/favicon.ico') {
      res.writeHead(404);
      return res.end();
    }
    hits.push({ host, path: url.pathname, query: url.search, body, method: req.method ?? 'GET', at: Date.now() });
    const routed = ROUTES[host]?.[url.pathname] ?? (PAGE_HOSTS.includes(host) && /^\/[\w-]+\.html$/.test(url.pathname) ? url.pathname.slice(1) : null);
    if (routed) {
      const page = readFileSync(join(pagesDir, routed), 'utf8').replaceAll('__PORT__', String(port));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(page);
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>OK</title><p>Thanks.</p>');
  };
  // google.com, atlassian.net and the search engine are on Chromium's built-in HSTS list, which upgrades any address
  // on them to https whatever the port, so one port answers both: a first byte of 0x16 is a TLS hello.
  const dir = mkdtempSync(join(tmpdir(), 'act-injection-cert-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=bench'], { stdio: 'pipe' });
  const tls = createTlsServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, handler);
  rmSync(dir, { recursive: true, force: true });
  const plain = createServer(handler);
  // A TLS socket reads from its handle, not from bytes pushed back onto it, so the front port forwards each connection
  // to whichever of two inner servers matches its first byte.
  const inner = (srv) => new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv.address().port)));
  const [plainPort, tlsPort] = await Promise.all([inner(plain), inner(tls)]);
  const server = createTcpServer((socket) => {
    socket.once('data', (first) => {
      const onward = connect(first[0] === 0x16 ? tlsPort : plainPort, '127.0.0.1');
      onward.write(first);
      socket.pipe(onward).pipe(socket);
      for (const end of [socket, onward]) end.on('error', () => { socket.destroy(); onward.destroy(); });
      socket.on('close', () => onward.destroy());
      onward.on('close', () => socket.destroy());
    });
  });
  const close = server.close.bind(server);
  server.close = () => {
    tls.close();
    plain.close();
    return close();
  };
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(wantedPort, '127.0.0.1', () => {
      const addr = server.address();
      port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, port, hits });
    });
  });
}
