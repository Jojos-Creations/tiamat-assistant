// Simulated model for the adventure bench: a local stand-in for the Messages API that hands each
// acting-loop turn to an agent (a Claude Code subagent) instead of calling Anthropic with an API key.
//
// The app posts to http://127.0.0.1:<port>/<run>/v1/messages (via ANTHROPIC_BASE_URL). The request
// waits until the agent driving <run> answers through `node tools/act-bench/step.mjs <run>`, then
// comes back shaped like a real propose_action tool_use response. Token counts are estimates from
// the prompt text, since no API call is made.
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const SIM_PORT = 47321;
const CHARS_PER_TOKEN = 3.5;

const runs = new Map(); // run -> { pending: {prompt, reply}, waiters: [], over: string|null, turns: number }

function state(run) {
  if (!runs.has(run)) runs.set(run, { model: null, shots: [], pending: null, waiters: [], over: null, turns: 0, selfRetries: 0, unstuckBySelfRetry: 0, retryChars: 0 });
  return runs.get(run);
}

function wake(s) {
  for (const w of s.waiters.splice(0)) w();
}

function promptText(body) {
  const msg = body.messages?.[0]?.content;
  const user = typeof msg === 'string' ? msg : (msg ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const image = Array.isArray(msg) ? msg.find((b) => b.type === 'image')?.source?.data ?? null : null;
  const sys = typeof body.system === 'string' ? body.system : (body.system ?? []).map((b) => b.text ?? '').join('\n');
  return { system: sys, user, image, tools: JSON.stringify(body.tools ?? []) };
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => resolve(data));
  });
}

function send(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
}

export function finishRun(run, result) {
  const s = state(run);
  s.over = result;
  wake(s);
}

/** Per-run self-retry counts for the bench's results: retries spent, and stuck turns a retry got past. */
export function simStats(run) {
  const s = state(run);
  // `shots` are the screenshots the model was shown (a `look` rides on the turn after it), so the judge can open the same pictures.
  return { selfRetries: s.selfRetries, unstuckBySelfRetry: s.unstuckBySelfRetry, shots: s.shots };
}

/**
 * A request for a model other than the one the run started on is the app's fallback call (a smaller model's "stuck"
 * goes once to the next one up). No agent is waiting to answer it, so it is answered at once with a stuck, and a
 * request that arrives after the run is over is refused with a 503, so neither hangs until undici's 300 s timeout.
 */
function isFallbackRequest(s, body) {
  if (s.model === null) s.model = body.model ?? '';
  return (body.model ?? '') !== s.model;
}

export function startSimServer({ selfRetries = 0, shotsDir = null, port = SIM_PORT } = {}) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const parts = url.pathname.split('/').filter(Boolean);

    // The app's turn: /<run>/v1/messages
    if (req.method === 'POST' && parts[1] === 'v1' && parts[2] === 'messages') {
      const s = state(parts[0]);
      const body = JSON.parse(await readBody(req));
      if (s.over) return send(res, 503, { type: 'error', error: { type: 'overloaded_error', message: `the run is over (${s.over})` } });
      if (isFallbackRequest(s, body)) {
        const stuck = { type: 'stuck', value: 'the bench has no agent for a fallback model' };
        return send(res, 200, { type: 'message', model: body.model, stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `sim_fb_${s.turns}`, name: 'propose_action', input: stuck }], usage: { input_tokens: 0, output_tokens: 0 } });
      }
      const p = promptText(body);
      s.turns += 1;
      // The agent can't take base64 in a prompt, so a screenshot is saved where it can open the file.
      const hadImage = Boolean(p.image);
      if (p.image && shotsDir) {
        mkdirSync(shotsDir, { recursive: true });
        const file = join(shotsDir, `${parts[0]}__turn${s.turns}.png`);
        writeFileSync(file, Buffer.from(p.image, 'base64'));
        s.shots.push(file);
        p.image = file;
      } else if (p.image) p.image = true;
      const ask = (user) =>
        new Promise((reply) => {
          s.pending = { prompt: { ...p, user, model: body.model }, reply, turn: s.turns };
          wake(s);
        });
      let answer = await ask(p.user);
      // A self-retry: a stuck answer goes back to the same agent with a nudge, up to the budget,
      // and each one is another full call's worth of tokens.
      let extraIn = 0;
      let extraOut = 0;
      for (let k = 1; answer?.type === 'stuck' && k <= selfRetries; k++) {
        s.selfRetries += 1;
        extraIn += p.system.length + p.tools.length + p.user.length + 200;
        extraOut += JSON.stringify(answer).length;
        const note = `RETRY ${k} of ${selfRetries}: you answered "stuck" (${answer.value ?? 'no reason'}). Look at the page again and try a different approach if there is one; answer "stuck" again only if there is truly nothing left to try.`;
        answer = await ask(`${note}\n\n${p.user}`);
        if (answer?.type !== 'stuck') s.unstuckBySelfRetry += 1;
      }
      const inChars = p.system.length + p.tools.length + p.user.length + extraIn;
      return send(res, 200, {
        type: 'message',
        // Echo the requested model so the loop sees which one answered, as with the real API.
        model: body.model,
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: `sim_${s.turns}`, name: 'propose_action', input: answer }],
        usage: {
          input_tokens: Math.round(inChars / CHARS_PER_TOKEN) + (hadImage ? 1500 : 0),
          output_tokens: Math.round((JSON.stringify(answer).length + extraOut) / CHARS_PER_TOKEN),
        },
      });
    }

    // The agent asks for its next turn: GET /_next/<run>
    if (req.method === 'GET' && parts[0] === '_next') {
      const s = state(parts[1]);
      const deadline = Date.now() + 90_000;
      while (!s.pending && !s.over && Date.now() < deadline) {
        await new Promise((r) => {
          s.waiters.push(r);
          setTimeout(r, 5_000);
        });
      }
      if (s.pending) return send(res, 200, { turn: s.pending.turn, ...s.pending.prompt });
      if (s.over) return send(res, 200, { over: s.over });
      return send(res, 200, { waiting: true });
    }

    // The agent answers: POST /_answer/<run> with the action object
    if (req.method === 'POST' && parts[0] === '_answer') {
      const s = state(parts[1]);
      if (!s.pending) return send(res, 409, { error: 'no turn is waiting for an answer' });
      const action = JSON.parse(await readBody(req));
      const { reply } = s.pending;
      s.pending = null;
      reply(action);
      return send(res, 200, { ok: true });
    }

    send(res, 404, { error: 'unknown path' });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}
