/*
 * list-core.js — parsing and editing for Eric's markdown lists.
 *
 * The .md files are the source of truth and Eric's wording and ordering carry
 * meaning, so everything here is deliberately line-level surgery: we keep the
 * original array of lines and rewrite only the lines we are asked to change.
 * Nothing ever regenerates a file from a parsed model.
 *
 * Open tasks are plain bullets, "- send the invoice", and that is what the app
 * writes. An older "- [ ] renew the domain" still reads as an open task. The
 * only box the app adds to a live list is "[x]" on a ticked sub-step.
 *
 * Loadable as a plain <script> (exposes window.ListCore) or via require().
 */
var ListCore = (function () {
  'use strict';

  // indent, checkbox state (undefined when the bullet has no checkbox), text
  var TASK = /^(\s*)-\s+(?:\[([ xX])\]\s*)?(.*)$/;
  var HEAD = /^(#{1,6})\s+(.*)$/;
  var DONE_ENTRY = /^\s*-\s+\[[ xX]\]/;

  function isChecked(box) {
    return box ? box.toLowerCase() === 'x' : false;
  }

  /* ---------- reading ---------- */

  // Ordered list of headings, tasks (with their children) and notes for
  // rendering. A task's children are the more-indented bullets that follow it
  // directly; a blank line or a line of prose ends the block, which is exactly
  // the block applyComplete moves. Lines that aren't headings or bullets come
  // through as read-only notes so the app shows everything the file holds.
  // Mutations work on the raw lines, so those lines are never touched.
  function buildModel(text) {
    var lines = String(text).split('\n');
    var nodes = [];
    var currentTop = null;
    var seen = {};

    for (var i = 0; i < lines.length; i++) {
      var h = HEAD.exec(lines[i]);
      if (h) {
        // The level-1 heading is the file title; level 2+ are section dividers.
        if (h[1].length > 1) nodes.push({ type: 'heading', text: h[2], line: i, gap: gapAbove(lines, i) });
        currentTop = null;
        continue;
      }
      var m = TASK.exec(lines[i]);
      if (!m) {
        currentTop = null;
        var note = lines[i].trim();
        if (note && !/^<!--.*-->$/.test(note)) {
          nodes.push({
            type: 'note', text: note, rule: /^(\*{3,}|-{3,}|_{3,})$/.test(note), line: i, gap: gapAbove(lines, i)
          });
        }
        continue;
      }

      var item = {
        type: 'task',
        line: i,
        gap: gapAbove(lines, i),
        indent: m[1].length,
        hasBox: m[2] !== undefined,
        checked: isChecked(m[2]),
        text: m[3],
        children: []
      };
      // Which one this is among lines with the same indent and text, so two
      // tasks with the same wording can be told apart.
      var key = item.indent + '\u0000' + item.text;
      item.nth = seen[key] || 0;
      seen[key] = item.nth + 1;

      if (!currentTop || item.indent <= currentTop.indent) {
        nodes.push(item);
        currentTop = item;
      } else {
        currentTop.children.push(item);
      }
    }
    return { lines: lines, nodes: nodes };
  }

  // A blank line above is how the files separate one group of tasks from the next.
  function gapAbove(lines, i) { return i > 0 && lines[i - 1].trim() === ''; }

  // Tasks are addressed by (indent, text) rather than line number: line numbers
  // shift as soon as anything else edits the file, and a queued intent may be
  // replayed against content fetched minutes later.
  // `nth` picks between tasks that share an indent and wording (0 = the first).
  function findTaskLine(lines, indent, text, nth) {
    nth = nth || 0;
    for (var i = 0; i < lines.length; i++) {
      var m = TASK.exec(lines[i]);
      if (m && m[1].length === indent && m[3] === text && nth-- === 0) return i;
    }
    return -1;
  }

  // The address of the task on a given line: { indent, text, nth }.
  function refAt(text, line) {
    var lines = String(text).split('\n');
    var m = TASK.exec(lines[line]);
    if (!m) return null;
    var nth = 0;
    for (var i = 0; i < line; i++) {
      var o = TASK.exec(lines[i]);
      if (o && o[1].length === m[1].length && o[3] === m[3]) nth++;
    }
    return { indent: m[1].length, text: m[3], nth: nth };
  }

  // A task's block is its own line plus the deeper bullets directly under it.
  function blockEnd(lines, i) {
    var indent = TASK.exec(lines[i])[1].length;
    var j = i;
    while (j + 1 < lines.length) {
      var m = TASK.exec(lines[j + 1]);
      if (!m || m[1].length <= indent) break;
      j++;
    }
    return j;
  }

  function today(d) {
    d = d || new Date();
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  /* ---------- writing ---------- */

  // New items become the first task of the file's first section, so a fresh
  // capture is the first thing you see and it lands in the section you actually
  // work from — "## This week" in work.md. Files without sections (home.md) get
  // the item straight under the title.
  //
  // Finding that spot means descending from the title into a nested subheading,
  // but never stepping across a sibling one: a loop that simply skipped every
  // heading and blank line would sail past an *empty* "## This week" and drop the
  // item into "## Priorities", because siblings look like more of the same run.
  // Only a strictly greater depth counts as descending.
  function firstTaskSlot(lines) {
    var at = 0, depth = 0, i = 0, h;
    for (; i < lines.length; i++) {
      h = HEAD.exec(lines[i]);
      if (h) { depth = h[1].length; at = ++i; break; }
      if (lines[i].trim() !== '') return 0;  // content before any heading
    }
    for (; i < lines.length; i++) {
      if (lines[i].trim() === '') continue;
      h = HEAD.exec(lines[i]);
      if (!h || h[1].length <= depth) break;
      depth = h[1].length;
      at = i + 1;
    }
    return at;
  }

  function applyAdd(text, taskText) {
    return insertFirst(text, ['- ' + taskText]);
  }

  function insertFirst(text, block) {
    var lines = String(text).split('\n');
    var at = firstTaskSlot(lines);
    var inserted = block.slice();
    var rest = lines.slice(at);
    // Keep a blank line between the new item and a section heading below it.
    if (rest.length && HEAD.test(rest[0])) inserted.push('');
    return lines.slice(0, at).concat(inserted, rest).join('\n');
  }

  // Returns the new text, or null when the task is no longer in the file
  // (it was finished or reworded somewhere else in the meantime) so the caller can skip.
  //
  // `want` is the desired end state rather than "flip it", which makes replaying
  // a queued toggle idempotent — a blind flip could double-apply after a
  // conflict retry.
  function applyToggle(text, indent, taskText, want, nth) {
    var lines = String(text).split('\n');
    var i = findTaskLine(lines, indent, taskText, nth);
    if (i < 0) return null;
    var m = TASK.exec(lines[i]);
    var tick = typeof want === 'boolean' ? want : !isChecked(m[2]);
    // Indent and text are carried across byte-for-byte. Open items are plain
    // bullets: only a ticked sub-step carries a box, "[x]", because that is the
    // smallest mark that can record it. Unticking takes the box away again.
    lines[i] = m[1] + (tick ? '- [x] ' : '- ') + m[3];
    return lines.join('\n');
  }

  // Completing a task removes it *and its sub-steps* from the live file and
  // moves the whole block to archive/done.md, so sub-steps aren't silently
  // discarded. Returns null if the task isn't there any more. `indent` is the
  // task's own indentation — 0 unless it sits under a line of prose.
  function applyComplete(sourceText, doneText, taskText, dateStr, indent, nth) {
    indent = indent || 0;
    var lines = String(sourceText).split('\n');
    var i = findTaskLine(lines, indent, taskText, nth);
    if (i < 0) return null;

    var j = blockEnd(lines, i);
    var block = lines.slice(i, j + 1);
    var kept = withoutBlock(lines, i, j);

    // Two spaces after the date, matching the existing entries in done.md.
    var entry = ['- [x] ' + dateStr + '  ' + taskText];
    for (var k = 1; k < block.length; k++) entry.push(block[k].slice(indent));

    return { source: kept.join('\n'), done: prependDone(doneText, entry) };
  }

  function withoutBlock(lines, i, j) {
    var kept = lines.slice(0, i).concat(lines.slice(j + 1));
    // Removing a block from between two blank lines would leave a double blank.
    if (i > 0 && i < kept.length && kept[i - 1].trim() === '' && kept[i].trim() === '') {
      kept.splice(i, 1);
    }
    return kept;
  }

  /* ---------- rearranging ---------- */

  // Everything here returns { text, line } — the new file and where the task
  // ended up — or null when the task is gone or the move isn't possible (already
  // first, nothing to nest under…). Null is a no-op, never an error.

  function blank(l) { return l.trim() === ''; }

  // Up/down by one step: the task swaps places with the nearest thing above or
  // below it. For a top-level task that is the next sibling block, note or
  // section heading, and any blank lines in between stay exactly where they
  // were — blank lines don't show in the app, so every step is a visible one and
  // the file's spacing survives. A sub-item only swaps with its direct siblings,
  // so it stays inside the task it belongs to.
  function applyMove(text, indent, taskText, nth, dir) {
    var lines = String(text).split('\n');
    var i = findTaskLine(lines, indent, taskText, nth);
    if (i < 0) return null;
    var j = blockEnd(lines, i);
    var block = lines.slice(i, j + 1);
    var m, out;

    if (dir < 0) {
      var e = i - 1;
      while (e >= 0 && blank(lines[e])) e--;
      if (e < 0 || (indent > 0 && e !== i - 1)) return null;
      var to = e;
      m = TASK.exec(lines[e]);
      if (m) {
        if (m[1].length < indent) return null;           // that's its parent
        while (to > 0 && TASK.exec(lines[to])[1].length > indent) {
          var up = TASK.exec(lines[to - 1]);
          if (!up || up[1].length < indent) break;
          to--;
        }
      } else {
        var h = HEAD.exec(lines[e]);
        if (indent > 0 || (h && h[1].length === 1)) return null;  // never above the title
      }
      out = lines.slice(0, to).concat(block, lines.slice(e + 1, i), lines.slice(to, e + 1), lines.slice(j + 1));
      return { text: out.join('\n'), line: to };
    }

    var s = j + 1, end;
    while (s < lines.length && blank(lines[s])) s++;
    if (s >= lines.length || (indent > 0 && s !== j + 1)) return null;
    m = TASK.exec(lines[s]);
    if (m) {
      if (m[1].length < indent) return null;             // end of its parent's sub-items
      end = blockEnd(lines, s);
    } else {
      if (indent > 0) return null;
      end = s;
    }
    out = lines.slice(0, i).concat(lines.slice(s, end + 1), lines.slice(j + 1, s), block, lines.slice(end + 1));
    return { text: out.join('\n'), line: i + (end - j) };
  }

  // dir > 0: nest the task (and its own sub-items) under the bullet above it,
  // closing up any blank lines between them so it really is part of that block.
  // dir < 0: lift it out one level. It lands just after the task it was under,
  // below that task's remaining sub-items, so they don't end up nested under it.
  function applyIndent(text, indent, taskText, nth, dir) {
    var lines = String(text).split('\n');
    var i = findTaskLine(lines, indent, taskText, nth);
    if (i < 0) return null;
    var j = blockEnd(lines, i), m, block, out;

    if (dir > 0) {
      var p = i - 1;
      while (p >= 0 && blank(lines[p])) p--;
      m = p >= 0 ? TASK.exec(lines[p]) : null;
      if (!m || m[1].length < indent) return null;       // nothing above to nest under
      block = lines.slice(i, j + 1).map(function (l) { return '  ' + l; });
      out = lines.slice(0, p + 1).concat(block, lines.slice(p + 1, i), lines.slice(j + 1));
      return { text: out.join('\n'), line: p + 1 };
    }

    if (indent < 2) return null;
    var end = j;
    while (end + 1 < lines.length) {
      m = TASK.exec(lines[end + 1]);
      if (!m || m[1].length < indent) break;
      end++;
    }
    block = lines.slice(i, j + 1).map(function (l) { return l.slice(2); });
    out = lines.slice(0, i).concat(lines.slice(j + 1, end + 1), block, lines.slice(end + 1));
    return { text: out.join('\n'), line: i + (end - j) };
  }

  // Deleting takes the task's sub-items with it, the same block completing moves.
  function applyDelete(text, indent, taskText, nth) {
    var lines = String(text).split('\n');
    var i = findTaskLine(lines, indent, taskText, nth);
    if (i < 0) return null;
    return { text: withoutBlock(lines, i, blockEnd(lines, i)).join('\n'), line: -1 };
  }

  function oneLine(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }

  // Rewording keeps the indent, the bullet style and the checkbox as they were.
  function applyEdit(text, indent, taskText, nth, newText) {
    newText = oneLine(newText);
    var lines = String(text).split('\n');
    var i = findTaskLine(lines, indent, taskText, nth);
    if (i < 0 || !newText || newText === taskText) return null;
    var m = TASK.exec(lines[i]);
    lines[i] = m[1] + '- ' + (m[2] !== undefined ? '[' + m[2] + '] ' : '') + newText;
    return { text: lines.join('\n'), line: i };
  }

  // A new sub-item goes at the end of the task's block.
  function applyAddSub(text, indent, taskText, nth, newText) {
    newText = oneLine(newText);
    var lines = String(text).split('\n');
    var i = findTaskLine(lines, indent, taskText, nth);
    if (i < 0 || !newText) return null;
    var j = blockEnd(lines, i);
    lines.splice(j + 1, 0, new Array(indent + 3).join(' ') + '- ' + newText);
    return { text: lines.join('\n'), line: i };
  }

  /* ---------- placing: drag and drop, and new lines below ---------- */

  // An indent is only how far in a line sits. These two say which indents make
  // sense at a given spot, in spaces, read off the lines already there so a file
  // that indents by four keeps indenting by four.

  // Where a new line directly under line i belongs: level with the line's own
  // sub-items if it has any, otherwise level with the line itself.
  function belowIndent(text, i) {
    var lines = String(text).split('\n');
    var own = TASK.exec(lines[i])[1].length;
    var next = i + 1 < lines.length ? TASK.exec(lines[i + 1]) : null;
    return next && next[1].length > own ? next[1].length : own;
  }

  // The indents a line dropped right after `line` could take, smallest first:
  // one step in, level with it, or level with anything it sits under. Lines
  // from..to (the block being moved) are looked past.
  function indentChoices(text, line, from, to) {
    var lines = String(text).split('\n');
    var m = TASK.exec(lines[line]);
    if (!m) return [0];
    var cur = m[1].length, out = [cur + 2, cur];
    for (var p = line - 1; p >= 0 && cur > 0; p--) {
      if (from !== undefined && p >= from && p <= to) continue;
      m = TASK.exec(lines[p]);
      if (!m) break;
      if (m[1].length < cur) { cur = m[1].length; out.push(cur); }
    }
    return out.sort(function (a, b) { return a - b; });
  }

  // A drop target is named by the exact line it sits next to, plus which one it
  // is among identical lines — counted without the block being moved, so the
  // name still fits once that block has been lifted out.
  function anchorFor(text, line, from, to) {
    var lines = String(text).split('\n'), nth = 0;
    for (var p = 0; p < line; p++) {
      if ((p < from || p > to) && lines[p] === lines[line]) nth++;
    }
    return { raw: lines[line], nth: nth };
  }

  // Move a task (and the lines indented under it) to just after or just before
  // another line, at a new indent. Everything else stays where it was.
  function applyPlace(text, indent, taskText, nth, anchor, mode, newIndent) {
    var lines = String(text).split('\n');
    var i = findTaskLine(lines, indent, taskText, nth);
    if (i < 0 || !anchor) return null;
    var j = blockEnd(lines, i), n = anchor.nth || 0, k = -1, p;
    for (p = 0; p < lines.length; p++) {
      if ((p < i || p > j) && lines[p] === anchor.raw && n-- === 0) { k = p; break; }
    }
    if (k < 0) return null;

    var d = (newIndent || 0) - indent;
    var block = lines.slice(i, j + 1).map(function (l) {
      return d >= 0 ? new Array(d + 1).join(' ') + l : l.slice(-d);
    });
    var kept = lines.slice(0, i).concat(lines.slice(j + 1));
    var pos = k < i ? k : k - block.length;
    if (i > 0 && i < kept.length && blank(kept[i - 1]) && blank(kept[i])) {
      kept.splice(i, 1);
      if (pos > i) pos--;
    }
    var at = mode === 'before' ? pos : pos + 1;
    // Dropped above a section heading: keep the heading set off by a blank line.
    if (mode === 'before' && HEAD.test(kept[pos])) block.push('');
    var out = kept.slice(0, at).concat(block, kept.slice(at)).join('\n');
    return out === String(text) ? null : { text: out, line: at };
  }

  // A new line directly below a task. With no indent given it lines up with the
  // task's sub-items if it has any, otherwise with the task.
  function applyAddAfter(text, indent, taskText, nth, newText, newIndent) {
    newText = oneLine(newText);
    var lines = String(text).split('\n');
    var i = findTaskLine(lines, indent, taskText, nth);
    if (i < 0 || !newText) return null;
    if (typeof newIndent !== 'number') newIndent = belowIndent(text, i);
    lines.splice(i + 1, 0, new Array(newIndent + 1).join(' ') + '- ' + newText);
    return { text: lines.join('\n'), line: i + 1 };
  }

  // One entry point for the single-file edits above, used both to apply a
  // queued intent and to ask "would this do anything?" before offering it.
  function applyOp(text, it) {
    switch (it.type) {
      case 'move': return applyMove(text, it.indent, it.text, it.nth, it.dir);
      case 'indent': return applyIndent(text, it.indent, it.text, it.nth, it.dir);
      case 'delete': return applyDelete(text, it.indent, it.text, it.nth);
      case 'edit': return applyEdit(text, it.indent, it.text, it.nth, it.newText);
      case 'addsub': return applyAddSub(text, it.indent, it.text, it.nth, it.newText);
      case 'addafter': return applyAddAfter(text, it.indent, it.text, it.nth, it.newText, it.newIndent);
      case 'place': return applyPlace(text, it.indent, it.text, it.nth, it.anchor, it.mode, it.newIndent);
    }
    return null;
  }

  function prependDone(doneText, entryLines) {
    var lines = String(doneText).split('\n');
    for (var i = 0; i < lines.length; i++) {
      if (DONE_ENTRY.test(lines[i])) {
        // Newest at the top, above the previous most-recent entry.
        return lines.slice(0, i).concat(entryLines, lines.slice(i)).join('\n');
      }
    }
    // No entries yet: append after the header prose, keeping one blank line.
    var out = lines.slice();
    while (out.length && out[out.length - 1].trim() === '') out.pop();
    out.push('');
    return out.concat(entryLines, ['']).join('\n');
  }

  /* ---------- the done pile ---------- */

  var DATED = /^(\d{4}-\d{2}-\d{2})\s+(.*)$/;

  // A done entry's text is "YYYY-MM-DD  the thing". Entries written by hand may
  // have no date, in which case the whole text is the task.
  function splitDone(entryText) {
    var m = DATED.exec(entryText);
    return m ? { date: m[1], text: m[2].trim() } : { date: '', text: String(entryText).trim() };
  }

  // Putting a finished task back: its entry (and the sub-steps under it) leaves
  // the done pile and becomes the first task of the target list, as a plain
  // open bullet without the date. Sub-steps keep whatever ticks they had.
  // Returns { done, target }, or null when the entry is gone or has no text.
  function applyRestore(doneText, targetText, indent, entryText, nth) {
    var lines = String(doneText).split('\n');
    var i = findTaskLine(lines, indent, entryText, nth);
    if (i < 0) return null;
    var task = splitDone(entryText).text;
    if (!task) return null;
    var j = blockEnd(lines, i);
    var block = ['- ' + task];
    for (var k = i + 1; k <= j; k++) block.push(lines[k].slice(indent));
    return {
      done: withoutBlock(lines, i, j).join('\n'),
      target: insertFirst(targetText, block)
    };
  }

  /* ---------- intents ---------- */

  // An intent is a description of what the user meant, not a diff. Intents are
  // queued in localStorage and replayed against freshly fetched text, which is
  // what makes conflict retry correct. Intents whose target has vanished are
  // skipped rather than throwing.
  function applyIntent(files, intent) {
    var out = {}, r;
    for (var k in files) out[k] = files[k];
    if (intent.type === 'add') {
      out[intent.file] = applyAdd(out[intent.file], intent.text);
    } else if (intent.type === 'toggle') {
      r = applyToggle(out[intent.file], intent.indent, intent.text, intent.checked, intent.nth);
      if (r !== null) out[intent.file] = r;
    } else if (intent.type === 'complete') {
      r = applyComplete(out[intent.file], out.done, intent.text, intent.date, intent.indent, intent.nth);
      if (r) { out[intent.file] = r.source; out.done = r.done; }
    } else if (intent.type === 'restore') {
      // `file` is always the done pile here; `to` is the list it goes back to.
      r = typeof out[intent.to] === 'string' && intent.to !== 'done'
        ? applyRestore(out.done, out[intent.to], intent.indent, intent.text, intent.nth) : null;
      if (r) { out.done = r.done; out[intent.to] = r.target; }
    } else {
      r = applyOp(out[intent.file], intent);
      if (r) out[intent.file] = r.text;
    }
    return out;
  }

  function applyIntents(files, intents) {
    var out = files;
    for (var i = 0; i < intents.length; i++) out = applyIntent(out, intents[i]);
    return out;
  }

  return {
    TASK: TASK,
    HEAD: HEAD,
    buildModel: buildModel,
    findTaskLine: findTaskLine,
    refAt: refAt,
    belowIndent: belowIndent,
    indentChoices: indentChoices,
    anchorFor: anchorFor,
    applyOp: applyOp,
    today: today,
    applyAdd: applyAdd,
    applyToggle: applyToggle,
    applyComplete: applyComplete,
    applyRestore: applyRestore,
    splitDone: splitDone,
    prependDone: prependDone,
    applyIntent: applyIntent,
    applyIntents: applyIntents
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = ListCore;
