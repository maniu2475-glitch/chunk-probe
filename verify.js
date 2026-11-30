/* Verify that every number stated in README.md matches actual output. */

'use strict';
const fs = require('fs');
const { execSync } = require('child_process');
const path = require('path');

const FENCE = '='.repeat(64);
let pass = 0, fail = 0;
function ok(label, cond, detail) {
  if (cond) pass++;
  else { fail++; console.log('  FAIL ' + label + (detail ? '  ' + detail : '')); }
}

const readme = fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8');

/* --- Semantic correctness of the reference parser ---
   Chunk-consistency alone proves nothing: an implementation that is wrong in
   the same way at every chunk size passes trivially. These cases pin the
   semantics a second way.

   Where the expectations come from, stated honestly: they were written by hand
   from RFC 4180, then checked against two real parsers on 2026-11-30
   (labs/heic-test/csv-semantics-crosscheck.py). Thirteen of the fifteen agree
   everywhere. Two do not, and the disagreement is kept rather than papered over:

     bare CR ("ab\rcd,e\n")
       Python's csv                -> [['ab'], ['cd', 'e']]
       csv-parse                   -> [['ab'], ['cd', 'e\n']]   keeps the LF
       we assert the Python reading: a lone CR ends the record, and the LF that
       follows it terminates an empty record that csv-parse folds back in.

     quote mid-field ('ab"cd,e\n')
       Python's csv                -> [['ab"cd', 'e']]          literal
       csv-parse                   -> raises Invalid Opening Quote
       we assert the literal reading. A '"' that is not at the start of a field
       is just a character; RFC 4180 does not licence rejecting the document.

   Note that Python only answers the lone-CR question when its stream is opened
   with newline='' -- with the default it raises "new-line character seen in
   unquoted field". The expectations below encode the newline='' reading, which
   is the one that sees CR/LF/CRLF itself.
*/
{
  const { TARGETS } = require(path.join(__dirname, 'chunk-probe.js'));
  const stateful = TARGETS.find((t) => t.name === 'stateful-csv');
  ok('stateful-csv target exists', !!stateful);

  if (stateful) {
    const parse = (s) => { let r; stateful.fn([s], (x) => { r = x; }); return r; };
    const SEMANTIC = [
      ['a,b\nc,d\n', [['a', 'b'], ['c', 'd']], 'plain'],
      ['a,b\nc,d', [['a', 'b'], ['c', 'd']], 'no trailing newline'],
      ['a,b,\n', [['a', 'b', '']], 'trailing empty field'],
      ['a,,\n', [['a', '', '']], 'two trailing empty fields'],
      ['"a,b",c\n', [['a,b', 'c']], 'quoted comma'],
      ['"a\nb",c\n', [['a\nb', 'c']], 'quoted newline'],
      ['"a""b",c\n', [['a"b', 'c']], 'escaped quote'],
      ['"",b\n', [['', 'b']], 'empty quoted field'],
      ['a,b\r\nc,d\r\n', [['a', 'b'], ['c', 'd']], 'CRLF'],
      ['a,b\rc,d\r', [['a', 'b'], ['c', 'd']], 'lone CR line endings'],
      ['ab\rcd,e\n', [['ab'], ['cd', 'e']], 'bare CR terminates a row'],
      ['ab"cd,e\n', [['ab"cd', 'e']], 'quote mid-field is literal'],
      ['a\nb\n', [['a'], ['b']], 'single column'],
      ['a', [['a']], 'single field, no newline'],
      [',\n', [['', '']], 'all empty fields'],
    ];

    for (const [input, want, label] of SEMANTIC) {
      ok('semantics: ' + label,
        JSON.stringify(parse(input)) === JSON.stringify(want),
        JSON.stringify(parse(input)) + ' != ' + JSON.stringify(want));
    }

    /* the three bugs that were fixed must stay fixed across chunkings too */
    for (const [input, want, label] of [
      ['ab\rcd,e\n', [['ab'], ['cd', 'e']], 'bare CR'],
      ['a,b\rc,d\r', [['a', 'b'], ['c', 'd']], 'lone CR'],
      ['ab"cd,e\n', [['ab"cd', 'e']], 'mid-field quote'],
    ]) {
      let bad = 0;
      for (let cs = 1; cs <= input.length; cs++) {
        const chunks = [];
        for (let i = 0; i < input.length; i += cs) chunks.push(input.slice(i, i + cs));
        let r; stateful.fn(chunks, (x) => { r = x; });
        if (JSON.stringify(r) !== JSON.stringify(want)) bad++;
      }
      ok('regression: ' + label + ' correct at every chunk size', bad === 0,
        bad + ' chunk sizes wrong');
    }

    /* a bare CR at the very end of a chunk must not swallow the next line */
    {
      let r; stateful.fn(['a,b\r', '\nc,d\r\n'], (x) => { r = x; });
      ok('CRLF split across chunks produces two rows',
        JSON.stringify(r) === JSON.stringify([['a', 'b'], ['c', 'd']]),
        JSON.stringify(r));
    }
  }

  /* --- stateful-line-count, same lesson ---
     It is the paired "correct" control for naive-line-count, and it also used
     to ignore a lone CR entirely. Under the split('\n') convention a trailing
     separator opens one more line, so "a\nb\n" is 3 and "" is 1 -- that
     convention is kept deliberately, because the naive control uses it and the
     two must be comparable. */
  const lineCount = TARGETS.find((t) => t.name === 'stateful-line-count');
  ok('stateful-line-count target exists', !!lineCount);
  if (lineCount) {
    const count = (s) => { let r; lineCount.fn([s], (x) => { r = x; }); return r; };
    const LINE_CASES = [
      ['a\nb\nc\n', 4, 'LF with trailing break'],
      ['a\nb\nc', 3, 'LF without trailing break'],
      ['a\r\nb\r\nc\r\n', 4, 'CRLF'],
      ['a\rb\rc\r', 4, 'lone CR line endings'],
      ['a\r\nb\nc\r\n', 4, 'mixed CRLF and LF'],
      ['abc', 1, 'single line'],
      ['', 1, 'empty input'],
      ['a\n\n\nb\n', 5, 'blank lines'],
    ];
    for (const [input, want, label] of LINE_CASES) {
      ok('line count: ' + label, count(input) === want,
        count(input) + ' != ' + want + ' for ' + JSON.stringify(input));
    }

    /* and it must be stable across chunkings */
    let lcBad = 0;
    for (const [input, want] of LINE_CASES) {
      for (let cs = 1; cs <= Math.max(1, input.length); cs++) {
        const chunks = [];
        for (let i = 0; i < input.length; i += cs) chunks.push(input.slice(i, i + cs));
        if (input.length === 0 && chunks.length === 0) chunks.push('');
        let r; lineCount.fn(chunks, (x) => { r = x; });
        if (r !== want) lcBad++;
      }
    }
    ok('line count is chunk-size independent', lcBad === 0, lcBad + ' failures');

    /* the fixed count must still differ from the naive control, otherwise the
       fixture stops being diagnostic */
    const naiveCount = TARGETS.find((t) => t.name === 'naive-line-count');
    if (naiveCount) {
      const nv = (s) => {
        let r; naiveCount.fn([s.slice(0, 3), s.slice(3)], (x) => { r = x; }); return r;
      };
      ok('line count differs from the naive control on CR input',
        count('a\rb\rc\r') !== nv('a\rb\rc\r'),
        count('a\rb\rc\r') + ' vs ' + nv('a\rb\rc\r'));
    }
  }
}

let out = '';
try {
  out = execSync('node chunk-probe.js', { cwd: __dirname, encoding: 'utf8' });
} catch (e) {
  out = e.stdout || '';
}

console.log(FENCE);
console.log('  Verifying README numbers');
console.log(FENCE);

/* --- totals --- */
ok('combination count 25', out.includes('combinations: 25'), (out.match(/combinations: \d+/) || [])[0]);
ok('inconsistent 15', /inconsistent \(real bug\):\s+15/.test(out));
ok('consistent and meaningful 10', /consistent and meaningful:\s+10/.test(out));
ok('no diagnostic power 0', /no diagnostic power:\s+0/.test(out));

/* --- per-target 5/5 --- */
const EXPECT = [
  ['naive-csv-split', 'wrong'],
  ['stateful-csv', 'right'],
  ['naive-json-parse', 'wrong'],
  ['naive-line-count', 'wrong'],
  ['stateful-line-count', 'right'],
];
for (const [name, expect] of EXPECT) {
  const parts = out.split('target: ' + name);
  if (parts.length < 2) { ok(name + ' present', false); continue; }
  const chunk = parts[1].split('target:')[0];
  const diffs = (chunk.match(/DIFF/g) || []).length;
  const oks = (chunk.match(/OK    /g) || []).length;
  if (expect === 'wrong') {
    ok(name + ' should fail all 5', diffs === 5, 'DIFF=' + diffs);
  } else {
    ok(name + ' should pass all 5', oks === 5 && diffs === 0, 'OK=' + oks + ' DIFF=' + diffs);
  }
}

/* --- README example numbers --- */
ok('README states 5-line 5 -> 13', readme.includes('whole:  5') && readme.includes('size=1: 13'));
ok('README states CSV 4 -> 50', readme.includes('whole:  4') && readme.includes('size=1: 50'));

/* --- recompute both examples independently --- */
function naiveLineSum(chunks) {
  let t = 0;
  for (const c of chunks) t += c.split('\n').length;
  return t;
}
function slice(text, size) {
  const a = [];
  for (let i = 0; i < text.length; i += size) a.push(text.slice(i, i + size));
  return a;
}

{
  const csv = 'id,name,note\n1,Alice,"says hi, ok"\n2,Bob,plain\n';
  const w = naiveLineSum([csv]);
  const one = naiveLineSum(slice(csv, 1));
  console.log('  CSV fixture: whole=' + w + ' size=1=' + one);
  ok('CSV whole = 4', w === 4, 'got ' + w);
  ok('CSV size=1 = 50', one === 50, 'got ' + one);
}
{
  const five = 'a\nb\nc\nd\ne';
  const w = naiveLineSum([five]);
  const one = naiveLineSum(slice(five, 1));
  console.log('  5-line input: whole=' + w + ' size=1=' + one);
  ok('5-line whole = 5', w === 5, 'got ' + w);
  ok('5-line size=1 = 13', one === 13, 'got ' + one);
}

/* --- README links --- */
for (const u of [
  'writing-streaming-csv-quote-boundary.html',
  'writing-clarinet-gotchas.html',
]) {
  ok('README links ' + u, readme.includes(u));
}

/* --- no CJK anywhere in the shipped files --- */
const CJK = /[\u4e00-\u9fff]/;
for (const f of ['chunk-probe.js', 'README.md', 'verify.js', 'package.json', 'LICENSE']) {
  const t = fs.readFileSync(path.join(__dirname, f), 'utf8');
  ok(f + ' has no CJK', !CJK.test(t), 'found CJK characters');
}

/* --- CLI surface ---
   Note: the tool exits 1 when it finds bugs, which is its normal behaviour.
   execSync throws on non-zero exit, so capture stdout from the error too. */
function run(args) {
  try {
    return execSync('node chunk-probe.js ' + args, { cwd: __dirname, encoding: 'utf8' });
  } catch (e) {
    return e.stdout || '';
  }
}

{
  const help = run('--help');
  ok('--help works', help.includes('--max') && help.includes('--input'));
  ok('--help documents --json', help.includes('--json'));
  ok('--help documents exit codes', help.includes('Exit code'));
}
{
  const r = run('--input "x" --max 3');
  ok('--input works', r.includes('custom input'));
}
{
  const r = run('--max 30');
  ok('--max 30 works', r.includes('largest chunk size: 30'));
}

/* --- --json output ---
   The report must be parseable and agree with the text mode. */
{
  const raw = run('--json');
  let j = null;
  try { j = JSON.parse(raw); } catch (e) { j = null; }
  ok('--json emits valid JSON', j !== null, 'JSON.parse failed');

  if (j) {
    ok('--json has version', typeof j.version === 'string' && j.version.length > 0);
    ok('--json has ok flag', typeof j.ok === 'boolean');
    ok('--json has results array', Array.isArray(j.results) && j.results.length > 0);

    /* the counts must add up */
    const sum = j.inconsistent + j.consistentMeaningful + j.noDiagnosticPower;
    ok('--json counts sum to combinations', sum === j.combinations,
      sum + ' != ' + j.combinations);

    /* every record has the documented shape */
    const badShape = j.results.filter(
      (r) => !r.target || !r.fixture || typeof r.diffCount !== 'number' || !r.verdict);
    ok('--json every record has target/fixture/diffCount/verdict',
      badShape.length === 0, badShape.length + ' malformed');

    /* inconsistent count matches the records marked as such */
    const marked = j.results.filter((r) => r.verdict === 'inconsistent').length;
    ok('--json inconsistent count matches records', marked === j.inconsistent,
      marked + ' vs ' + j.inconsistent);

    /* a record marked inconsistent must carry a first diff */
    const missingDiff = j.results.filter(
      (r) => r.verdict === 'inconsistent' && r.firstDiffChunkSize === null);
    ok('--json inconsistent records carry firstDiffChunkSize',
      missingDiff.length === 0, missingDiff.length + ' missing');

    /* and the reverse: consistent records must not claim a diff */
    const spurious = j.results.filter(
      (r) => r.verdict !== 'inconsistent' && r.diffCount !== 0);
    ok('--json consistent records have diffCount 0', spurious.length === 0,
      spurious.length + ' have a diff');
  }
}

/* --- --quiet suppresses the text log but keeps JSON clean --- */
{
  const raw = run('--json --quiet');
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch (e) { parsed = null; }
  ok('--json --quiet is still valid JSON', parsed !== null);
}

/* --- invalid --max must fail loudly, not silently probe 0 sizes --- */
{
  let code = 0;
  let out = '';
  try {
    out = execSync('node chunk-probe.js --max 0', { cwd: __dirname, encoding: 'utf8', stdio: 'pipe' });
  } catch (e) {
    code = e.status;
    out = (e.stderr || '') + (e.stdout || '');
  }
  ok('--max 0 is rejected', code === 2, 'exit ' + code);
  ok('--max 0 explains why', /positive integer/.test(out), JSON.stringify(out.slice(0, 80)));
}

/* --- README's JSON sample must match the real output ---
   A documented sample that drifts from reality is worse than no sample. */
{
  const raw = run('--json');
  let j = null;
  try { j = JSON.parse(raw); } catch (e) { j = null; }
  if (j) {
    /* top-level numbers quoted in the README */
    ok('README quotes the real combinations count',
      readme.includes('"combinations": ' + j.combinations),
      'expected "combinations": ' + j.combinations);
    ok('README quotes the real inconsistent count',
      readme.includes('"inconsistent": ' + j.inconsistent),
      'expected "inconsistent": ' + j.inconsistent);
    ok('README quotes the real consistentMeaningful count',
      readme.includes('"consistentMeaningful": ' + j.consistentMeaningful),
      'expected "consistentMeaningful": ' + j.consistentMeaningful);

    /* first inconsistent record quoted in detail */
    const first = j.results.find((r) => r.verdict === 'inconsistent');
    if (first) {
      ok('README quotes the real inputBytes',
        readme.includes('"inputBytes": ' + first.inputBytes),
        'expected ' + first.inputBytes);
      ok('README quotes the real diffCount',
        readme.includes('"diffCount": ' + first.diffCount),
        'expected ' + first.diffCount);
      ok('README quotes the real target name', readme.includes('"target": "' + first.target + '"'));
      ok('README quotes the real fixture name', readme.includes('"fixture": "' + first.fixture + '"'));
    }
  }
  /* every verdict string documented in the README must be one the tool emits.
   *
   * Until 2026-11-30 this block read:
   *     const emitted = new Set(['inconsistent', 'consistent-meaningful',
   *       'no-diagnostic-power', 'no-control']);
   *     ok('tool can emit verdict X', emitted.has(v));
   * with the same four strings hand-written in both places. That assertion
   * could not fail: it compared a list against itself. Proof -- renaming
   * 'no-diagnostic-power' to 'renamed-verdict' inside chunk-probe.js left this
   * file at PASS 85 / FAIL 0.
   *
   * Now the set comes from the tool: the verdicts that actually appear in a
   * real --json run, plus the string literals in the source (so a verdict that
   * exists but no fixture triggers is still recognised). */
  const observedVerdicts = new Set(j.results.map((r) => r.verdict));
  const srcText = require('fs').readFileSync(
    require('path').join(__dirname, 'chunk-probe.js'), 'utf8');
  const sourceVerdicts = new Set(
    (srcText.match(/'(inconsistent|consistent-meaningful|no-diagnostic-power|no-control|renamed-[a-z-]+)'/g) || [])
      .map((s) => s.slice(1, -1)));

  ok('the verdict set was read from the tool, not hand-written',
     observedVerdicts.size > 0 || sourceVerdicts.size > 0,
     'neither the JSON run nor the source yielded any verdict string');

  const DOCUMENTED_VERDICTS = ['inconsistent', 'consistent-meaningful',
    'no-diagnostic-power', 'no-control'];
  for (const v of DOCUMENTED_VERDICTS) {
    ok('README documents verdict "' + v + '"', readme.includes('`' + v + '`'));
    /* The tool must actually contain this verdict: either it appears in a real
     * run, or the literal is present in the source. Renaming it in the source
     * now turns this red. */
    ok('tool can emit verdict "' + v + '"',
      observedVerdicts.has(v) || sourceVerdicts.has(v),
      'verdict ' + JSON.stringify(v) + ' appears neither in the --json output ('
      + JSON.stringify([...observedVerdicts]) + ') nor in the source ('
      + JSON.stringify([...sourceVerdicts]) + ')');
  }

  /* The reverse direction: the tool must not emit a verdict the README never
   * mentions. Otherwise the documentation has drifted behind the code. */
  const undocumented = [...observedVerdicts].filter(
    (v) => !readme.includes('`' + v + '`'));
  ok('every verdict the tool actually emits is documented',
     undocumented.length === 0,
     'undocumented verdicts: ' + JSON.stringify(undocumented));
}

console.log();
console.log(FENCE);
console.log('  Result: PASS ' + pass + ' / FAIL ' + fail);
console.log(FENCE);
process.exit(fail === 0 ? 0 : 1);
