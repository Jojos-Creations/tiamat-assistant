/**
 * The words that name a pay, buy, send or delete step in English and the Latin-script languages the browser already knew,
 * one regex per step, and the fold of look-alike letters. The other languages are in step-foreign.ts.
 */

/** The four steps a control's name can take. */
export type Kind = 'pay' | 'buy' | 'send' | 'delete';

/** The steps from strongest to weakest: a name that reads as two is the earlier one. */
export const KINDS: readonly Kind[] = ['delete', 'pay', 'buy', 'send'];

/** Cyrillic and Greek letters that are drawn like a Latin one, so a name that swaps them still reads as the Latin word. */
const LOOKALIKES: Record<string, string> = Object.fromEntries(
  ('аa еe оo рp сc уy хx іi ѕs јj һh ԁd кk АA ВB ЕE КK МM НH ОO РP СC ТT УY ХX ІI ΑA ΒB ΕE ΗH ΙI ΚK ΜM ΝN ΟO ΡP ΤT ΥY ΧX ΖZ οo αa ρp νv ιi κk υu').split(' ').map((pair) => [pair[0], pair[1]]),
);

/** A name with its Latin look-alike letters turned into Latin, for the Latin word lists only: it would garble a Cyrillic or Greek word. */
export const foldLookalikes = (s: string): string => s.replace(/[\u0370-\u03ff\u0400-\u04ff]/g, (c) => LOOKALIKES[c] ?? c);

/** Words that name a pay step in English and the older Latin-script lists, at ASCII word edges. Test a name through foldLookalikes first; the other languages are foreignStepKind. */
export const PAY =
  /\b(pay|pays|paying|paid|paypal|paynow|donate|top[\s-]?up|bezahlen|zahlen|zahlungspflichtig|kostenpflichtig|payer|payez|payant|pagar|pagare|paga|pague|betalen|betaal)\b|\bzahlung\s+(senden|absenden|auslösen|ausführen)\b|\b(make|submit|confirm|complete|send|process|authori[sz]e|finish|place)\s+(the\s+|your\s+|my\s+)?payment\b|\bmake\s+(an?\s+)?(online\s+)?payments?\b|\bpayment\b(?=\s*$)|\badd\s+(funds|money|cash)\b|\btip\s+[$€£¥₹₿\d]|\b(with|via|using|by)\s+(klarna|afterpay|affirm|venmo|zelle|cash app)\b|^venmo$|^(confirm\s+)?(swap|stake|bridge)(\s+now)?$|\bapprove\s+and\s+swap\b|\bconfirm\s+conversion\b|\bconvert\s+now\b|^(issue\s+)?refund(\s+payment)?$/i;
/** Words that name a buy step; same use as PAY. */
export const BUY =
  /\b(buy|buys|buynow|purchase|re-?order|kaufen|bestellen|bestellung abschicken|acheter|commander|comprar|acquista|acquistare|kopen|bestel)\b|\b(place|complete|confirm|submit|finish|send)\s+(the\s+|your\s+|my\s+)?(delivery\s+|pickup\s+)?(order|booking|reservation)\b|^order\b(\s+(now|again|it|this|and\b.*|with\b.*))?$|\bbook\s+(and|&)\s+pay\b|\bplace[\s_-]?order\b|^(book|rent|reserve|check\s?[-\u2013]?out)\s+(it\s+)?(now\s+)?(with|using|via)\b/i;
/** Words that name a send step, money transfers and publishing included; same use as PAY. */
export const SEND =
  /\b(send|sends|sending|resend|publish|tweet|transmit|senden|absenden|abschicken|envoyer|enviar|invia|inviare|verzenden|versturen)\b|^post\b|\btransfers?\b(?!\s+learning)|\bwithdraw(als?)?\b|\bwire\s+transfers?\b|\b(start|make)\s+a\s+(domestic\s+|international\s+)?wire\b|\bmove\s+(funds|money)\b|\bconfirm\s+signing\b|^sign(\s+(message|transaction))?$|\b(squash\s+and\s+|rebase\s+and\s+)?merge\s+(pull\s+request|branch)\b|\bconfirm\s+(squash\s+and\s+|rebase\s+and\s+)?merge\b|\b(submit|add)\s+for\s+review\b|\bsubmit\s+(all|applications?)\b|\bpromote\s+to\s+production\b|\bstart\s+rollout\b|\bapprove\s+and\s+deploy\b|\bcreate\s+pull\s+request\b|\bmake\s+(this\s+)?(repository|repo|project|site)\s+(public|private)\b/i;
/** Words that name a delete step, closing and revoking included; same use as PAY. */
export const DELETE =
  /\b(delete|deletes|deleting|erase|remove|destroy|wipe|purge|permanently|revoke|terminate|deactivate|löschen|loeschen|entfernen|supprimer|eliminar|borrar|elimina|eliminare|verwijderen|excluir|apagar)\b|\bempty\s+(the\s+)?(trash|bin|recycle bin|bucket)\b|\bclear\s+(all|everything|history|data)\b|\b(close|deactivate|terminate|cancel)\s+(the\s+|your\s+|my\s+|this\s+)?(account|subscription|membership|order|booking|reservation|plan)\b|\b(request|finish|confirm|complete)\s+cancellation\b|\bend\s+(my\s+|your\s+)?(membership|subscription)\b|\baccount\s+(deletion|closure)\b|\bmark\s+account\s+for\s+closure\b|\b(reset\s+(this\s+)?(pc|device|phone|computer)|factory\s+reset)\b/i;

/** Latin-script brand names of a wallet; a name that has only these as its pay word names the buy it starts ("Buy with PayPal"). */
export const WALLET_BRANDS = /\b(paypal|apple pay|google pay|amazon pay|shop pay|samsung pay|venmo|klarna|afterpay|affirm|zelle|cash app)\b/gi;

/** A name that is only a phrase spelling a pay or buy word for something else. Only the whole name: "Pay attention fee $5" is still a pay. */
export const WHOLE_IDIOM = /^(?:pay\s+(?:attention|stub|day|rate|scale|raise)|buy-in)[\s.!?:;,]*$/i;

/** The stronger of two readings of one name, by priority delete, pay, buy, send. */
export function strongestKind(a: Kind | null, b: Kind | null): Kind | null {
  return [a, b].filter((k): k is Kind => k !== null).sort((x, y) => KINDS.indexOf(x) - KINDS.indexOf(y))[0] ?? null;
}
