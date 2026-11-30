/* 验证 stateful-line-count 修复后：
 *   1. 语义：split 约定下应得的行数（含 \r 的处理）
 *   2. 分块一致性
 *   3. 与 naive 对照是否还能区分（不能变成 no-diagnostic-power）
 */
'use strict';
const { TARGETS } = require('./chunk-probe.js');

const t = TARGETS.find((x) => x.name === 'stateful-line-count');
const naive = TARGETS.find((x) => x.name === 'naive-line-count');
function run(target, chunks) { let r; target.fn(chunks, (x) => { r = x; }); return r; }
function chunkify(s, cs) { const o = []; for (let i = 0; i < s.length; i += cs) o.push(s.slice(i, i + cs)); return o; }

let pass = 0, fail = 0;
function ok(l, c, d) { if (c) pass++; else { fail++; console.log('  FAIL ' + l + (d ? '  ' + d : '')); } }

/* split 约定下的期望行数：
 *   每个 \r、每个不跟在 \r 后的 \n 各 +1，最后再 +1（末尾那段）
 *   空输入 "" → 1
 */
const CASES = [
  ['LF trailing', 'a\nb\nc\n', 4],
  ['LF no trailing', 'a\nb\nc', 3],
  ['CRLF', 'a\r\nb\r\nc\r\n', 4],
  ['CR only', 'a\rb\rc\r', 4],
  ['CRLF mix LF', 'a\r\nb\nc\r\n', 4],
  ['single line', 'abc', 1],
  ['empty', '', 1],
  ['trailing LF', 'a\n', 2],
  ['blank lines', 'a\n\n\nb\n', 5],
];

console.log('='.repeat(72));
console.log('  1. 语义（split 约定）');
console.log('='.repeat(72));

for (const [label, input, want] of CASES) {
  const got = run(t, [input]);
  const okk = got === want;
  if (okk) pass++; else { fail++; }
  console.log('  ' + (okk ? 'OK  ' : 'FAIL') + '  ' + label.padEnd(16) +
    'input=' + JSON.stringify(input).padEnd(22) +
    'mine=' + String(got).padStart(2) + '  want=' + want);
}

console.log();
console.log('='.repeat(72));
console.log('  2. 分块一致性');
console.log('='.repeat(72));

let chunkFail = 0;
for (const [label, input, want] of CASES) {
  const base = run(t, [input]);
  const bad = [];
  for (let cs = 1; cs <= Math.max(1, input.length); cs++) {
    if (run(t, chunkify(input, cs)) !== base) bad.push(cs);
  }
  if (bad.length) {
    chunkFail++;
    console.log('  DIFF  ' + label + '  sizes: ' + bad.join(',') +
      '  base=' + base + '  cs=' + bad[0] + '=' + run(t, chunkify(input, bad[0])));
  }
}
console.log('  分块不一致: ' + chunkFail + ' / ' + CASES.length);

console.log();
console.log('='.repeat(72));
console.log('  3. 与 naive 对照是否还能区分');
console.log('='.repeat(72));

for (const [label, input] of CASES) {
  const mine = run(t, [input]);
  const nv = run(naive, chunkify(input, 3));
  const differ = mine !== nv;
  console.log('  ' + (differ ? 'differ' : 'SAME  ') + '  ' + label.padEnd(16) +
    'mine=' + String(mine).padStart(2) + '  naive(cs=3)=' + String(nv).padStart(3));
}

console.log();
console.log('='.repeat(72));
console.log('  PASS ' + pass + ' / FAIL ' + fail + '   分块不一致 ' + chunkFail);
console.log('='.repeat(72));
process.exit(fail === 0 && chunkFail === 0 ? 0 : 1);
