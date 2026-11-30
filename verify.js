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
}
{
  const r = run('--input "x" --max 3');
  ok('--input works', r.includes('custom input'));
}
{
  const r = run('--max 30');
  ok('--max 30 works', r.includes('largest chunk size: 30'));
}

console.log();
console.log(FENCE);
console.log('  Result: PASS ' + pass + ' / FAIL ' + fail);
console.log(FENCE);
process.exit(fail === 0 ? 0 : 1);
