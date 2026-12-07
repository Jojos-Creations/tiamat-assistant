/** Page-side helpers for addons/assistant/main/electron/focus-script.ts: the elements to search, and the control a match belongs to. */

export const FOCUS_FNS = `
  var shown = function (el) {
    var r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    var cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  };
  var sbGather = function () {
    var all = [];
    var gather = function (root) {
      var found = root.querySelectorAll('*');
      for (var k = 0; k < found.length && all.length < 6000; k++) {
        all.push(found[k]);
        if (found[k].shadowRoot) gather(found[k].shadowRoot);
      }
    };
    if (document.body) gather(document.body);
    return all;
  };
  // The shown control that aria-labelledby names this element for; a hidden label can still be a shown control's name.
  var sbLabelled = function (el) {
    var root = el.getRootNode();
    return el.id && root.querySelectorAll ? Array.prototype.find.call(root.querySelectorAll('[aria-labelledby]'), function (l) { return (l.getAttribute('aria-labelledby') || '').split(/\\s+/).indexOf(el.id) >= 0 && shown(l); }) : null;
  };
  var sbControlOf = function (el) {
    var named = sbLabelled(el);
    if (named) return named;
    for (var n = el, depth = 0; n && depth < 8; depth++) {
      if (n.matches && n.matches('button, a[href], input, select, textarea, summary, [role="button"], [role="link"], [role="menuitem"], [role="tab"]')) return shown(n) ? n : el;
      n = n.parentElement || n.getRootNode().host;
    }
    return el;
  };`;
