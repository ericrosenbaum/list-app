/*
 * test-core.js — checks that editing a list file changes ONLY the intended lines.
 *
 * This is the guard that matters. CLAUDE.md forbids reorganising or rewriting the
 * list, and the files mix plain bullets with checkbox bullets, so the risk isn't
 * "the UI looks wrong", it's "a round trip quietly mangles Eric's file".
 *
 * Every assertion is a full line-level diff of before vs after, so any stray
 * change anywhere in the file fails the test.
 *
 * The inline fixtures are invented, not copied from the list. They mirror its
 * *shapes* — mixed bullet styles, checkbox children under plain-bullet parents,
 * em dashes, blank-line separated groups — because this file is served to the
 * browser and therefore ends up in the public app repo. Real content is only
 * ever read from disk by the node run below, which is never published.
 *
 * Run in node:     node app/test-core.js        (also checks the real .md files)
 * Run in browser:  app/index.html?selftest=1    (inline fixtures only)
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
    if (require.main === module) api.main();
  } else {
    root.ListCoreTests = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var Core = typeof module !== 'undefined' && module.exports
    ? require('./list-core.js')
    : ListCore;

  /* ---------- tiny test harness ---------- */

  var results = [];
  function test(name, fn) {
    try { fn(); results.push({ name: name, ok: true }); }
    catch (e) { results.push({ name: name, ok: false, msg: e.message }); }
  }
  function eq(actual, expected, what) {
    var a = JSON.stringify(actual), b = JSON.stringify(expected);
    if (a !== b) throw new Error((what || 'mismatch') + '\n  expected ' + b + '\n  actual   ' + a);
  }
  function ok(cond, what) { if (!cond) throw new Error(what || 'expected truthy'); }

  // Minimal LCS diff over lines. Returns entries like "-old line" / "+new line",
  // so an expected diff of ["+- [ ] thing"] literally means "one line was added
  // and nothing else in the file moved".
  function diff(beforeText, afterText) {
    var a = String(beforeText).split('\n'), b = String(afterText).split('\n');
    var n = a.length, m = b.length, i, j;
    var dp = [];
    for (i = 0; i <= n; i++) { dp.push(new Array(m + 1)); dp[i][m] = 0; }
    for (j = 0; j <= m; j++) dp[n][j] = 0;
    for (i = n - 1; i >= 0; i--) {
      for (j = m - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    var out = []; i = 0; j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) out.push('-' + a[i++]);
      else out.push('+' + b[j++]);
    }
    while (i < n) out.push('-' + a[i++]);
    while (j < m) out.push('+' + b[j++]);
    return out;
  }

  /* ---------- fixtures (invented content, real structure) ---------- */

  // Shaped like work.md: a plain-bullet parent with checkbox children, a checkbox
  // parent with checkbox children, plain-bullet children, em dashes, quotes,
  // blank-line separated groups, and a trailing blank line.
  var WORK = [
    '# Work',
    '',
    '## This week',
    '- send the invoice',
    '- draft the newsletter',
    '  - outline the sections',
    '- plan the workshop demo',
    '  - [ ] "Nice work! Want to keep going?"',
    '  - [ ] add a back button',
    '',
    '## Priorities',
    '',
    '- quarterly planning',
    '  - [ ] write down 3-5 words for what "priority" means — rough list, 10 min',
    '  - decide on the criteria',
    '',
    '- [ ] roadmap concepts',
    '  - [ ] gather the open questions',
    '  - [ ] concept sketches',
    '',
    '- [ ] renew the domain',
    ''
  ].join('\n');

  // Shaped like home.md: no sections, tasks start right after the title.
  var HOME = [
    '# Home',
    '- ring the plumber back',
    '- [ ] book the dentist — ask about the referral',
    '- [ ] weekend trip — 14 Elm Row (walking distance)',
    '  - [ ] places to eat with kid options',
    ''
  ].join('\n');

  var DONE = [
    '# Done',
    '',
    'Completed items get moved here with the date they were finished (newest at top).',
    'This is the "wins" pile — proof that things got done.',
    '',
    '<!-- Format: - [x] YYYY-MM-DD  the thing you finished -->',
    '',
    '- [x] 2026-07-27  first sample entry',
    '- [x] 2026-07-27  second sample entry',
    ''
  ].join('\n');

  var DATE = '2026-07-30';

  /* ---------- parsing ---------- */

  test('parse keeps every line (no lossy round trip)', function () {
    [WORK, HOME, DONE].forEach(function (text) {
      eq(Core.buildModel(text).lines.join('\n'), text, 'round trip');
    });
  });

  test('plain bullets and checkbox bullets are both open tasks', function () {
    var top = Core.buildModel(WORK).nodes.filter(function (n) { return n.type === 'task'; });
    eq(top.map(function (t) { return t.text; }), [
      'send the invoice',
      'draft the newsletter',
      'plan the workshop demo',
      'quarterly planning',
      'roadmap concepts',
      'renew the domain'
    ], 'top-level tasks');
    // Exactly the mix that a checkbox-only parser would have dropped.
    eq(top.map(function (t) { return t.hasBox; }),
      [false, false, false, false, true, true], 'checkbox presence preserved');
  });

  test('checkbox children attach to a plain-bullet parent', function () {
    var top = Core.buildModel(WORK).nodes.filter(function (n) { return n.type === 'task'; });
    eq(top[2].children.map(function (c) { return c.text; }),
      ['"Nice work! Want to keep going?"', 'add a back button'], 'children of plain parent');
    eq(top[3].children.map(function (c) { return c.hasBox; }), [true, false], 'mixed children');
  });

  test('section headings are exposed, title heading is not', function () {
    var heads = Core.buildModel(WORK).nodes
      .filter(function (n) { return n.type === 'heading'; })
      .map(function (n) { return n.text; });
    eq(heads, ['This week', 'Priorities'], 'section headings');
    eq(Core.buildModel(HOME).nodes.filter(function (n) { return n.type === 'heading'; }), [], 'no sections in home');
  });

  test('prose and comments are not mistaken for tasks', function () {
    var texts = Core.buildModel(DONE).nodes
      .filter(function (n) { return n.type === 'task'; })
      .map(function (n) { return n.text; });
    eq(texts, ['2026-07-27  first sample entry', '2026-07-27  second sample entry'],
      'only the entries parse as tasks');
  });

  /* ---------- add ---------- */

  test('add becomes the first task of the first section', function () {
    var after = Core.applyAdd(WORK, 'book flights');
    eq(diff(WORK, after), ['+- [ ] book flights'], 'work add diff');
    // Directly under "## This week", above the section's existing first task.
    eq(after.split('\n').slice(2, 5),
      ['## This week', '- [ ] book flights', '- send the invoice'], 'position');
  });

  test('add to a file with no sections becomes the first task', function () {
    var after = Core.applyAdd(HOME, 'pick up prescription');
    eq(diff(HOME, after), ['+- [ ] pick up prescription'], 'home add diff');
    eq(after.split('\n')[1], '- [ ] pick up prescription', 'straight under the title');
  });

  test('add descends into the first section even with no blank line', function () {
    var tight = '# Work\n## This week\n- a\n';
    eq(diff(tight, Core.applyAdd(tight, 'new')), ['+- [ ] new'], 'no stray blank');
    eq(Core.applyAdd(tight, 'new'), '# Work\n## This week\n- [ ] new\n- a\n', 'exact text');
  });

  // The blank-line guard is still reachable: an empty first section followed by a
  // sibling heading would otherwise glue the new item to that heading.
  test('add keeps a blank line before an immediately following heading', function () {
    var empty = '# Work\n## This week\n## Priorities\n- a\n';
    eq(diff(empty, Core.applyAdd(empty, 'new')), ['+- [ ] new', '+'], 'blank inserted');
    eq(Core.applyAdd(empty, 'new'),
      '# Work\n## This week\n- [ ] new\n\n## Priorities\n- a\n', 'exact text');
  });

  test('add does not cross into a sibling section when the first one is empty', function () {
    var empty = '# Work\n\n## This week\n\n## Priorities\n- a\n';
    var after = Core.applyAdd(empty, 'new');
    eq(after.split('\n').slice(2, 5), ['## This week', '- [ ] new', ''], 'stays in This week');
    ok(after.indexOf('## Priorities\n- a') > -1, 'Priorities untouched');
  });

  test('add ignores a deeper heading that comes after real tasks', function () {
    var later = '# Work\n## This week\n- a\n### Notes\n- b\n';
    var after = Core.applyAdd(later, 'new');
    eq(diff(later, after), ['+- [ ] new'], 'one line');
    eq(after.split('\n')[2], '- [ ] new', 'above the first task, not under Notes');
  });

  test('add to a file with no heading goes to the very top', function () {
    var bare = '- a\n- b\n';
    eq(diff(bare, Core.applyAdd(bare, 'new')), ['+- [ ] new'], 'no-heading add');
  });

  test('two adds put the newest on top', function () {
    var after = Core.applyAdd(Core.applyAdd(HOME, 'first'), 'second');
    eq(after.split('\n').slice(1, 3), ['- [ ] second', '- [ ] first'], 'newest first');
  });

  test('add preserves text verbatim, including markdown-ish characters', function () {
    var odd = 'email "Bob" — re: [draft] 50% off';
    eq(diff(HOME, Core.applyAdd(HOME, odd)), ['+- [ ] ' + odd], 'verbatim text');
  });

  /* ---------- toggle ---------- */

  test('toggling a checkbox subtask rewrites exactly one line', function () {
    var after = Core.applyToggle(WORK, 2, 'add a back button', true);
    eq(diff(WORK, after), ['-  - [ ] add a back button', '+  - [x] add a back button'], 'toggle diff');
  });

  test('toggling a plain-bullet subtask adds a checkbox, keeping indent and text', function () {
    var after = Core.applyToggle(WORK, 2, 'decide on the criteria', true);
    eq(diff(WORK, after),
      ['-  - decide on the criteria', '+  - [x] decide on the criteria'], 'plain subtask toggle');
  });

  test('unchecking restores the unchecked box', function () {
    var checked = Core.applyToggle(WORK, 2, 'add a back button', true);
    eq(Core.applyToggle(checked, 2, 'add a back button', false), WORK, 'round trip back to original');
  });

  test('toggle is idempotent, so replaying a queued intent is safe', function () {
    var once = Core.applyToggle(WORK, 2, 'add a back button', true);
    eq(Core.applyToggle(once, 2, 'add a back button', true), once, 'second apply is a no-op');
  });

  test('toggling a task that vanished returns null instead of guessing', function () {
    eq(Core.applyToggle(WORK, 2, 'no such task', true), null, 'missing target');
    // Right text, wrong depth — must not match a top-level task.
    eq(Core.applyToggle(WORK, 2, 'send the invoice', true), null, 'indent is part of the identity');
  });

  test('em dashes and quotes survive a toggle byte-for-byte', function () {
    var t = 'write down 3-5 words for what "priority" means — rough list, 10 min';
    eq(diff(WORK, Core.applyToggle(WORK, 2, t, true)),
      ['-  - [ ] ' + t, '+  - [x] ' + t], 'unicode preserved');
  });

  /* ---------- complete ---------- */

  test('completing a childless task moves just that line', function () {
    var t = 'book the dentist — ask about the referral';
    var r = Core.applyComplete(HOME, DONE, t, DATE);
    eq(diff(HOME, r.source), ['-- [ ] ' + t], 'removed from home');
    eq(diff(DONE, r.done), ['+- [x] 2026-07-30  ' + t], 'added to done');
  });

  // Blank lines separate task groups in work.md. Removing a group from between
  // two of them would leave a double blank, so one is collapsed. At the end of
  // the file that shows up as tidying the file's trailing blank line.
  test('completing a task tidies the blank line it would strand', function () {
    var r = Core.applyComplete(WORK, DONE, 'renew the domain', DATE);
    eq(diff(WORK, r.source), ['-- [ ] renew the domain', '-'], 'blank collapsed');
    ok(/[^\n]\n$/.test(r.source), 'file still ends with exactly one newline');
  });

  test('completing a task takes its sub-steps along, indented, under the entry', function () {
    var r = Core.applyComplete(WORK, DONE, 'roadmap concepts', DATE);
    eq(diff(WORK, r.source), [
      '-- [ ] roadmap concepts',
      '-  - [ ] gather the open questions',
      '-  - [ ] concept sketches',
      '-'
    ], 'whole block plus the orphaned blank line removed');
    eq(diff(DONE, r.done), [
      '+- [x] 2026-07-30  roadmap concepts',
      '+  - [ ] gather the open questions',
      '+  - [ ] concept sketches'
    ], 'sub-steps archived, not discarded');
  });

  test('a plain-bullet parent is archived as a proper checked entry', function () {
    var r = Core.applyComplete(WORK, DONE, 'draft the newsletter', DATE);
    eq(diff(WORK, r.source), ['-- draft the newsletter', '-  - outline the sections'], 'block removed');
    eq(diff(DONE, r.done),
      ['+- [x] 2026-07-30  draft the newsletter', '+  - outline the sections'], 'entry format');
  });

  test('completing does not swallow the next task or its children', function () {
    var r = Core.applyComplete(WORK, DONE, 'send the invoice', DATE);
    eq(diff(WORK, r.source), ['-- send the invoice'], 'only its own line');
    ok(r.source.indexOf('- draft the newsletter') > -1, 'next task intact');
    ok(r.source.indexOf('  - outline the sections') > -1, 'next task children intact');
  });

  test('archive entries land newest-first, above the previous entry', function () {
    var r = Core.applyComplete(HOME, DONE, 'ring the plumber back', DATE);
    var lines = r.done.split('\n');
    eq(lines.slice(7, 10), [
      '- [x] 2026-07-30  ring the plumber back',
      '- [x] 2026-07-27  first sample entry',
      '- [x] 2026-07-27  second sample entry'
    ], 'newest on top');
    // The prose header and the format comment must be left alone.
    eq(lines.slice(0, 7), DONE.split('\n').slice(0, 7), 'header untouched');
  });

  test('the date is separated from the text by two spaces', function () {
    var r = Core.applyComplete(HOME, DONE, 'ring the plumber back', DATE);
    ok(/^- \[x\] 2026-07-30  ring the plumber back$/.test(r.done.split('\n')[7]), 'two-space separator');
  });

  test('completing into an empty archive still produces a valid file', function () {
    var empty = '# Done\n\nNothing yet.\n';
    var r = Core.applyComplete(HOME, empty, 'ring the plumber back', DATE);
    eq(r.done, '# Done\n\nNothing yet.\n\n- [x] 2026-07-30  ring the plumber back\n', 'appended with a separator');
  });

  test('completing a task that vanished returns null', function () {
    eq(Core.applyComplete(WORK, DONE, 'no such task', DATE), null, 'missing target');
  });

  test('completing the last task leaves the trailing blank line alone', function () {
    var r = Core.applyComplete(HOME, DONE, 'weekend trip — 14 Elm Row (walking distance)', DATE);
    ok(/\n$/.test(r.source), 'file still ends with a newline');
    eq(diff(HOME, r.source), [
      '-- [ ] weekend trip — 14 Elm Row (walking distance)',
      '-  - [ ] places to eat with kid options'
    ], 'no extra whitespace churn');
  });

  /* ---------- intents ---------- */

  test('intents compose into a single set of file changes', function () {
    var files = { work: WORK, home: HOME, done: DONE };
    var out = Core.applyIntents(files, [
      { type: 'add', file: 'home', text: 'buy milk' },
      { type: 'toggle', file: 'work', indent: 2, text: 'add a back button', checked: true },
      { type: 'complete', file: 'work', text: 'renew the domain', date: DATE }
    ]);
    eq(diff(HOME, out.home), ['+- [ ] buy milk'], 'home');
    eq(diff(WORK, out.work), [
      '-  - [ ] add a back button',
      '+  - [x] add a back button',
      '-- [ ] renew the domain',
      '-'
    ], 'work');
    eq(diff(DONE, out.done), ['+- [x] 2026-07-30  renew the domain'], 'done');
    eq(files.work, WORK, 'input not mutated');
  });

  test('an intent whose target vanished is skipped, later intents still apply', function () {
    var files = { work: WORK, home: HOME, done: DONE };
    var out = Core.applyIntents(files, [
      { type: 'toggle', file: 'work', indent: 2, text: 'deleted elsewhere', checked: true },
      { type: 'add', file: 'work', text: 'still works' }
    ]);
    eq(diff(WORK, out.work), ['+- [ ] still works'], 'survivor applied');
  });

  test('replaying the whole queue twice is stable for toggles and adds', function () {
    var files = { work: WORK, home: HOME, done: DONE };
    var q = [{ type: 'toggle', file: 'work', indent: 2, text: 'add a back button', checked: true }];
    eq(Core.applyIntents(Core.applyIntents(files, q), q).work,
      Core.applyIntents(files, q).work, 'stable replay');
  });

  test('prose ends a block: bullets under it are their own tasks, prose is a note', function () {
    var text = ['# T', '- parent', '  - child', '', '  some thoughts', '  - idea one', '    - detail', '  - idea two', '***'].join('\n');
    var nodes = Core.buildModel(text).nodes;
    eq(nodes.map(function (n) { return n.type + ':' + n.text + (n.children ? ':' + n.children.length : ''); }),
      ['task:parent:1', 'note:some thoughts', 'task:idea one:1', 'task:idea two:0', 'note:***']);
    ok(nodes[4].rule, 'a row of asterisks is a divider');

    // Completing the parent takes only its own block, not the ideas below.
    var r = Core.applyComplete(text, '- [x] 2020-01-01  old', 'parent', '2020-01-02', 0);
    eq(diff(text, r.source), ['-- parent', '-  - child']);

    // Completing an indented task takes its block and archives it un-indented.
    r = Core.applyComplete(text, '- [x] 2020-01-01  old', 'idea one', '2020-01-02', 2);
    eq(diff(text, r.source), ['-  - idea one', '-    - detail']);
    eq(r.done.split('\n').slice(0, 2), ['- [x] 2020-01-02  idea one', '  - detail']);
  });

  /* ---------- the real files (node only) ---------- */

  // Structural invariants rather than hardcoded expectations, so these keep
  // working as Eric's list changes — and so no real task text lives in this file.
  function realFileChecks(files) {
    test('real files: parse is lossless', function () {
      Object.keys(files).forEach(function (name) {
        eq(Core.buildModel(files[name]).lines.join('\n'), files[name], name);
      });
    });

    test('real files: every bullet line is in the model', function () {
      Object.keys(files).forEach(function (name) {
        var text = files[name];
        var bulletLines = text.split('\n').filter(function (l) { return Core.TASK.test(l); }).length;
        var counted = 0;
        Core.buildModel(text).nodes.forEach(function (n) {
          if (n.type === 'task') counted += 1 + n.children.length;
        });
        eq(counted, bulletLines, name + ': ' + bulletLines + ' bullets');
      });
    });

    test('real files: add touches at most one line plus a blank', function () {
      ['work', 'home'].forEach(function (name) {
        var d = diff(files[name], Core.applyAdd(files[name], 'selftest item'));
        ok(d.length <= 2, name + ': diff was ' + JSON.stringify(d));
        ok(d.every(function (l) { return l[0] === '+'; }), name + ': only additions');
        ok(d[0] === '+- [ ] selftest item', name + ': ' + d[0]);
      });
    });

    test('real files: add lands as the first task of the first section', function () {
      ['work', 'home'].forEach(function (name) {
        var lines = Core.applyAdd(files[name], 'selftest item').split('\n');
        var at = lines.indexOf('- [ ] selftest item');
        ok(at > 0, name + ': item not found');

        // Every line above the new item is a heading or blank — i.e. it really is
        // the first task in the file, not buried below existing ones.
        var above = lines.slice(0, at);
        ok(above.every(function (l) { return l.trim() === '' || Core.HEAD.test(l); }),
          name + ': tasks above the new item: ' + JSON.stringify(above));

        // And it sits under the deepest heading available at the top of the file,
        // so in work.md that is "## This week" rather than the "# Work" title.
        var heads = above.filter(function (l) { return Core.HEAD.test(l); });
        var deepest = heads.reduce(function (d, l) {
          return Math.max(d, Core.HEAD.exec(l)[1].length);
        }, 0);
        eq(Core.HEAD.exec(heads[heads.length - 1])[1].length, deepest,
          name + ': item is not under the innermost heading');
      });
    });

    test('real files: completing every top-level task is a clean block move', function () {
      ['work', 'home'].forEach(function (name) {
        Core.buildModel(files[name]).nodes
          .filter(function (n) { return n.type === 'task'; })
          .forEach(function (t) {
            var r = Core.applyComplete(files[name], files.done, t.text, DATE, t.indent);
            ok(r, name + ': could not complete a task');

            // Nothing may be ADDED to the live file, and the removals must be
            // exactly the task line plus its own children.
            var sd = diff(files[name], r.source);
            eq(sd.filter(function (l) { return l[0] === '+'; }), [], name + ': unexpected additions');
            var removed = sd.filter(function (l) { return l[0] === '-' && l.trim() !== '-'; });
            eq(removed.length, 1 + t.children.length, name + ': removed ' + removed.length + ' lines');

            // The archive gains exactly the entry plus the children, nothing else.
            var dd = diff(files.done, r.done);
            ok(dd.every(function (l) { return l[0] === '+'; }), name + ': archive lost lines');
            eq(dd.length, 1 + t.children.length, name + ': archive diff size');
            eq(dd[0], '+- [x] ' + DATE + '  ' + t.text, name + ': entry line');
            ok(!/^\+\s/.test(dd[0]), name + ': entry is not indented');
          });
      });
    });

    test('real files: toggling every subtask rewrites exactly its own line', function () {
      ['work', 'home'].forEach(function (name) {
        Core.buildModel(files[name]).nodes
          .filter(function (n) { return n.type === 'task'; })
          .forEach(function (t) {
            t.children.forEach(function (c) {
              var after = Core.applyToggle(files[name], c.indent, c.text, true);
              ok(after !== null, name + ': could not toggle a subtask');
              var d = diff(files[name], after);
              // Already-checked items are a no-op; the rest swap one line for one.
              if (c.checked) { eq(d, [], name + ': expected no change'); return; }
              eq(d.length, 2, name + ': diff size ' + d.length);
              eq(d[1], '+' + ' '.repeat(c.indent) + '- [x] ' + c.text, name + ': rewritten line');
            });
          });
      });
    });
  }

  /* ---------- entry points ---------- */

  function summary() {
    var failed = results.filter(function (r) { return !r.ok; });
    return { results: results, passed: results.length - failed.length, failed: failed.length };
  }

  function main() {
    var fs = require('fs'), path = require('path');
    var dir = path.join(__dirname, '..');
    var read = function (p) { return fs.readFileSync(path.join(dir, p), 'utf8'); };
    realFileChecks({ work: read('work.md'), home: read('home.md'), done: read('archive/done.md') });

    var s = summary();
    s.results.forEach(function (r) {
      console.log((r.ok ? '  ok   ' : '  FAIL ') + r.name
        + (r.ok ? '' : '\n       ' + r.msg.replace(/\n/g, '\n       ')));
    });
    console.log('\n' + s.passed + ' passed, ' + s.failed + ' failed');
    process.exit(s.failed ? 1 : 0);
  }

  return { summary: summary, main: main, diff: diff, fixtures: { WORK: WORK, HOME: HOME, DONE: DONE } };
});
