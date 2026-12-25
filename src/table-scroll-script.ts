/**
 * @module table-scroll-script
 * @description Edge shadows and a scrollbar held at the bottom of the view for Markdown tables
 * that scroll sideways: the markup names and the script of exported pages.
 *
 * Key behaviors:
 * - A Markdown table sits in a table frame (`div.table-scroll-frame`, markdown-rules.ts): its
 *   first child is the table (which scrolls), its second the scrollbar (`div.table-scroll-bar`,
 *   written `hidden`), whose child scrolls sideways and whose grandchild is as wide as the
 *   table's scrollWidth
 * - While a table has more to its left or right, its frame has `data-table-more-left` or
 *   `data-table-more-right`, and the theme (themes/base.ts) draws the shadow on that side
 * - The scrollbar shows while a table that overflows has its top at least 40px above the bottom
 *   of the view and its bottom below it, and scrolls the table with it
 * - Exported HTML and the revision preview run {@link TABLE_SCROLL_SCRIPT}; the preview and the
 *   Reading View run the same rules in their own script (webview/table-scroll-hint.ts)
 * - The export's CSP lets the script run by its hash. Exported HTML keeps the document's raw HTML,
 *   so the script reads `document` and elements only through the prototypes (a raw `<img
 *   name="querySelectorAll">` replaces the property on `document`), and changes only the two data
 *   attributes, `hidden` and the grandchild's width in px
 * - Plotdown exports the same text, and the tests of both expect the same hash: change the text
 *   in both and update both expected hashes together
 */

/** Class of the table frame. */
export const TABLE_SCROLL_FRAME_CLASS = 'table-scroll-frame';

/** Class of the scrollbar held at the bottom of the view. */
export const TABLE_SCROLL_BAR_CLASS = 'table-scroll-bar';

/** Attribute (no value) on a table frame whose table has more to its left. */
export const TABLE_MORE_LEFT_ATTR = 'data-table-more-left';

/** Attribute (no value) on a table frame whose table has more to its right. */
export const TABLE_MORE_RIGHT_ATTR = 'data-table-more-right';

/** The scrollbar, written hidden: its child scrolls sideways and its grandchild takes the table's scrollWidth. */
export const TABLE_SCROLL_BAR_HTML =
    `<div class="${TABLE_SCROLL_BAR_CLASS}" hidden aria-hidden="true"><div tabindex="-1"><div></div></div></div>\n`;

/**
 * Source of the function that decides, from a table's scrollLeft, scrollWidth and clientWidth,
 * whether it overflows and has more to its left and to its right. webview/table-scroll-hint.ts
 * decides the same way (compared by a unit test).
 */
export const TABLE_SCROLL_EDGES_FUNCTION = `function tableScrollEdges(left, width, client) {
    var over = width > client + 1;
    return { over: over, left: over && left > 1, right: over && left < width - client - 1 };
  }`;

/**
 * Text of the script put in exported HTML and the revision preview (ASCII only, LF line ends, no
 * comments). It goes between `<script>` and `</script>` as it is, with no line break or space
 * added, or its hash would not match. A second run (the same text in the document's raw HTML)
 * finds the `Symbol.for` key on `document` and does nothing.
 */
export const TABLE_SCROLL_SCRIPT = `(function () {
  "use strict";
  var doc = document;
  var key = Symbol.for("table-scroll-frame");
  if (doc[key]) return;
  doc[key] = true;
  var get = function (proto, name) { return Object.getOwnPropertyDescriptor(proto, name).get; };
  var D = Document.prototype;
  var E = Element.prototype;
  var readyState = get(D, "readyState");
  var documentElement = get(D, "documentElement");
  var querySelectorAll = D.querySelectorAll;
  var addEventListener = EventTarget.prototype.addEventListener;
  var matches = E.matches;
  var toggleAttribute = E.toggleAttribute;
  var getBoundingClientRect = E.getBoundingClientRect;
  var childElementCount = get(E, "childElementCount");
  var firstElementChild = get(E, "firstElementChild");
  var nextElementSibling = get(E, "nextElementSibling");
  var scrollWidth = get(E, "scrollWidth");
  var clientWidth = get(E, "clientWidth");
  var clientHeight = get(E, "clientHeight");
  var scrollLeft = Object.getOwnPropertyDescriptor(E, "scrollLeft");
  var style = get(HTMLElement.prototype, "style");
  ${TABLE_SCROLL_EDGES_FUNCTION}
  var byScroller = new Map();
  var byTable = new Map();
  var byChild = new Map();
  var recorded = new Set();
  var dirty = new Set();
  var barCheck = false;
  var pending = 0;
  var schedule = function () {
    if (pending === 0) pending = requestAnimationFrame(run);
  };
  var show = function (entry, on) {
    if (entry.shown === on) return;
    entry.shown = on;
    toggleAttribute.call(entry.bar, "hidden", !on);
  };
  var sync = function (element, left) {
    var now = scrollLeft.get.call(element);
    if (Number.isFinite(left) && Number.isFinite(now) && Math.abs(now - left) >= 1) scrollLeft.set.call(element, left);
  };
  var writeBar = function (entry, left) {
    var before = scrollLeft.get.call(entry.child);
    sync(entry.child, left);
    var after = scrollLeft.get.call(entry.child);
    if (after !== before) entry.barWritten = after;
  };
  var readBar = function (entry) {
    var left = scrollLeft.get.call(entry.child);
    var written = left === entry.barWritten;
    entry.barWritten = NaN;
    if (!entry.shown || written) return;
    var before = scrollLeft.get.call(entry.scroller);
    sync(entry.scroller, left);
    var after = scrollLeft.get.call(entry.scroller);
    if (after !== before) entry.tableWritten = after;
  };
  var measure = function (entry) {
    var left = scrollLeft.get.call(entry.scroller);
    var width = scrollWidth.call(entry.scroller);
    var client = clientWidth.call(entry.scroller);
    if (!Number.isFinite(left) || !Number.isFinite(width) || !Number.isFinite(client)) return null;
    return { left: left, width: width, client: client };
  };
  var apply = function (entry, size) {
    var edges = size ? tableScrollEdges(size.left, size.width, size.client) : { over: false, left: false, right: false };
    toggleAttribute.call(entry.frame, "data-table-more-left", edges.left);
    toggleAttribute.call(entry.frame, "data-table-more-right", edges.right);
    if (size) style.call(entry.grand).width = size.width + "px";
    entry.over = edges.over;
    if (!edges.over) show(entry, false);
  };
  var run = function () {
    pending = 0;
    var list = Array.from(dirty);
    dirty.clear();
    var sizes = list.map(function (entry) {
      try { return measure(entry); } catch (e) { return null; }
    });
    var bars = [];
    if (barCheck || list.length > 0) {
      barCheck = false;
      var bottom = clientHeight.call(documentElement.call(doc));
      recorded.forEach(function (entry) {
        try {
          var rect = getBoundingClientRect.call(entry.scroller);
          var on = Number.isFinite(bottom) && rect.top <= bottom - 40 && rect.bottom > bottom;
          bars.push({ entry: entry, on: on, left: scrollLeft.get.call(entry.scroller) });
        } catch (e) {}
      });
    }
    list.forEach(function (entry, i) {
      try { apply(entry, sizes[i]); } catch (e) {}
    });
    bars.forEach(function (bar) {
      try {
        var on = bar.entry.over && bar.on;
        var opened = on && !bar.entry.shown;
        show(bar.entry, on);
        if (opened) writeBar(bar.entry, bar.left);
      } catch (e) {}
    });
  };
  var resizeObserver = new ResizeObserver(function (records) {
    for (var i = 0; i < records.length; i++) {
      var entry = byScroller.get(records[i].target) || byTable.get(records[i].target);
      if (entry) dirty.add(entry);
    }
    schedule();
  });
  var intersectionObserver = new IntersectionObserver(function (records) {
    for (var i = 0; i < records.length; i++) {
      var entry = byScroller.get(records[i].target);
      if (!entry) continue;
      if (records[i].isIntersecting) recorded.add(entry);
      else {
        recorded.delete(entry);
        show(entry, false);
      }
    }
    barCheck = true;
    schedule();
  }, { root: doc, rootMargin: "0px 0px -40px 0px" });
  var add = function (frame) {
    if (!(frame instanceof HTMLDivElement) || childElementCount.call(frame) !== 2) return;
    var scroller = firstElementChild.call(frame);
    if (!(scroller instanceof HTMLDivElement || scroller instanceof HTMLTableElement)) return;
    var bar = nextElementSibling.call(scroller);
    if (!(bar instanceof HTMLDivElement) || !matches.call(bar, ".table-scroll-bar")) return;
    var child = firstElementChild.call(bar);
    if (!(child instanceof HTMLDivElement)) return;
    var grand = firstElementChild.call(child);
    if (!(grand instanceof HTMLDivElement) || byScroller.has(scroller)) return;
    var entry = { frame: frame, scroller: scroller, bar: bar, child: child, grand: grand, over: false, shown: false, barWritten: NaN, tableWritten: NaN };
    toggleAttribute.call(bar, "hidden", true);
    byScroller.set(scroller, entry);
    byChild.set(child, entry);
    resizeObserver.observe(scroller);
    var table = scroller instanceof HTMLTableElement ? scroller : firstElementChild.call(scroller);
    if (table instanceof HTMLTableElement && table !== scroller) {
      byTable.set(table, entry);
      resizeObserver.observe(table);
    }
    intersectionObserver.observe(scroller);
    dirty.add(entry);
  };
  var onScroll = function (event) {
    var target = event.target;
    if (target === doc) {
      barCheck = true;
      schedule();
      return;
    }
    var entry = byScroller.get(target);
    if (entry) {
      try {
        var size = measure(entry);
        var written = !!size && size.left === entry.tableWritten;
        entry.tableWritten = NaN;
        apply(entry, size);
        if (entry.shown && size && !written) writeBar(entry, size.left);
      } catch (e) {}
      return;
    }
    entry = byChild.get(target);
    if (entry) {
      try { readBar(entry); } catch (e) {}
    }
  };
  var start = function () {
    var frames = querySelectorAll.call(doc, ".table-scroll-frame");
    for (var i = 0; i < frames.length; i++) {
      try { add(frames[i]); } catch (e) {}
    }
    addEventListener.call(doc, "scroll", onScroll, { capture: true, passive: true });
    addEventListener.call(window, "resize", function () {
      barCheck = true;
      schedule();
    }, { passive: true });
    schedule();
  };
  if (readyState.call(doc) === "loading") addEventListener.call(doc, "DOMContentLoaded", start);
  else start();
})();`;
