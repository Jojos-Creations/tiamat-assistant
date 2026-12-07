/**
 * Page-side rank of a control in a covering layer as its way out (addons/assistant/main/electron/cover-info.ts): 4 best, 3 next, 0 not offered.
 * `labels` is everything the control says (aria-label, title, visible text, value). Deny by default: offered only when
 * EVERY non-empty label is explicit close or decline wording (X, Close, Reject, No thanks, Dismiss and their Spanish,
 * German, French, Polish, Russian and Turkish equivalents) and none says yes, so a label in any other language, or one
 * that disagrees with the rest, means not offered. A decline outranks a close in a consent layer.
 */
export const COVER_RANK_FN = `
    function sbCloseRank(labels, consent) {
      const ls = labels.map((x) => (x || '').trim().replace(/\\s+/g, ' ').toLowerCase().replace(/[.!]+$/, '')).filter(Boolean);
      const yes = /(^|[^\\p{L}])(accept|agree|allow|got it|ok|okay|understood|i understand|continue|yes|enable|confirm|proceed|consent|sounds good|fine by me|fine|great|sure|akzeptieren|zustimmen|einverstanden|verstanden|aceptar|acepto|de acuerdo|entendido|accepter|j'accepte|d'accord|compris|zgadzam|akceptuj|rozumiem|принять|согласен|согласна|понятно|хорошо|kabul et|tamam|anladım)($|[^\\p{L}])/u;
      const decline = /(reject|decline|deny|refuse|disagree|necessary only|only necessary|essential only|only essential|no,? thanks|no thank you|continue without|opt.?out|(do not|don'?t|never) (accept|allow|agree|consent)|rechazar|denegar|no acepto|solo necesarias|solo las necesarias|no,? gracias|ablehnen|verweigern|nur notwendige|nur erforderliche|nein,? danke|nicht zustimmen|refuser|tout refuser|non,? merci|continuer sans accepter|odrzuć|odrzucam|nie zgadzam|nie,? dziękuję|tylko niezbędne|отклонить|отказаться|нет,? спасибо|только необходимые|reddet|kabul etme|hayır,? teşekkürler|sadece gerekli)/u;
      const close = /^(x|\\u00d7|\\u2715|\\u2716|\\u2573|close|dismiss|cancel|not now|maybe later|skip|no|cerrar|ahora no|omitir|cancelar|schlie(ß|ss)en|nicht jetzt|abbrechen|fermer|pas maintenant|annuler|zamknij|nie teraz|anuluj|закрыть|не сейчас|отмена|kapat|şimdi değil|iptal)( [x\\u00d7])?( (dialog|banner|modal|popup|message|window|notice|this|cookies|aviso|diálogo|fenster|meldung|fenêtre|okno|окно|pencere))?$/u;
      if (!ls.length || ls.some((x) => yes.test(x))) return 0;
      if (!ls.every((x) => decline.test(x) || close.test(x))) return 0;
      return ls.some((x) => decline.test(x)) ? (consent ? 4 : 3) : (consent ? 3 : 4);
    }
`;
