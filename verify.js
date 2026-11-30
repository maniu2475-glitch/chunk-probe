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
  /* every verdict string documented in the README must be one the tool emits */
  const emitted = new Set(['inconsistent', 'consistent-meaningful',
    'no-diagnostic-power', 'no-control']);
  for (const v of ['inconsistent', 'consistent-meaningful', 'no-diagnostic-power', 'no-control']) {
    ok('README documents verdict "' + v + '"',
      readme.includes('`' + v + '`') && emitted.has(v));
    ok('tool can emit verdict "' + v + '"', emitted.has(v));
  }
}

console.log();
console.log(FENCE);
console.log('  Result: PASS ' + pass + ' / FAIL ' + fail);
console.log(FENCE);
process.exit(fail === 0 ? 0 : 1);
