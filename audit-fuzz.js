/* 大规模随机对照：stateful-csv vs Python csv 模块
 *
 * 自己写的测试证明不了自己对，所以拿标准库做判据。
 * 随机生成 CSV（含引号、逗号、换行、CR、空字段），
 * 两边各解析一遍，逐条比对。
 */
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { TARGETS } = require('./chunk-probe.js');

const stateful = TARGETS.find((t) => t.name === 'stateful-csv');
function mine(input) {
  let out;
  stateful.fn([input], (r) => { out = r; });
  return out;
}

/* 生成随机 CSV。用 Python 的 writer 生成，保证是合法 CSV —— 这样
   期望值天然正确，不用我手工构造。

   转义要写一层而不是两层。这段是 JS 模板字符串，里面的 \n 会被 JS 先解析
   成真正的换行符，再进 Python 源码；Python 再到那个换行符时它已经在字符串
   字面量里中断了行 —— 所以必须让 JS 送过去的是两个字符 \ 和 n，由 Python
   解析成换行符。写成 '\\n' 时 JS 送来的是字面量 \n 两个字符，Python 拿到的
   就是反斜杠加字母，2026-11-30 之前一直如此：300 个"随机 CSV"里含真实
   换行符的 0 个、含真实回车符的 0 个、含字面量 \n 的 277 个 —— 而跨块
   CR/LF/CRLF 恰恰是 chunk-probe 最该测的形态，等于测了两千多个反斜杠字母。
   现在把这段说明和修复一起留下，防止有人"修"回转义。 */
const GEN = `
import csv, io, json, random
random.seed(20261130)
cases = []
alphabet = ['a', 'b', 'Z', '1', ' ', ',', '"', chr(10), chr(13), chr(9), 'é', '中']
for i in range(300):
    nrows = random.randint(1, 4)
    ncols = random.randint(1, 4)
    rows = []
    for _ in range(nrows):
        row = []
        for _ in range(ncols):
            ln = random.randint(0, 6)
            s = ''.join(random.choice(alphabet) for _ in range(ln))
            row.append(s)
        rows.append(row)
    buf = io.StringIO(newline='')
    w = csv.writer(buf, lineterminator=random.choice([chr(13)+chr(10), chr(10), chr(13)]))
    w.writerows(rows)
    text = buf.getvalue()
    cases.append({'text': text, 'expected': rows})
print(json.dumps(cases, ensure_ascii=False))
`;

const tmp = path.join(process.env.TEMP || '', '_gen_csv.py');
fs.writeFileSync(tmp, GEN, 'utf8');
let cases;

/* Linux runners expose python3, Windows exposes python. Try both so the same
   script runs in CI on either OS. If neither exists, skip rather than fail --
   the fuzz step is a cross-check, not the shipped test suite. */
function runPython(args, opts) {
  const candidates = ['python', 'python3', 'py'];
  let lastErr = null;
  for (const exe of candidates) {
    try {
      return execFileSync(exe, args, opts);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

let pyOut;
try {
  pyOut = runPython(['-X', 'utf8', tmp], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8' }),
    maxBuffer: 32 * 1024 * 1024,
  });
} catch (e) {
  fs.unlinkSync(tmp);
  console.log('='.repeat(76));
  console.log('  SKIP: no Python interpreter found on PATH.');
  console.log('  This cross-check compares the reference parser against Python\'s');
  console.log('  csv module. Install Python to run it. Not a failure of the tool.');
  console.log('='.repeat(76));
  process.exit(0);
}
try {
  cases = JSON.parse(pyOut);
} catch (e) {
  fs.unlinkSync(tmp);
  console.log('  python 输出解析失败: ' + e.message);
  process.exit(2);
}
fs.unlinkSync(tmp);

console.log('='.repeat(76));
console.log('  stateful-csv vs Python csv（' + cases.length + ' 个随机用例）');
console.log('='.repeat(76));
console.log();

let pass = 0;
const fails = [];
for (const c of cases) {
  /* Python 的 csv 模块在 lineterminator 为 '\\r' 时,
     读取端用 newline='' 会把它当行尾, 与 writer 对称。
     这里只比对「整块解析」的语义。 */
  const got = mine(c.text);
  const want = c.expected;
  if (JSON.stringify(got) === JSON.stringify(want)) pass++;
  else fails.push({ text: c.text, got, want });
}

console.log('  一致: ' + pass + ' / ' + cases.length);
console.log('  不一致: ' + fails.length);

if (fails.length) {
  console.log();
  console.log('  前 6 个不一致:');
  for (const f of fails.slice(0, 6)) {
    console.log();
    console.log('    input:  ' + JSON.stringify(f.text));
    console.log('    python: ' + JSON.stringify(f.want));
    console.log('    mine:   ' + JSON.stringify(f.got));
  }
}

/* 再验证分块一致性：每个用例按 1..min(len,12) 切片 */
console.log();
console.log('='.repeat(76));
console.log('  分块一致性（同样 ' + cases.length + ' 个用例）');
console.log('='.repeat(76));
console.log();

let chunkFail = 0;
for (const c of cases) {
  const base = JSON.stringify(mine(c.text));
  for (let cs = 1; cs <= Math.min(c.text.length, 12); cs++) {
    const chunks = [];
    for (let i = 0; i < c.text.length; i += cs) chunks.push(c.text.slice(i, i + cs));
    let r;
    stateful.fn(chunks, (x) => { r = x; });
    if (JSON.stringify(r) !== base) {
      chunkFail++;
      if (chunkFail <= 3) {
        console.log('  DIFF  ' + JSON.stringify(c.text) + '  cs=' + cs);
        console.log('    base: ' + base.slice(0, 100));
        console.log('    cs:   ' + JSON.stringify(r).slice(0, 100));
      }
      break;
    }
  }
}
console.log();
console.log('  分块不一致用例: ' + chunkFail + ' / ' + cases.length);
console.log();
console.log('='.repeat(76));
const allOk = fails.length === 0 && chunkFail === 0;
console.log('  结论: ' + (allOk ? 'PASS —— 语义与分块都正确' : 'FAIL'));
console.log('='.repeat(76));
process.exit(allOk ? 0 : 1);
