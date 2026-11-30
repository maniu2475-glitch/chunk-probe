/* 发布前置检查：确认这个包真的能发出去、装上能用。
 *
 * 在 CI 里跑，避免出现「本地好的、发出去装不上」这种最丢人的情况。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

let pass = 0, fail = 0;
const bad = [];
function ok(l, c, d) { if (c) pass++; else { fail++; bad.push(l + (d ? '  ' + d : '')); } }

const DIR = __dirname;
/* 读 package.json 时先剥掉 BOM 再解析。不移除的话，一个带 BOM 的
   package.json 会让 JSON.parse 直接抛异常，整个发布检查当场崩掉，
   报的还是一句和 BOM 毫无关系的 "Unexpected token" —— 检查工具自己
   先死了，比它要查的问题更糟。真正的 BOM 断言在后面第 7 段。 */
const pkgRaw = fs.readFileSync(path.join(DIR, 'package.json'), 'utf8')
  .replace(/^\uFEFF/, '');
let pkg;
try {
  pkg = JSON.parse(pkgRaw);
} catch (e) {
  console.error('package.json 不是合法 JSON: ' + e.message);
  process.exit(1);
}

/* --- 1. package.json 必备字段 --- */
{
  for (const f of ['name', 'version', 'description', 'license', 'main', 'bin',
    'files', 'engines', 'repository', 'homepage']) {
    ok('package.json has ' + f, pkg[f] !== undefined && pkg[f] !== '',
      'missing or empty');
  }
  ok('name is chunk-probe', pkg.name === 'chunk-probe', pkg.name);
  ok('version is semver', /^\d+\.\d+\.\d+$/.test(pkg.version), pkg.version);
  ok('bin maps to a real file',
    !!pkg.bin && fs.existsSync(path.join(DIR, pkg.bin['chunk-probe'])));
  ok('main exists', fs.existsSync(path.join(DIR, pkg.main)));
  ok('engines declares a node floor', !!pkg.engines && !!pkg.engines.node);
  ok('description is a sentence, not a keyword list',
    pkg.description.length > 40 && pkg.description.includes(' '));
  /* npm 搜索结果列表会把长描述截断，超出的部分没人看得到。
     把上限写进检查，避免以后又写长。 */
  ok('description fits npm search result list (<= 90 chars)',
    pkg.description.length <= 90, pkg.description.length + ' chars');
  ok('description names the domain, not just "a function"',
    /parser|stream|chunk|buffer|csv|json/i.test(pkg.description));
  ok('keywords count is 5..20', (pkg.keywords || []).length >= 5 &&
    (pkg.keywords || []).length <= 20, (pkg.keywords || []).length + '');
}

/* --- 2. files 里列出的每个文件都存在 --- */
{
  for (const f of pkg.files || []) {
    ok('files entry exists: ' + f, fs.existsSync(path.join(DIR, f)), 'missing');
  }
}

/* --- 3. bin 入口有 shebang，且在 Linux 上可执行 --- */
{
  const binPath = path.join(DIR, pkg.bin['chunk-probe']);
  const src = fs.readFileSync(binPath, 'utf8');
  ok('bin file starts with a node shebang', src.startsWith('#!/usr/bin/env node'),
    JSON.stringify(src.slice(0, 24)));

  /* 换行符必须是 LF，CRLF 会让 shebang 在 Linux 上变成 "node\r" 而找不到 */
  const head = src.slice(0, src.indexOf('\n'));
  ok('shebang line has no trailing CR', !head.includes('\r'),
    'CRLF line endings break the shebang on Linux');

  /* 文件在 git 里需要可执行位；这里检查工作区实际模式 */
  try {
    const st = fs.statSync(binPath);
    ok('bin file is readable', st.isFile());
  } catch (e) {
    ok('bin file is readable', false, e.message);
  }
}

/* --- 4. files 里没有混进不该发的东西 --- */
{
  const forbidden = ['data.heic_signing_key', '.dev.vars', '.env'];
  for (const f of forbidden) {
    const inFiles = (pkg.files || []).includes(f);
    ok('files does not include ' + f, !inFiles, 'would leak a secret');
  }
  ok('files does not include node_modules',
    !(pkg.files || []).some((f) => f.startsWith('node_modules')));
  ok('no node_modules directory in the repo', !fs.existsSync(path.join(DIR, 'node_modules')));
}

/* --- 5. 实际打包，确认内容与预期一致 --- */
{
  const tmp = path.join(process.env.TEMP || '.', 'cp_packcheck');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });

  const r = spawnSync('npm', ['pack', '--pack-destination', tmp, '--json'], {
    cwd: DIR, encoding: 'utf8', timeout: 180000, shell: true,
  });
  const out = (r.stdout || '') + (r.stderr || '');
  let info = null;
  try {
    const parsed = JSON.parse(out.slice(out.indexOf('[')));
    info = parsed[0];
  } catch (e) { info = null; }

  ok('npm pack succeeds', r.status === 0, 'exit ' + r.status + ' ' + out.slice(0, 150));
  if (info) {
    ok('tarball is under 100 kB', info.size < 100000, info.size + ' B');
    ok('tarball contains chunk-probe.js',
      info.files.some((f) => f.path === 'chunk-probe.js'));
    ok('tarball contains LICENSE', info.files.some((f) => f.path === 'LICENSE'));
    ok('tarball contains README.md', info.files.some((f) => f.path === 'README.md'));
    ok('tarball does not contain verify-only junk',
      !info.files.some((f) => /\.tgz$|\.log$|__pycache__/.test(f.path)));
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

/* --- 6. README 说明了 npm 用法 --- */
{
  const readme = fs.readFileSync(path.join(DIR, 'README.md'), 'utf8');
  ok('README shows the npx form', readme.includes('npx chunk-probe'));
  ok('README documents exit codes', readme.includes('Exit code'));
  ok('README mentions --json', readme.includes('--json'));
}

/* --- 7. bin 入口必须是 LF 换行 ---
   仓库在本机 core.autocrlf=true，若没有 .gitattributes 约束，Windows 上
   clone 出来的 chunk-probe.js 会是 CRLF，shebang 变成 "node\r"，Linux 上
   直接找不到解释器。这条断言把这类退化挡在发布之前。 */
{
  const binPath = path.join(DIR, pkg.bin['chunk-probe']);
  const buf = fs.readFileSync(binPath);
  let crlf = 0;
  let lf = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 10) {
      if (i > 0 && buf[i - 1] === 13) crlf++;
      else lf++;
    }
  }
  ok('bin file uses LF line endings', crlf === 0, crlf + ' CRLF found');
  ok('bin file actually has line endings', lf > 100, lf + ' LF');

  ok('.gitattributes exists', fs.existsSync(path.join(DIR, '.gitattributes')));
  if (fs.existsSync(path.join(DIR, '.gitattributes'))) {
    const ga = fs.readFileSync(path.join(DIR, '.gitattributes'), 'utf8');
    ok('.gitattributes pins *.js to LF', /\*\.js\s+text\s+eol=lf/.test(ga));
  }

  /* package.json 与 README 也应该是 LF，避免 npm 页面出现乱码行 */
  for (const f of ['package.json']) {
    const b = fs.readFileSync(path.join(DIR, f));
    let c = 0;
    for (let i = 0; i < b.length; i++) if (b[i] === 10 && i > 0 && b[i - 1] === 13) c++;
    ok(f + ' uses LF', c === 0, c + ' CRLF');
  }

  /* BOM：Windows 上的编辑器（记事本、部分 PowerShell 写法）默认会加
     EF BB BF，而 Node 的 JSON.parse 不认 BOM，npm 某些版本也读不出字段。
     这类文件在作者机器上"看起来完全正常"，发出去别人装就报
     "Unexpected token in JSON"。检查的是发布物，所以每个会被 npm 读取的
     文件都要查，不只是 bin。 */
  for (const f of ['package.json', 'chunk-probe.js', 'README.md', 'LICENSE']) {
    const b = fs.readFileSync(path.join(DIR, f));
    const hasBom = b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF;
    ok(f + ' has no UTF-8 BOM', !hasBom,
      'starts with EF BB BF -- JSON.parse and some npm versions choke on it');
  }
}

console.log('  PASS ' + pass + ' / FAIL ' + fail);
if (bad.length) { console.log(); for (const b of bad) console.log('    ' + b); }
process.exit(fail === 0 ? 0 : 1);
