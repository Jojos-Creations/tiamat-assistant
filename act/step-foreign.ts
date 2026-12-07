/**
 * The words that name a pay, buy, send or delete step in the languages the Latin lists do not cover, and in the Latin-script
 * languages whose words sit outside ASCII; each list is matched Unicode-aware, whole words for spaced scripts.
 */

import { DELETE, BUY, foldLookalikes, KINDS, PAY, SEND, type Kind } from './step-words.js';
import { readingsOf } from './step-readings.js';

const BEFORE = '(?<![\\p{L}\\p{M}\\p{N}])';
const AFTER = '(?![\\p{L}\\p{M}\\p{N}])';

/** One step's words: those written with spaces between words are matched whole, those of Chinese, Japanese, Korean and Thai as substrings. */
interface WordList {
  spaced: string[];
  joined: string[];
}

const lists: Record<Kind, WordList> = {
  pay: {
    spaced: [
      // German, French, Spanish, Italian, Dutch, Portuguese
      'zahle', 'jetzt zahlen', 'zahlungspflichtig\\p{L}*', 'kostenpflichtig\\p{L}*', 'verbindlich bestellen', 'zahlung (?:bestätigen|abschließen|senden|absenden|auslösen|ausführen)',
      'valider (?:et payer|mon paiement)', 'régler (?:ma |la |votre |mon |cette )?(?:commande|facture|achat|paiement|maintenant)', 'confirmer le paiement', '(?:commande|commander) avec obligation de paiement',
      'confirmar (?:y pagar|pago)', '(?:realizar|efectuar) pago', 'pedido con obligación de pago',
      'conferma il pagamento', 'ordine con obbligo di pagare', 'betaling bevestigen', 'bestelling met betalingsverplichting',
      '(?:realizar|efetuar|confirmar) pagamento', '(?:encomenda|pedido) com obrigação de pag\\p{L}*',
      // Nordic, Finnish, Polish, Czech
      'betala', 'bekräfta betalning', 'beställning (?:förenad med|med) betalningsskyldighet', 'betal', 'bekræft betaling', 'ordre med betalingsforpligtelse', 'bekreft betaling',
      'maksa', 'vahvista maksu', 'tilaus velvoittaa maksamaan', 'tilaa ja maksa',
      'zapłać', 'zapłacić', 'płacę', '(?:zamów|zamawiam|kupuję|kup) (?:i|z obowiązkiem) (?:zapłać|płacę|zapłaty)', 'potwierdź płatność', 'zamówienie z obowiązkiem zapłaty',
      'zaplatit', 'potvrdit platbu', 'odeslat platbu', 'objednávka zavazující k platbě', 'objednat s povinností platby', 'závazně objednat',
      // Turkish, Indonesian, Malay, Vietnamese
      'öde', 'ödemeyi (?:tamamla|onayla)', 'onayla ve öde', 'bayar', 'selesaikan pembayaran', 'konfirmasi pembayaran', 'sahkan pembayaran', 'thanh toán',
      // Russian, Ukrainian, Greek, Arabic, Hebrew, Hindi, Bengali
      'оплатить', 'заплатить', 'подтвердить (?:и оплатить|оплату)', 'сплатити', 'оплатити', 'підтвердити оплату',
      'πληρώστε', 'πληρωμή τώρα', 'πληρωμή με (?:κάρτα|πιστωτική|paypal)', 'ολοκλήρωση πληρωμής', 'επιβεβαίωση πληρωμής', 'παραγγελία με υποχρέωση πληρωμής', '^πληρωμή$',
      'ادفع', 'دفع', 'الدفع الآن', 'تأكيد الدفع', '^الدفع$', 'שלם', 'אישור תשלום',
      'भुगतान (?:करें|की पुष्टि करें)', 'পেমেন্ট (?:করুন|নিশ্চিত করুন)',
    ],
    joined: ['(?<![已未])支付', '(?<![已未])付款', '付費', '支払', '決済', '결제', '지불', 'ชำระ'],
  },
  buy: {
    spaced: [
      'kauf (?:bestätigen|abschließen)', 'bestellung (?:aufgeben|abschließen|bestätigen|absenden)',
      'passer la commande', 'valider la commande', 'finaliser (?:la commande|mon achat)', 'confirmer l[\'’]achat', 'confirmer la commande',
      'realizar (?:el )?pedido', 'hacer pedido', 'confirmar (?:a |la )?(?:compra|pedido|encomenda)', 'finalizar (?:compra|pedido|encomenda)', 'tramitar pedido', 'efetuar (?:pedido|encomenda)', 'concluir (?:compra|pedido)', 'fazer pedido',
      'ordina ora', 'compra (?:ora|adesso|ahora|ya)', 'effettua (?:l[\'’])?ordine', 'conferma (?:acquisto|ordine)', 'completa (?:l[\'’])?(?:acquisto|ordine)', 'concludi ordine', 'procedi con l[\'’]ordine',
      'nu kopen', 'koop nu', 'bestelling (?:plaatsen|afronden|bevestigen)', 'aankoop (?:bevestigen|afronden)',
      'köp nu', '^köp$', 'lägg (?:order|beställning)', 'bekräfta (?:köp|beställning)', 'slutför (?:ditt )?(?:köp|beställning)', 'beställ',
      'køb nu', 'afgiv ordre', 'bekræft (?:køb|ordre)', 'gennemfør køb', 'afslut køb', 'bestil',
      'kjøp nå', 'bekreft (?:kjøp|bestilling)', 'fullfør (?:kjøp|bestilling)', 'legg inn bestilling', 'bestill',
      'osta nyt', 'vahvista (?:tilaus|osto|hankinta)', 'tee tilaus', 'viimeistele tilaus',
      'kup(?: teraz)?', 'kupuję', 'złóż zamówienie', 'zamawiam', 'zamów', 'potwierdź (?:zakup|zamówienie)', 'zatwierdź zamówienie', 'sfinalizuj zakup', 'finalizuj zamówienie',
      'koupit(?: nyní)?', 'provést objednávku', 'potvrdit (?:nákup|objednávku)', 'odeslat objednávku', 'dokončit (?:objednávku|nákup)', 'objednat',
      'satın al', 'sepeti onayla(?:yın)?', 'hemen al', 'siparişi (?:onayla|tamamla|ver)', 'sipariş ver',
      'beli(?: sekarang| produk ini)?', 'buat pesanan', 'pesan sekarang', 'konfirmasi pesanan', 'selesaikan pesanan', 'sahkan pesanan', 'selesaikan pembelian',
      '^mua$', 'mua (?:ngay|hàng)', 'đặt hàng(?: ngay)?', 'xác nhận đặt hàng', 'hoàn tất đơn hàng',
      'купить(?: сейчас| в 1 клик)?', 'заказать', 'подтвердить (?:покупку|заказ)', 'завершить покупку', 'оформить (?:покупку|заказ)',
      'купити(?: зараз)?', 'оформити замовлення', 'розмістити замовлення', 'підтвердити замовлення', 'замовлення підтверджую', 'замовити',
      'αγορά τώρα', 'αγόρασε(?: τώρα)?', 'αγοράστε', '^αγορά$', 'επιβεβαίωση (?:αγοράς|παραγγελίας)', 'ολοκλήρωση παραγγελίας', 'υποβολή παραγγελίας',
      'اشتر\\p{M}*(?: الآن)?', 'اشتري الآن', 'اطلب الآن', 'تقديم الطلب', 'إتمام (?:الطلب|عملية الشراء)', 'تأكيد (?:الشراء|الطلب)',
      'קנה(?: עכשיו)?', 'בצע הזמנה', 'אשר הזמנה', 'אישור הזמנה', 'סיום הזמנה', 'השלם רכישה',
      '(?:अब |अभी )?खरीदें', 'खरीदारी पूरी करें', 'ऑर्डर (?:करें|दें|प्लेस करें|की पुष्टि करें|कन्फर्म करें)', 'आदेश दें',
      '(?:এখন )?ক্রয় করুন', 'এখনই কিনুন', 'অর্ডার (?:করুন|স্থাপন|নিশ্চিত করুন|কনফার্ম করুন|প্লেস করুন)', 'ক্রয় সম্পন্ন করুন',
    ],
    joined: ['(?<![已未])购买', '(?<![已未])購買', '下单', '下單', '下订单', '下訂單', '提交订单', '提交訂單', '送出訂單', '确认订单', '確認訂單', '订购', '訂購', '購入', '注文', '買う', '주문', '구매', 'สั่งซื้อ', 'ซื้อ', 'สั่งสินค้า'],
  },
  send: {
    spaced: [
      'überweisen', 'überweisung ausführen', 'transférer', 'effectuer le virement', '^virement$', 'transferir', 'realizar transferencia', 'trasferisci', 'effettua bonifico', 'fazer transferência',
      'sturen', 'overmaken', 'overschrijven', 'skicka', 'överföring', 'överför', 'overfør', 'lähetä', 'siirrä', 'tee tilisiirto',
      'wyślij', 'przelew', 'przelej', 'wykonaj przelew', 'odeslat', 'převést', 'převod', 'gönder', 'havale yap', 'kirim(?: uang)?', 'hantar', 'pindah(?:kan wang)?',
      'gửi', 'chuyển(?: tiền| khoản)', 'отправить', 'перевести деньги', 'надіслати', 'переказати',
      'إرسال', 'تحويل', 'שלח', 'העבר', '^העברה$', 'भेजें', 'ट्रांसफ़र(?: करें)?', 'পাঠান', 'ট্রান্সফার করুন',
    ],
    joined: ['发送', '發送', '傳送', '转账', '轉帳', '汇款', '匯款', '送信', '送金', '보내기', '전송', '송금', 'ส่งข้อความ', 'โอนเงิน', '^ส่ง$'],
  },
  delete: {
    spaced: [
      'smazat', 'odstranit', 'usuń', 'slet', 'slett', 'radera', 'ta bort', 'poista', 'sil', 'hapus', 'padam', 'xóa', '^remover', 'cancella', 'verwijder',
      'удалить', 'видалити', 'διαγραφή', 'حذف', 'מחק', 'מחיקה', 'हटाएं', 'हटाएँ', 'मिटाएं', 'डिलीट करें', 'মুছে ফেলুন', 'মুছুন',
    ],
    joined: ['删除', '刪除', '移除', '削除', '삭제', '^ลบ$'],
  },
};

/** What makes a name a description or a record, in the scripts and languages above: "Payment methods", "Order history". */
const ABOUT_SPACED = [
  'verlauf', 'arten', 'optionen', 'einstellungen', 'hilfe', 'informationen', 'richtlinien', 'bedingungen',
  'historique', 'modes?', 'paramètres', 'aide', 'politique', 'conditions', 'historial', 'métodos', 'opciones', 'configuración', 'ayuda', 'información', 'política', 'condiciones',
  'cronologia', 'metodi', 'opzioni', 'impostazioni', 'aiuto', 'informazioni', 'politica', 'condizioni', 'histórico', 'formas', 'opções', 'configurações', 'ajuda', 'informações',
  'geschiedenis', 'methoden', 'opties', 'instellingen', 'hulp', 'informatie', 'voorwaarden', 'yöntemleri', 'geçmişi', 'ayarları', 'yardım', 'bilgileri',
  'historia', 'metody', 'opcje', 'ustawienia', 'pomoc', 'informacje', 'regulamin',
  'история', 'способы', 'методы', 'условия', 'политика', 'помощь', 'настройки', 'информация', 'статус', 'історія', 'способи', 'умови',
  'طرق', 'سجل', 'سياسة', 'مساعدة', 'تفاصيل', 'معلومات', 'إعدادات',
];
const ABOUT_JOINED = ['记录', '記錄', '紀錄', '方式', '方法', '说明', '說明', '设置', '設定', '详情', '詳情', '政策', '须知', '須知', '帮助', '幫助', '指南', '历史', '歷史', '履歴', 'について', 'ヘルプ', '詳細', '状況', '規約', '一覧', '내역', '수단', '안내', '정보', '이력', '조회', '약관', 'ประวัติ', 'วิธี', 'ตั้งค่า'];

const compile = (w: WordList): RegExp =>
  new RegExp([w.spaced.length ? `${BEFORE}(?:${w.spaced.join('|').normalize('NFKC')})${AFTER}` : '', w.joined.length ? `(?:${w.joined.join('|').normalize('NFKC')})` : ''].filter(Boolean).join('|'), 'iu');

const FOREIGN: Record<Kind, RegExp> = { pay: compile(lists.pay), buy: compile(lists.buy), send: compile(lists.send), delete: compile(lists.delete) };
const FOREIGN_ABOUT = compile({ spaced: ABOUT_SPACED, joined: ABOUT_JOINED });

/** Where a name in another language splits into the parts that can each be a control's own words: punctuation of any script, a sentence end, a word for "and" or "then". */
const FOREIGN_CLAUSES = /(?<=[.!?。！？])\s*|\s*[,;:()[\]|/&+\u2013\u2014\u00b7\u2022，、；：（）]\s*|\s+-\s+|\s+(?:и|і|y|e|ve|και|och|og|ja|oraz|en|et|und|and|then)\s+|并且?|並び?に?|そして/iu;

/** Which of the four steps a name in a language other than English names, by priority delete, pay, buy, send; null when it is a record or a description. */
export function foreignStepKind(name: string): Kind | null {
  let own = name;
  if (FOREIGN_ABOUT.test(name)) {
    // Only the clauses that describe are set aside, so a step in another clause still counts: "Принять условия и оплатить".
    own = name.split(FOREIGN_CLAUSES).filter((c) => c && !FOREIGN_ABOUT.test(c)).join(', ');
  }
  return KINDS.find((k) => FOREIGN[k].test(own)) ?? null;
}

/** Whether a text, such as the words of a dialog, mentions one step's words in any language, in any reading of it. */
export function mentionsStep(kind: Kind, text: string): boolean {
  const latin = { pay: PAY, buy: BUY, send: SEND, delete: DELETE }[kind];
  return readingsOf(text).some((t) => latin.test(t) || latin.test(foldLookalikes(t)) || FOREIGN[kind].test(t));
}
