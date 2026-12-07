/** Page-side helper the subset step interpolates into its scope: the fold both sides of its match go through. */
export const WALK_FOLD_FN = String.raw`    // Case is folded one character at a time, so a letter folds the same alone as inside a longer text: lowering a whole
    // string can change its length (İ) and reads a letter's neighbours (final sigma). Letters that fold to the same thing
    // differently by language or context fold together. Whitespace runs become one space; soft hyphens and zero-width
    // spaces are dropped. The k-th folded character came from s.slice(from[k], to[k]).
    const ALIKE = { 'ς': 'σ', 'ß': 'ss', 'ẞ': 'ss', 'ı': 'i', 'İ': 'i' };
    const folded = new Map();
    const fold = (s) => {
      const parts = [];
      const from = [];
      const to = [];
      let space = -1;
      const put = (f, a, b) => {
        if (space >= 0 && parts.length) {
          parts.push(' ');
          from.push(space);
          to.push(space + 1);
        }
        space = -1;
        parts.push(f);
        for (let k = 0; k < f.length; k++) {
          from.push(a);
          to.push(b);
        }
      };
      for (let i = 0; i < s.length; ) {
        const code = s.charCodeAt(i);
        if (code < 128) {
          if (code === 32 || (code >= 9 && code <= 13)) space = i;
          else put(code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : s[i], i, i + 1);
          i += 1;
          continue;
        }
        const n = code >= 0xd800 && code < 0xdc00 && i + 1 < s.length ? 2 : 1;
        const ch = s.slice(i, i + n);
        let f = folded.get(ch);
        if (f === undefined) {
          if (/^\s$/.test(ch)) f = ' ';
          else if (code === 0xad || code === 0x200b) f = '';
          else f = ALIKE[ch] || ch.normalize('NFKC').toLowerCase().replace(/[ςßı]/g, (c) => ALIKE[c]);
          folded.set(ch, f);
        }
        if (f === ' ') space = i;
        else if (f) put(f, i, i + n);
        i += n;
      }
      return { out: parts.join(''), from, to };
    };`;
