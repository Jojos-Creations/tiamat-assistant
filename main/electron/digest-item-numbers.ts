/** Page-side helper the digest script interpolates, kept apart because addons/assistant/main/electron/digest-page-fns.ts is at its size baseline. */
/**
 * Page-side helper: finds the place of each repeated list item (the quotes of a quote page, the cards of a product grid,
 * the rows of a result list) at its first line of `lines`, the page's text a line at a time, as a [line, number] pair:
 * its number among the items of that list from its start, counting only the ones that are drawn. The host writes the
 * "[#15]" mark itself, so the page never supplies it. A question like "who wrote the 15th quote" is otherwise a count
 * the model makes over a screenful of undivided text, and gets wrong.
 *
 * Items are the children of one parent that share a tag and a class, four or more, each with a line or two of words
 * (a menu's links and a row of tags are too short to count), outside a navigation, header, footer, side panel or form.
 * At most three lists are numbered, the longest first. `visible` gives an element's visible text, so a hidden item is
 * not counted.
 */
export const NUMBER_ITEMS_FN = `function sbNumberItems(lines, root, visible) {
    const SKIP_TAGS = /^(A|BUTTON|SPAN|OPTION|SELECT|INPUT|TEXTAREA|LABEL|IMG|SVG|PATH|SCRIPT|STYLE|LINK|META|SOURCE|BR|P|H[1-6]|DT|DD|TD|TH|I|B|EM|STRONG|SMALL|CODE)$/;
    const OUTSIDE = 'nav, header, footer, aside, form, select, [role="navigation"], [role="menu"], [role="listbox"], [role="tablist"]';
    const words = (el) => visible(el).replace(/[ \\t\\r\\f\\v]+/g, ' ').trim();
    const candidates = [];
    const marks = [];
    const all = root.querySelectorAll('*');
    for (let i = 0; i < all.length && i < 20000; i++) {
      const parent = all[i];
      if (parent.children.length < 4 || /^(SELECT|SCRIPT|STYLE|SVG|NAV|HEAD)$/.test(parent.tagName) || parent.closest(OUTSIDE)) continue;
      const kinds = new Map();
      for (const c of parent.children) {
        if (SKIP_TAGS.test(c.tagName)) continue;
        const key = c.tagName + '|' + (c.getAttribute('class') || '');
        if (!kinds.has(key)) kinds.set(key, []);
        kinds.get(key).push(c);
      }
      let items = [];
      for (const list of kinds.values()) if (list.length > items.length) items = list;
      if (items.length < 4 || items.length > 500) continue;
      candidates.push({ items });
    }
    // The longest lists first: a page's layout blocks (four sections of one class) must not take the place of its real list.
    candidates.sort((x, y) => y.items.length - x.items.length);
    const chosen = [];
    for (const raw of candidates.slice(0, 40)) {
      if (chosen.length >= 3) break;
      // Only the items that are drawn count, and a few lines of words each: a row of tags or a menu is not a list of items.
      const c = { items: raw.items.filter((it) => words(it)) };
      if (c.items.length < 4 || !c.items.slice(0, 6).every((it) => words(it).length >= 20)) continue;
      if (chosen.some((g) => g.items.some((it) => it.contains(c.items[0]) || c.items[0].contains(it)))) continue;
      chosen.push(c);
    }
    for (const g of chosen) {
      let cursor = 0;
      let n = 0;
      for (const it of g.items) {
        const first = words(it).split('\\n').map((l) => l.replace(/\\s+/g, ' ').trim()).find(Boolean);
        if (!first) continue;
        n += 1;
        let j = cursor;
        while (j < lines.length && lines[j] !== first) j += 1;
        if (j >= lines.length) continue;
        marks.push([j, n]);
        cursor = j + 1;
      }
    }
    return marks;
  }`;
