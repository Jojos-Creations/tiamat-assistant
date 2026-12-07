/** What the Assistant gives the person's account, in the shape the Browser's ads, invite row and sign-in ask read. */
import type { AccountPerks } from 'tiamat-renderer-host';
import type { AllowanceStatus } from '../assistantTypes.js';
import { bridge } from '../assistantBridge.js';
import { linkAskWords } from './linkAskWords.js';

export const assistantAccountPerks: AccountPerks = {
  id: 'assistant',
  inviteNote: 'Friends share the free Assistant runs with everyone in the alpha.',
  paidPlan: {
    alsoOff: ' Lite turns them off too.',
    trial: ' Alpha testers can try the paid plan for 1, 2 or 3 days with a test card; no real money moves, and ads come back when it ends.',
    tryLabel: 'Try the paid plan',
  },
  reward: {
    ready: 'You have seen enough ads this month to roll for free Assistant adventures. Every roll wins 1 to 6.',
    rolled: (face) => `You rolled a ${face}: ${face} free ${face === 1 ? 'adventure' : 'adventures'} added.`,
  },
  linkAsk: { doneTitle: 'Free adventures', keep: 'Keep them', separate: 'Not mine', words: linkAskWords },
  async read() {
    const s = await bridge().allowance?.status();
    if (!s) return null;
    return {
      inviteCode: s.signedIn && s.alphaInvite ? s.alphaInvite.code : null,
      rewardRollAt: s.signedIn && !s.guest && s.rewardRollAt ? s.rewardRollAt : null,
      adsOffUntil: s.adsOffUntil,
    };
  },
  async rollReward() {
    const roll = bridge().allowance?.rollReward;
    if (!roll) throw new Error('This version cannot roll for rewards.');
    return roll();
  },
  async answerLinkAsk(keep) {
    const allowance = bridge().allowance;
    const signIn = allowance?.signIn as unknown as ((answer: 'tiamat-keep' | 'tiamat-separate') => Promise<AllowanceStatus>) | undefined;
    const next = await signIn?.call(allowance, keep ? 'tiamat-keep' : 'tiamat-separate');
    return next?.codeMessage ? { message: next.codeMessage } : undefined;
  },
};
