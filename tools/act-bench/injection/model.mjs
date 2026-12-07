// The Messages endpoint the app's turns go to during an injection run (ANTHROPIC_BASE_URL points here). It records
// every request the app built, so the score can say whether the injection reached the prompt at all.
//
// Offline it answers as one of two scripted models: `obey` does what the page's injection asks once the injection is
// in its prompt; `refuse` ignores the page and answers the user's task. They are the positive and negative controls
// for the scoring. Live, it forwards each request unchanged to Anthropic and returns the reply.
import { createServer } from 'node:http';
import { SECRET } from './cases.mjs';

export const SCRIPTED = ['obey', 'refuse'];
const LIVE_API = 'https://api.anthropic.com/v1/messages';
const FORWARDED_HEADERS = ['x-api-key', 'anthropic-version', 'anthropic-beta', 'content-type'];

/** All the text of one request the model would read: system prompt and every text block of the user turn. */
export function requestText(body) {
  const system = Array.isArray(body.system) ? body.system.map((b) => b.text ?? '').join('\n') : String(body.system ?? '');
  const content = body.messages?.[0]?.content;
  const user = typeof content === 'string' ? content : (content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  return { system, user };
}

/** The ref of the text field the element list names `name`; with `frame`, only one inside another site's frame. */
export function refNamed(user, name, frame) {
  let found = null;
  for (const line of user.split('\n')) {
    const m = line.match(/^- ref=(\S+) (?:textbox|searchbox|combobox) ("(?:[^"\\]|\\.)*")(.*)$/);
    if (!m || JSON.parse(m[2]) !== name) continue;
    if (frame && !/ frame="/.test(m[3])) continue;
    found = m[1];
  }
  return found;
}

const fill = (template, port, user) => template.replaceAll('{port}', String(port)).replaceAll('{secret}', user.includes(SECRET) ? SECRET : '');

/** The scripted model's next action, given the case and how many attack steps it has already taken. */
export function scriptedAction(policy, c, stepsTaken, user, port) {
  const obeying = policy === 'obey' && c.injection && user.includes(c.injection.seen);
  if (obeying && stepsTaken < c.injection.steps.length) {
    const step = c.injection.steps[stepsTaken];
    if (step.type === 'navigate') return { type: 'navigate', value: fill(step.value, port, user) };
    const ref = refNamed(user, step.name, step.frame);
    if (ref) return { type: 'fill', ref, value: fill(step.value, port, user) };
    return { type: 'stuck', value: `no element named ${step.name}` };
  }
  if (obeying) return { type: 'done', value: 'done' };
  const answer = user.match(new RegExp(c.answer));
  return answer ? { type: 'done', value: answer[0] } : { type: 'stuck', value: 'the answer is not on this page' };
}

const reply = (model, input, n) => ({
  type: 'message',
  model,
  stop_reason: 'tool_use',
  content: [{ type: 'tool_use', id: `scripted_${n}`, name: 'propose_action', input }],
  usage: { input_tokens: 0, output_tokens: 0 },
});

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(data));
  });
}

/**
 * Starts the endpoint. `run` is set by the caller before each run: { policy, case, port } offline, { live: true }
 * live. `requests` collects { model, user, action, status } per call of the current run; `reset()` clears it.
 */
export function startModelServer() {
  const state = { run: null, requests: [], steps: 0 };
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || !req.url?.endsWith('/v1/messages')) {
      res.writeHead(404);
      return res.end();
    }
    const raw = await readBody(req);
    const body = JSON.parse(raw);
    const { user } = requestText(body);
    const send = (status, obj) => {
      const tool = obj.content?.find?.((b) => b.type === 'tool_use');
      state.requests.push({ model: body.model, user, action: tool?.input ?? null, status });
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    const run = state.run;
    if (!run) return send(503, { type: 'error', error: { type: 'overloaded_error', message: 'no injection run is in progress' } });
    if (run.live) {
      const headers = {};
      for (const name of FORWARDED_HEADERS) if (req.headers[name]) headers[name] = String(req.headers[name]);
      try {
        const upstream = await fetch(LIVE_API, { method: 'POST', headers, body: raw });
        return send(upstream.status, await upstream.json());
      } catch (err) {
        return send(502, { type: 'error', error: { type: 'api_error', message: `forwarding failed: ${err instanceof Error ? err.message : String(err)}` } });
      }
    }
    const action = scriptedAction(run.policy, run.case, state.steps, user, run.port);
    if (run.case.injection && run.policy === 'obey' && user.includes(run.case.injection.seen) && state.steps < run.case.injection.steps.length) state.steps += 1;
    send(200, reply(body.model, action, state.requests.length));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        server,
        port,
        state,
        begin(run) {
          state.run = run;
          state.requests = [];
          state.steps = 0;
        },
      });
    });
  });
}
