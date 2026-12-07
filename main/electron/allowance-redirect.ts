/** The one-off 127.0.0.1 page a browser sign-in comes back to, and what a redirect to it must carry to count. */

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AuthorizationResponseError, type AuthorizationServer, type Client, validateAuthResponse } from 'oauth4webapi';

const DONE_PAGE = '<!doctype html><meta charset="utf-8"><title>Tiamat Browser</title><p style="font:16px system-ui;margin:3em">Signed in. You can close this tab and go back to Tiamat Browser.</p>';
const FAIL_PAGE = '<!doctype html><meta charset="utf-8"><title>Tiamat Browser</title><p style="font:16px system-ui;margin:3em">Sign-in did not finish. You can close this tab and try again from Tiamat Browser.</p>';

const NOT_FINISHED = 'The sign-in page did not finish.';

export type Redirect = { value: string } | { error: string };

/**
 * Reads a redirect to the loopback page: exactly one non-empty `param`, the state this sign-in sent, no repeated
 * parameter, and an `iss`, if present, naming `as`. An error the provider sent for this sign-in is passed on.
 */
export function readRedirect(as: AuthorizationServer, client: Client, query: URLSearchParams, state: string, param: 'code' | 'ticket'): Redirect {
  // Before Apple's state arrives from the server, no redirect can be this sign-in's.
  if (state === '') return { error: NOT_FINISHED };
  try {
    validateAuthResponse(as, client, query, state);
  } catch (e) {
    // Only an error that passed the state check is the provider's; any other words are a stranger's.
    return { error: e instanceof AuthorizationResponseError ? e.error : NOT_FINISHED };
  }
  const [value, ...more] = query.getAll(param);
  return value && more.length === 0 ? { value } : { error: NOT_FINISHED };
}

/** Waits for the provider's redirect on a loopback port; the first one to arrive settles the sign-in either way. */
export function awaitRedirect(read: (query: URLSearchParams) => Redirect, timeoutMs: number) {
  let settle!: (r: Redirect) => void;
  const result = new Promise<Redirect>((resolve) => {
    settle = resolve;
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/callback') {
      res.writeHead(404).end();
      return;
    }
    const r = read(url.searchParams);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('value' in r ? DONE_PAGE : FAIL_PAGE);
    settle(r);
  });
  const timer = setTimeout(() => settle({ error: 'Sign-in timed out.' }), timeoutMs);
  const listening = new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
  const close = () => {
    clearTimeout(timer);
    server.close();
  };
  return { listening, result, close };
}
