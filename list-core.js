/*
 * list-core.js — parsing and editing for Eric's markdown lists.
 *
 * The .md files are the source of truth and Eric's wording and ordering carry
 * meaning, so everything here is deliberately line-level surgery: we keep the
 * original array of lines and rewrite only the lines we are asked to change.
 * Nothing ever regenerates a file from a parsed model.
 *
 * Two formats coexist in the live files and both mean "open task":
 *   - plain bullet          "- send the invoice"
 *   - checkbox bullet       "- [ ] renew the domain"
 * A checkbox-only parser would silently drop about half of work.md.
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

    for (var i = 0; i < lines.length; i++) {
      var h = HEAD.exec(lines[i]);
      if (h) {
        // The level-1 heading is the file title; level 2+ are section dividers.
        if (h[1].length > 1) nodes.push({ type: 'heading', text: h[2] });
        currentTop = null;
        continue;
      }
      var m = TASK.exec(lines[i]);
      if (!m) {
        currentTop = null;
        var note = lines[i].trim();
        if (note && !/^<!--.*-->$/.test(note)) {
          nodes.push({ type: 'note', text: note, rule: /^(\*{3,}|-{3,}|_{3,})$/.test(note) });
        }
        continue;
      }

      var item = {
        type: 'task',
        line: i,
        indent: m[1].length,
        hasBox: m[2] !== undefined,
        checked: isChecked(m[2]),
        text: m[3],
        children: []
      };

      if (!currentTop || item.indent <= currentTop.indent) {
        nodes.push(item);
        currentTop = item;
      } else {
        currentTop.children.push(item);
      }
    }
    return { lines: lines, nodes: nodes };
  }

  // Tasks are addressed by (indent, text) rather than line number: line numbers
  // shift as soon as anything else edits the file, and a queued intent may be
  // replayed against content fetched minutes later.
  function findTaskLine(lines, indent, text) {
    for (var i = 0; i < lines.length; i++) {
      var m = TASK.exec(lines[i]);
      if (m && m[1].length === indent && m[3] === text) return i;
    }
    return -1;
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
    var lines = String(text).split('\n');
    var at = firstTaskSlot(lines);
    var inserted = ['- [ ] ' + taskText];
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
  function applyToggle(text, indent, taskText, want) {
    var lines = String(text).split('\n');
    var i = findTaskLine(lines, indent, taskText);
    if (i < 0) return null;
    var m = TASK.exec(lines[i]);
    var next = (typeof want === 'boolean' ? want : !isChecked(m[2])) ? 'x' : ' ';
    // Indent and text are carried across byte-for-byte. A plain bullet gains a
    // checkbox here, which is the smallest edit that can record the state.
    lines[i] = m[1] + '- [' + next + '] ' + m[3];
    return lines.join('\n');
  }

  // Completing a task removes it *and its sub-steps* from the live file and
  // moves the whole block to archive/done.md, so sub-steps aren't silently
  // discarded. Returns null if the task isn't there any more. `indent` is the
  // task's own indentation — 0 unless it sits under a line of prose.
  function applyComplete(sourceText, doneText, taskText, dateStr, indent) {
    indent = indent || 0;
    var lines = String(sourceText).split('\n');
    var i = findTaskLine(lines, indent, taskText);
    if (i < 0) return null;

    // The block runs to the last consecutively-following deeper bullet.
    var j = i;
    while (j + 1 < lines.length) {
      var m = TASK.exec(lines[j + 1]);
      if (!m || m[1].length <= indent) break;
      j++;
    }

    var block = lines.slice(i, j + 1);
    var kept = lines.slice(0, i).concat(lines.slice(j + 1));
    // Removing a block from between two blank lines would leave a double blank.
    if (i > 0 && i < kept.length && kept[i - 1].trim() === '' && kept[i].trim() === '') {
      kept.splice(i, 1);
    }

    // Two spaces after the date, matching the existing entries in done.md.
    var entry = ['- [x] ' + dateStr + '  ' + taskText];
    for (var k = 1; k < block.length; k++) entry.push(block[k].slice(indent));

    return { source: kept.join('\n'), done: prependDone(doneText, entry) };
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

  /* ---------- intents ---------- */

  // An intent is a description of what the user meant, not a diff. Intents are
  // queued in localStorage and replayed against freshly fetched text, which is
  // what makes conflict retry correct. Intents whose target has vanished are
  // skipped rather than throwing.
  function applyIntent(files, intent) {
    var out = { work: files.work, home: files.home, done: files.done };
    var r;
    if (intent.type === 'add') {
      out[intent.file] = applyAdd(out[intent.file], intent.text);
    } else if (intent.type === 'toggle') {
      r = applyToggle(out[intent.file], intent.indent, intent.text, intent.checked);
      if (r !== null) out[intent.file] = r;
    } else if (intent.type === 'complete') {
      r = applyComplete(out[intent.file], out.done, intent.text, intent.date, intent.indent);
      if (r) { out[intent.file] = r.source; out.done = r.done; }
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
    today: today,
    applyAdd: applyAdd,
    applyToggle: applyToggle,
    applyComplete: applyComplete,
    prependDone: prependDone,
    applyIntent: applyIntent,
    applyIntents: applyIntents
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = ListCore;
