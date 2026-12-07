/** An alpha tester's invite from GET /v1/account, and what a friend reads when that code lets nobody in. No Electron import, so tests run it in Node. */

/** The code a friend enters to join the alpha. The server's limits are never part of it. */
export interface AlphaInvite {
  code: string;
}

/** The two refusals a tester's code can give, neither naming a number. */
export const ALPHA_INVITE_REFUSALS: Readonly<Record<string, string>> = {
  invite_resting: 'That invite code has been used a lot today. Try it again tomorrow.',
  invite_closed: "That invite code isn't letting anyone else in right now.",
};

/** The alpha invite in an account answer, or nothing when the account has none. */
export function alphaInviteOf(json: Record<string, unknown>): { alphaInvite?: AlphaInvite } {
  const a = json.alphaInvite as Record<string, unknown> | undefined;
  return typeof a?.code === 'string' && a.code.length > 0 ? { alphaInvite: { code: a.code } } : {};
}
