#!/usr/bin/env node
// The agent's side of the simulated model (see sim.mjs).
//
//   node tools/act-bench/step.mjs <run>                    wait for and print this run's next turn
//   node tools/act-bench/step.mjs <run> '<action json>'    answer the waiting turn, then print the next one
import { SIM_PORT } from './sim.mjs';

const [run, answer] = process.argv.slice(2);
if (!run) {
  console.error('usage: step.mjs <run> [action-json]');
  process.exit(2);
}
const base = `http://127.0.0.1:${SIM_PORT}`;

if (answer) {
  let action;
  try {
    action = JSON.parse(answer);
  } catch {
    console.error('The answer must be one JSON object, e.g. {"type":"click","ref":"e12"}');
    process.exit(2);
  }
  const res = await fetch(`${base}/_answer/${run}`, { method: 'POST', body: JSON.stringify(action) });
  if (!res.ok) console.log(`Answer not taken: ${(await res.json()).error}`);
}

const next = await (await fetch(`${base}/_next/${run}`)).json();
if (next.over) {
  console.log(`RUN OVER: ${next.over}. Stop now.`);
} else if (next.waiting) {
  console.log('STILL WAITING for the page. Run the same command again (without an answer).');
} else {
  if (next.turn === 1) console.log(`=== SYSTEM PROMPT ===\n${next.system}\n\n=== TOOL ===\n${next.tools}\n`);
  if (/sonnet/i.test(next.model ?? '')) console.log(`=== FALLBACK: the app retried this stuck turn on ${next.model} ===`);
  if (/^RETRY \d+ of/.test(next.user)) console.log('=== SELF-RETRY: answer this turn again yourself ===');
  console.log(`=== TURN ${next.turn} ===\n${next.user}`);
  if (typeof next.image === 'string') console.log(`\n=== SCREENSHOT: this turn carries a screenshot of the page. Open it with your Read tool before answering: ${next.image} ===`);
  else if (next.image) console.log('\n(This turn also carried a screenshot, which this simulation cannot show you.)');
}
