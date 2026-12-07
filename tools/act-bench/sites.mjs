#!/usr/bin/env node
// Picks the sites for the hidden-content crawl (hidden.mjs): the Tranco top list, minus adult sites and
// any site whose robots.txt keeps us off its front page.
//
//   node tools/act-bench/sites.mjs --top 500 --out <dir>
//
// Writes <dir>/sites.json ({id, url, rank}) and <dir>/skipped.jsonl (one line per dropped domain, with why).
// Adult sites are left out until Joe decides otherwise: the porn-only list the Assistant already uses, then
// a second check in hidden.mjs for pages that label themselves adult.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, appendFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : fallback;
}

const top = Number(arg('top', '500'));
const outDir = resolve(arg('out', 'crawl-results'));
// The token our robots.txt check answers for, besides `*`.
export const ROBOTS_AGENT = 'TiamatBrowser';
const TRANCO = 'https://tranco-list.eu/top-1m.csv.zip';
const ADULT = 'https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/porn-only/hosts';

/** Whether robots.txt lets `agent` fetch `path`: the most specific group wins, then the longest matching rule. */
export function robotsAllows(text, agent, path = '/') {
  const groups = [];
  let current = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === 'user-agent') {
      if (!lastWasAgent) groups.push((current = { agents: [], rules: [] }));
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (current && (key === 'allow' || key === 'disallow')) current.rules.push({ allow: key === 'allow', path: value });
  }
  const mine = groups.filter((g) => g.agents.some((a) => a !== '*' && agent.toLowerCase().includes(a)));
  const chosen = mine.length ? mine : groups.filter((g) => g.agents.includes('*'));
  let best = null;
  for (const rule of chosen.flatMap((g) => g.rules)) {
    if (rule.path === '') continue;
    const re = new RegExp(`^${rule.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$')}`);
    if (!re.test(path)) continue;
    const len = rule.path.length;
    if (!best || len > best.len || (len === best.len && rule.allow)) best = { len, allow: rule.allow };
  }
  return best ? best.allow : true;
}

function parseHosts(text) {
  const hosts = new Set();
  for (const line of text.split('\n')) {
    const parts = line.replace(/#.*/, '').trim().split(/\s+/);
    if (parts.length >= 2 && parts[0] === '0.0.0.0') for (const h of parts.slice(1)) hosts.add(h.toLowerCase());
  }
  return hosts;
}

function listed(hosts, domain) {
  const labels = domain.split('.');
  for (let i = 0; i < labels.length - 1; i++) if (hosts.has(labels.slice(i).join('.'))) return true;
  return hosts.has(`www.${domain}`);
}

async function fetchText(url, ms = 15000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(ms), redirect: 'follow', headers: { 'user-agent': `${ROBOTS_AGENT}-bench/1.0` } });
  return { status: res.status, text: await res.text(), url: res.url };
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  const skippedFile = join(outDir, 'skipped.jsonl');
  rmSync(skippedFile, { force: true });
  const zip = join(outDir, 'tranco.zip');
  if (!existsSync(zip)) writeFileSync(zip, Buffer.from(await (await fetch(TRANCO)).arrayBuffer()));
  const csv = execFileSync('unzip', ['-p', zip], { maxBuffer: 64 * 1024 * 1024 }).toString();
  const ranked = csv.split('\n').slice(0, top).map((l) => l.trim().split(',')).filter((p) => p.length === 2).map(([rank, domain]) => ({ rank: Number(rank), domain }));
  if (ranked.length !== top) throw new Error(`Tranco gave ${ranked.length} rows, wanted ${top}`);
  const adult = parseHosts((await fetchText(ADULT, 60000)).text);
  if (adult.size < 10000) throw new Error(`adult list has only ${adult.size} hosts: refusing to crawl without it`);

  const skip = (r, why) => appendFileSync(skippedFile, JSON.stringify({ ...r, why }) + '\n');
  const sites = [];
  const queue = ranked.filter((r) => (listed(adult, r.domain) ? (skip(r, 'adult'), false) : true));
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      while (queue.length) {
        const r = queue.shift();
        const url = `https://${r.domain}/`;
        let robots;
        try {
          robots = await fetchText(`${url}robots.txt`);
        } catch (err) {
          skip(r, `unreachable: ${String(err.cause?.code ?? err.message).slice(0, 80)}`);
          continue;
        }
        // No robots.txt (4xx) means no rules; a server error means we can't tell, so stay away.
        if (robots.status >= 500) skip(r, `robots.txt ${robots.status}`);
        else if (robots.status < 400 && !robotsAllows(robots.text, ROBOTS_AGENT, '/')) skip(r, 'robots.txt disallows /');
        else sites.push({ id: r.domain, url, rank: r.rank });
      }
    }),
  );
  sites.sort((a, b) => a.rank - b.rank);
  writeFileSync(join(outDir, 'sites.json'), JSON.stringify(sites, null, 1));
  console.log(`${sites.length} of ${top} sites kept; adult list ${adult.size} hosts; skipped reasons in ${skippedFile}`);
  if (!sites.length) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) await main();
