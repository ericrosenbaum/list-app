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
  // so an expected diff of ["+- thing"] literally means "one line was added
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
    eq(diff(WORK, after), ['+- book flights'], 'work add diff');
    // Directly under "## This week", above the section's existing first task.
    eq(after.split('\n').slice(2, 5),
      ['## This week', '- book flights', '- send the invoice'], 'position');
  });

  test('add to a file with no sections becomes the first task', function () {
    var after = Core.applyAdd(HOME, 'pick up prescription');
    eq(diff(HOME, after), ['+- pick up prescription'], 'home add diff');
    eq(after.split('\n')[1], '- pick up prescription', 'straight under the title');
  });

  test('add descends into the first section even with no blank line', function () {
    var tight = '# Work\n## This week\n- a\n';
    eq(diff(tight, Core.applyAdd(tight, 'new')), ['+- new'], 'no stray blank');
    eq(Core.applyAdd(tight, 'new'), '# Work\n## This week\n- new\n- a\n', 'exact text');
  });

  // The blank-line guard is still reachable: an empty first section followed by a
  // sibling heading would otherwise glue the new item to that heading.
  test('add keeps a blank line before an immediately following heading', function () {
    var empty = '# Work\n## This week\n## Priorities\n- a\n';
    eq(diff(empty, Core.applyAdd(empty, 'new')), ['+- new', '+'], 'blank inserted');
    eq(Core.applyAdd(empty, 'new'),
      '# Work\n## This week\n- new\n\n## Priorities\n- a\n', 'exact text');
  });

  test('add does not cross into a sibling section when the first one is empty', function () {
    var empty = '# Work\n\n## This week\n\n## Priorities\n- a\n';
    var after = Core.applyAdd(empty, 'new');
    eq(after.split('\n').slice(2, 5), ['## This week', '- new', ''], 'stays in This week');
    ok(after.indexOf('## Priorities\n- a') > -1, 'Priorities untouched');
  });

  test('add ignores a deeper heading that comes after real tasks', function () {
    var later = '# Work\n## This week\n- a\n### Notes\n- b\n';
    var after = Core.applyAdd(later, 'new');
    eq(diff(later, after), ['+- new'], 'one line');
    eq(after.split('\n')[2], '- new', 'above the first task, not under Notes');
  });

  test('add to a file with no heading goes to the very top', function () {
    var bare = '- a\n- b\n';
    eq(diff(bare, Core.applyAdd(bare, 'new')), ['+- new'], 'no-heading add');
  });

  test('two adds put the newest on top', function () {
    var after = Core.applyAdd(Core.applyAdd(HOME, 'first'), 'second');
    eq(after.split('\n').slice(1, 3), ['- second', '- first'], 'newest first');
  });

  test('add preserves text verbatim, including markdown-ish characters', function () {
    var odd = 'email "Bob" — re: [draft] 50% off';
    eq(diff(HOME, Core.applyAdd(HOME, odd)), ['+- ' + odd], 'verbatim text');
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

  test('unchecking leaves a plain bullet, with no empty box', function () {
    var checked = Core.applyToggle(WORK, 2, 'add a back button', true);
    eq(diff(WORK, Core.applyToggle(checked, 2, 'add a back button', false)),
      ['-  - [ ] add a back button', '+  - add a back button'], 'box removed');
    var plain = Core.applyToggle(WORK, 2, 'decide on the criteria', true);
    eq(Core.applyToggle(plain, 2, 'decide on the criteria', false), WORK, 'plain bullet round trip');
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
    eq(diff(HOME, out.home), ['+- buy milk'], 'home');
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
    eq(diff(WORK, out.work), ['+- still works'], 'survivor applied');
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

  /* ---------- rearranging ---------- */

  var OUTLINE = ['# T', '', '## One', '', '- a', '  - a1', '  - a2', '- b', '', '- c', '  - c1', '', '## Two', '', '- d', '- a', ''].join('\n');
  function op(text, type, indent, t, extra) {
    var it = { type: type, indent: indent, text: t };
    for (var k in (extra || {})) it[k] = extra[k];
    return Core.applyOp(text, it);
  }

  test('move swaps a task with the sibling block next to it', function () {
    var r = op(OUTLINE, 'move', 0, 'b', { dir: -1 });
    eq(r.text.split('\n').slice(4, 8), ['- b', '- a', '  - a1', '  - a2']);
    eq(Core.refAt(r.text, r.line), { indent: 0, text: 'b', nth: 0 });
    eq(op(r.text, 'move', 0, 'b', { dir: 1 }).text, OUTLINE, 'down undoes up');
  });

  test('move swaps across blank lines and headings, leaving the blanks in place', function () {
    var r = op(OUTLINE, 'move', 0, 'c', { dir: -1 });
    eq(r.text.split('\n').slice(7, 13), ['- c', '  - c1', '', '- b', '', '## Two']);
    eq(op(r.text, 'move', 0, 'c', { dir: 1 }).text, OUTLINE, 'down undoes up');
    r = op(OUTLINE, 'move', 0, 'c', { dir: 1 });
    eq(r.text.split('\n').slice(8, 15), ['', '## Two', '', '- c', '  - c1', '', '- d']);
    eq(op(r.text, 'move', 0, 'c', { dir: -1 }).text, OUTLINE, 'up undoes down');
    eq(op('# T\n\n- x\n', 'move', 0, 'x', { dir: -1 }), null, 'never above the title, blank or not');
  });

  test('move keeps sub-items inside their task and stops at the edges', function () {
    eq(op(OUTLINE, 'move', 2, 'a1', { dir: -1 }), null, 'first sub-item cannot go above its task');
    eq(op(OUTLINE, 'move', 2, 'a2', { dir: 1 }), null, 'last sub-item cannot leave its task');
    eq(op(OUTLINE, 'move', 2, 'c1', { dir: 1 }), null, 'a sub-item does not cross a blank line');
    eq(op(OUTLINE, 'move', 2, 'a2', { dir: -1 }).text.split('\n').slice(4, 7), ['- a', '  - a2', '  - a1']);
    eq(op(OUTLINE, 'move', 0, 'a', { dir: 1, nth: 1 }), null, 'last task stays above the final newline');
    eq(op('# T\n- x\n- y\n', 'move', 0, 'x', { dir: -1 }), null, 'never above the title');
    eq(op(OUTLINE, 'move', 0, 'gone', { dir: 1 }), null);
  });

  test('nth tells apart two tasks with the same wording', function () {
    var nodes = Core.buildModel(OUTLINE).nodes.filter(function (n) { return n.type === 'task' && n.text === 'a'; });
    eq(nodes.map(function (n) { return n.nth; }), [0, 1]);
    var r = op(OUTLINE, 'delete', 0, 'a', { nth: 1 });
    eq(diff(OUTLINE, r.text), ['-- a']);
    r = op(OUTLINE, 'move', 0, 'a', { dir: -1, nth: 1 });
    eq(Core.refAt(r.text, r.line), { indent: 0, text: 'a', nth: 1 });
    r = Core.applyComplete(OUTLINE, DONE, 'a', '2020-01-02', 0, 1);
    eq(diff(OUTLINE, r.source), ['-- a']);
  });

  test('indent nests a task and its sub-items under the bullet above', function () {
    var t = '- a\n- b\n  - b1\n- c\n';
    var r = op(t, 'indent', 0, 'b', { dir: 1 });
    eq(r.text, '- a\n  - b\n    - b1\n- c\n');
    eq(op(t, 'indent', 0, 'a', { dir: 1 }), null, 'nothing above to nest under');
    eq(op('- a\n  - a1\n\n- b\n- c\n', 'indent', 0, 'b', { dir: 1 }).text, '- a\n  - a1\n  - b\n\n- c\n', 'a blank line in between moves below');
    eq(op('- a\n\nnote\n- b\n', 'indent', 0, 'b', { dir: 1 }), null, 'not under a note');
    eq(op(r.text, 'indent', 2, 'b', { dir: 1 }), null, 'already a first sub-item');
  });

  test('outdent lifts a sub-item out below its old siblings', function () {
    var t = '- p\n  - x\n    - x1\n  - y\n- q\n';
    var r = op(t, 'indent', 2, 'x', { dir: -1 });
    eq(r.text, '- p\n  - y\n- x\n  - x1\n- q\n');
    eq(Core.refAt(r.text, r.line), { indent: 0, text: 'x', nth: 0 });
    eq(op(t, 'indent', 0, 'p', { dir: -1 }), null, 'already top level');
  });

  test('delete removes the task and its sub-items and nothing else', function () {
    eq(diff(OUTLINE, op(OUTLINE, 'delete', 0, 'a').text), ['-- a', '-  - a1', '-  - a2']);
    eq(diff(OUTLINE, op(OUTLINE, 'delete', 2, 'a1').text), ['-  - a1']);
    eq(diff(OUTLINE, op(OUTLINE, 'delete', 0, 'c').text), ['-- c', '-  - c1', '-'], 'no double blank left behind');
  });

  test('edit rewords one line and keeps its bullet style and checkbox', function () {
    var t = '- plain\n  - [x] ticked\n- [ ] boxed\n';
    eq(diff(t, op(t, 'edit', 0, 'plain', { newText: ' new\nwords ' }).text), ['-- plain', '+- new words']);
    eq(diff(t, op(t, 'edit', 2, 'ticked', { newText: 'still done' }).text), ['-  - [x] ticked', '+  - [x] still done']);
    eq(diff(t, op(t, 'edit', 0, 'boxed', { newText: 'b2' }).text), ['-- [ ] boxed', '+- [ ] b2']);
    eq(op(t, 'edit', 0, 'plain', { newText: '   ' }), null, 'empty text is refused');
    eq(op(t, 'edit', 0, 'plain', { newText: 'plain' }), null, 'unchanged text is a no-op');
  });

  test('add sub-item goes at the end of the task\'s block', function () {
    eq(diff(OUTLINE, op(OUTLINE, 'addsub', 0, 'a', { newText: 'a3' }).text), ['+  - a3']);
    eq(op(OUTLINE, 'addsub', 0, 'a', { newText: 'a3' }).text.split('\n').slice(6, 9), ['  - a2', '  - a3', '- b']);
    eq(diff(OUTLINE, op(OUTLINE, 'addsub', 2, 'a1', { newText: 'deep' }).text), ['+    - deep']);
  });

  test('rearranging intents replay through applyIntents', function () {
    var out = Core.applyIntents({ work: OUTLINE, home: HOME, done: DONE }, [
      { type: 'move', file: 'work', indent: 0, text: 'b', nth: 0, dir: -1 },
      { type: 'edit', file: 'work', indent: 0, text: 'b', nth: 0, newText: 'bee' },
      { type: 'delete', file: 'work', indent: 0, text: 'no such task', nth: 0 }
    ]);
    eq(out.work.split('\n').slice(4, 6), ['- bee', '- a']);
    eq(out.home, HOME); eq(out.done, DONE);
  });

  /* ---------- drag and drop, new lines below ---------- */

  function place(text, indent, t, anchorLine, mode, newIndent, nth) {
    var lines = text.split('\n');
    var i = Core.findTaskLine(lines, indent, t, nth || 0), j = i;
    while (j + 1 < lines.length && Core.TASK.test(lines[j + 1]) && Core.TASK.exec(lines[j + 1])[1].length > indent) j++;
    return op(text, 'place', indent, t, {
      nth: nth || 0, anchor: Core.anchorFor(text, anchorLine, i, j), mode: mode, newIndent: newIndent
    });
  }

  test('place drops a task and its sub-items after another line', function () {
    var r = place(OUTLINE, 0, 'a', 7, 'after', 0);
    eq(r.text.split('\n').slice(4, 9), ['- b', '- a', '  - a1', '  - a2', '']);
    eq(Core.refAt(r.text, r.line), { indent: 0, text: 'a', nth: 0 });
    eq(r.text.split('\n').slice().sort(), OUTLINE.split('\n').slice().sort(), 'same lines, new order');
  });

  test('place can change the indent, taking sub-items along', function () {
    var r = place(OUTLINE, 0, 'c', 5, 'after', 2);
    eq(r.text.split('\n').slice(4, 11), ['- a', '  - a1', '  - c', '    - c1', '  - a2', '- b', '']);
    eq(r.text.split('\n').slice(11, 13), ['## Two', ''], 'the gap it left is closed up');
    var back = place(r.text, 2, 'c', 9, 'after', 0);
    eq(back.text.split('\n').slice(4, 11), ['- a', '  - a1', '  - a2', '- b', '- c', '  - c1', '']);
  });

  test('place before a line starts a group; before a heading keeps the heading set off', function () {
    var r = place(OUTLINE, 0, 'b', 9, 'before', 0);
    eq(r.text.split('\n').slice(4, 11), ['- a', '  - a1', '  - a2', '', '- b', '- c', '  - c1']);
    r = place(OUTLINE, 0, 'd', 2, 'before', 0);
    eq(r.text.split('\n').slice(0, 5), ['# T', '', '- d', '', '## One']);
  });

  test('place under a heading, and onto its own spot is a no-op', function () {
    var r = place(OUTLINE, 0, 'b', 12, 'after', 0);
    eq(r.text.split('\n').slice(10, 15), ['', '## Two', '- b', '', '- d']);
    eq(place(OUTLINE, 0, 'b', 6, 'after', 0), null, 'already there');
    eq(op(OUTLINE, 'place', 0, 'b', { anchor: { raw: '- nope', nth: 0 }, mode: 'after', newIndent: 0 }), null, 'anchor gone');
    eq(op(OUTLINE, 'place', 0, 'gone', { anchor: { raw: '- a', nth: 0 }, mode: 'after', newIndent: 0 }), null, 'task gone');
  });

  test('place tells identical anchor lines apart, ignoring the block being moved', function () {
    var r = place(OUTLINE, 0, 'b', 15, 'after', 0);
    eq(r.text.split('\n').slice(-4), ['- d', '- a', '- b', '']);
    var t = '- x\n  - same\n- y\n  - same\n';
    eq(Core.anchorFor(t, 3, 0, 1), { raw: '  - same', nth: 0 }, 'the moved block does not count');
    eq(place(t, 0, 'x', 3, 'after', 2).text, '- y\n  - same\n  - x\n    - same\n');
  });

  test('indent choices are read off the lines above', function () {
    var t = '- p\n    - q\n        - r\n- s\n\n- u\n';
    eq(Core.indentChoices(t, 2), [0, 4, 8, 10]);
    eq(Core.indentChoices(t, 0), [0, 2]);
    eq(Core.indentChoices(t, 2, 1, 1), [0, 8, 10], 'the moved block is looked past');
    eq(Core.indentChoices(t, 4), [0], 'not a task');
    eq(Core.belowIndent(t, 0), 4, 'level with existing sub-items');
    eq(Core.belowIndent(t, 3), 0);
  });

  test('a new line below goes directly under the task', function () {
    eq(diff(OUTLINE, op(OUTLINE, 'addafter', 0, 'b', { newText: 'b2' }).text), ['+- b2']);
    eq(op(OUTLINE, 'addafter', 0, 'a', { newText: 'first' }).text.split('\n').slice(4, 7), ['- a', '  - first', '  - a1']);
    eq(op(OUTLINE, 'addafter', 2, 'a2', { newText: 'top', newIndent: 0 }).text.split('\n').slice(6, 9), ['  - a2', '- top', '- b']);
    eq(op(OUTLINE, 'addafter', 0, 'b', { newText: '  ' }), null, 'empty text is refused');
    var r = op(OUTLINE, 'addafter', 0, 'b', { newText: 'b2' });
    eq(Core.refAt(r.text, r.line), { indent: 0, text: 'b2', nth: 0 });
  });

  test('the model marks where a blank line separates groups', function () {
    var gaps = Core.buildModel(OUTLINE).nodes.map(function (n) { return (n.text || '') + ':' + n.line + ':' + n.gap; });
    eq(gaps, ['One:2:true', 'a:4:true', 'b:7:false', 'c:9:true', 'Two:12:true', 'd:14:true', 'a:15:false']);
  });

  /* ---------- putting a finished task back ---------- */

  test('restore moves a done entry to the top of a list, without its date', function () {
    var r = Core.applyRestore(DONE, WORK, 0, '2026-07-27  second sample entry', 0);
    eq(diff(DONE, r.done), ['-- [x] 2026-07-27  second sample entry'], 'done');
    eq(diff(WORK, r.target), ['+- second sample entry'], 'work');
    eq(r.target.split('\n').indexOf('- second sample entry'),
      Core.applyAdd(WORK, 'x').split('\n').indexOf('- x'), 'same slot as a new item');
  });

  test('complete then restore brings the task and its sub-steps back', function () {
    var c = Core.applyComplete(HOME, DONE, 'weekend trip — 14 Elm Row (walking distance)', DATE, 0, 0);
    var r = Core.applyRestore(c.done, c.source, 0, DATE + '  weekend trip — 14 Elm Row (walking distance)', 0);
    eq(r.done, DONE, 'done pile is back as it was');
    eq(r.target.split('\n').slice(0, 3), [
      '# Home',
      '- weekend trip — 14 Elm Row (walking distance)',
      '  - [ ] places to eat with kid options'
    ]);
    // The task comes back as a plain bullet, so compare against HOME with that one box gone.
    var plainHome = HOME.replace('- [ ] weekend trip', '- weekend trip');
    eq(r.target.split('\n').slice().sort(), plainHome.split('\n').slice().sort(), 'no line gained or lost');
  });

  test('restore refuses an entry with no text, and one that is gone', function () {
    var d = DONE.replace('- [x] 2026-07-27  first sample entry', '- [x] 2026-07-27  ');
    eq(Core.applyRestore(d, WORK, 0, '2026-07-27  ', 0), null, 'blank entry');
    eq(Core.applyRestore(DONE, WORK, 0, '2026-07-27  no such entry', 0), null, 'missing entry');
    eq(Core.splitDone('2026-07-27  a thing'), { date: '2026-07-27', text: 'a thing' });
    eq(Core.splitDone('undated thing'), { date: '', text: 'undated thing' });
  });

  test('restore and delete replay as intents, and other lists are carried through', function () {
    var files = { work: WORK, home: HOME, someday: '# Someday\n\n## Ideas\n- an idea\n', done: DONE };
    var out = Core.applyIntents(files, [
      { type: 'restore', file: 'done', to: 'someday', indent: 0, text: '2026-07-27  first sample entry', nth: 0 },
      { type: 'delete', file: 'done', indent: 0, text: '2026-07-27  second sample entry', nth: 0 },
      { type: 'restore', file: 'done', to: 'done', indent: 0, text: '2026-07-27  second sample entry', nth: 0 },
      { type: 'complete', file: 'someday', text: 'an idea', date: DATE, indent: 0, nth: 0 }
    ]);
    eq(diff(files.someday, out.someday), ['-- an idea', '+- first sample entry'], 'someday');
    eq(diff(DONE, out.done), [
      '-- [x] 2026-07-27  first sample entry',
      '-- [x] 2026-07-27  second sample entry',
      '+- [x] 2026-07-30  an idea'
    ], 'done');
    eq(out.work, WORK); eq(out.home, HOME);
  });

  /* ---------- the real files (node only) ---------- */

  var LIVE = ['work', 'workquests', 'home', 'someday'];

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
      LIVE.forEach(function (name) {
        var d = diff(files[name], Core.applyAdd(files[name], 'selftest item'));
        ok(d.length <= 2, name + ': diff was ' + JSON.stringify(d));
        ok(d.every(function (l) { return l[0] === '+'; }), name + ': only additions');
        ok(d[0] === '+- selftest item', name + ': ' + d[0]);
      });
    });

    test('real files: add lands as the first task of the first section', function () {
      LIVE.forEach(function (name) {
        var lines = Core.applyAdd(files[name], 'selftest item').split('\n');
        var at = lines.indexOf('- selftest item');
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
      LIVE.forEach(function (name) {
        Core.buildModel(files[name]).nodes
          .filter(function (n) { return n.type === 'task'; })
          .forEach(function (t) {
            var r = Core.applyComplete(files[name], files.done, t.text, DATE, t.indent, t.nth);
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

    test('real files: every done entry can be put back cleanly', function () {
      Core.buildModel(files.done).nodes
        .filter(function (n) { return n.type === 'task'; })
        .forEach(function (t) {
          var task = Core.splitDone(t.text).text;
          LIVE.forEach(function (name) {
            var r = Core.applyRestore(files.done, files[name], t.indent, t.text, t.nth);
            if (!task) { eq(r, null, 'blank entry'); return; }
            ok(r, 'could not restore an entry to ' + name);
            var dd = diff(files.done, r.done);
            ok(dd.every(function (l) { return l[0] === '-'; }), 'done gained lines');
            eq(dd.length, 1 + t.children.length, 'done diff size');
            var td = diff(files[name], r.target).filter(function (l) { return l.trim() !== '+'; });
            ok(td.every(function (l) { return l[0] === '+'; }), name + ' lost lines');
            eq(td.length, 1 + t.children.length, name + ' diff size');
            eq(td[0], '+- ' + task, name + ': restored line');
          });
        });
    });

    test('real files: rearranging any task never adds, drops or rewords a line', function () {
      var sorted = function (t, trim) {
        return t.split('\n').map(function (l) { return trim ? l.trim() : l; }).sort();
      };
      LIVE.forEach(function (name) {
        var all = [];
        Core.buildModel(files[name]).nodes.forEach(function (n) {
          if (n.type === 'task') { all.push(n); n.children.forEach(function (c) { all.push(c); }); }
        });
        all.forEach(function (t) {
          eq(Core.refAt(files[name], t.line), { indent: t.indent, text: t.text, nth: t.nth }, name + ': address');
          [-1, 1].forEach(function (dir) {
            var it = { indent: t.indent, text: t.text, nth: t.nth, dir: dir };
            it.type = 'move';
            var r = Core.applyOp(files[name], it);
            if (r) {
              eq(sorted(r.text), sorted(files[name]), name + ': move changed a line');
              eq(Core.refAt(r.text, r.line).text, t.text, name + ': move lost track of the task');
            }
            it.type = 'indent';
            r = Core.applyOp(files[name], it);
            if (r) {
              eq(sorted(r.text, true), sorted(files[name], true), name + ': indent changed a line');
              eq(Core.refAt(r.text, r.line).text, t.text, name + ': indent lost track of the task');
            }
          });
          var d = diff(files[name], Core.applyOp(files[name], { type: 'delete', indent: t.indent, text: t.text, nth: t.nth }).text);
          ok(d.every(function (l) { return l[0] === '-'; }), name + ': delete added lines');
        });
      });
    });

    test('real files: dropping any task anywhere keeps every line', function () {
      var words = function (t) {
        return t.split('\n').map(function (l) { return l.trim(); }).filter(Boolean).sort();
      };
      LIVE.forEach(function (name) {
        var text = files[name], lines = text.split('\n');
        var model = Core.buildModel(text), all = [], spots = [];
        model.nodes.forEach(function (n) {
          spots.push(n.line);
          if (n.type === 'task') { all.push(n); n.children.forEach(function (c) { all.push(c); spots.push(c.line); }); }
        });
        all.forEach(function (t, ti) {
          var j = t.line;
          while (j + 1 < lines.length && Core.TASK.test(lines[j + 1]) && Core.TASK.exec(lines[j + 1])[1].length > t.indent) j++;
          // A handful of targets per task keeps this quick on a long list.
          spots.filter(function (s, si) { return (s < t.line || s > j) && (si + ti) % 5 === 0; }).forEach(function (s) {
            ['after', 'before'].forEach(function (mode) {
              var choices = mode === 'after' ? Core.indentChoices(text, s, t.line, j) : [0];
              choices.forEach(function (ind) {
                var r = Core.applyOp(text, {
                  type: 'place', indent: t.indent, text: t.text, nth: t.nth,
                  anchor: Core.anchorFor(text, s, t.line, j), mode: mode, newIndent: ind
                });
                if (!r) return;
                eq(words(r.text), words(text), name + ': place changed a line');
                var ref = Core.refAt(r.text, r.line);
                eq([ref.indent, ref.text], [ind, t.text], name + ': place lost track of the task');
              });
            });
          });
        });
      });
    });

    test('real files: toggling every subtask rewrites exactly its own line', function () {
      LIVE.forEach(function (name) {
        Core.buildModel(files[name]).nodes
          .filter(function (n) { return n.type === 'task'; })
          .forEach(function (t) {
            t.children.forEach(function (c) {
              var after = Core.applyToggle(files[name], c.indent, c.text, true, c.nth);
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
    realFileChecks({
      work: read('work.md'), workquests: read('work-side-quests.md'), home: read('home.md'),
      someday: read('someday.md'), done: read('archive/done.md')
    });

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
