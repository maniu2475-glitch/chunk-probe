#!/usr/bin/env node
/* chunk-probe - find the bug where a function gives different answers
 * depending on how you slice its input.
 *
 * The problem: a function is correct on whole input, but produces different
 * results when fed the same bytes in slices. Nothing throws. The output is
 * well-formed but wrong.
 *
 * What this does: run the same input once as a whole string (baseline), then
 * again at every chunk size from 1 to N, and compare. Any difference is a bug.
 *
 * Usage:
 *   node chunk-probe.js
 *   node chunk-probe.js --max 64
 *   node chunk-probe.js --input "some text" --max 32
 *
 * No dependencies. No network. No account.
 */

'use strict';

/* ============================================================
   Targets under test.
   Each target is { name, note, fn }.
   fn(chunks, done) receives an array of string slices whose
   concatenation is the full input, and calls done(result).
   ============================================================ */

const TARGETS = [

  /* ---------- naive CSV line splitter ---------- */
  {
    name: 'naive-csv-split',
    note: 'Splits each chunk as it arrives, keeps no state across chunks.',
    fn: function (chunks, done) {
      const rows = [];
      for (const c of chunks) {
        const lines = c.split('\n');
        for (const line of lines) {
          if (line.length) rows.push(splitLine(line));
        }
      }
      done(rows);

      function splitLine(line) {
        return line.split(',').map(s => s.replace(/^"|"$/g, ''));
      }
    },
  },

  /* ---------- correct CSV with a quoting state machine ---------- */
  {
    name: 'stateful-csv',
    note: 'Keeps inQuotes and quotePending across chunk boundaries.',
    fn: function (chunks, done) {
      const rows = [];
      let field = '', row = [], inQuotes = false, quotePending = false;
      for (const c of chunks) {
        for (let i = 0; i < c.length; i++) {
          const ch = c[i];
          if (quotePending) {
            quotePending = false;
            if (ch === '"') { field += '"'; continue; }
            inQuotes = false;
            /* fall through to normal character handling */
          }
          if (inQuotes) {
            if (ch === '"') quotePending = true;
            else field += ch;
          } else {
            if (ch === '"') { inQuotes = true; }
            else if (ch === ',') { row.push(field); field = ''; }
            else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
            else if (ch === '\r') { /* skip */ }
            else field += ch;
          }
        }
      }
      if (field.length || row.length) { row.push(field); rows.push(row); }
      done(rows);
    },
  },

  /* ---------- naive JSON: parse each chunk independently ---------- */
  {
    name: 'naive-json-parse',
    note: 'JSON.parse each chunk on its own and collect the results.',
    fn: function (chunks, done) {
      const out = [];
      for (const c of chunks) {
        try { out.push(JSON.parse(c)); }
        catch (e) { out.push('ERR'); }
      }
      done(out);
    },
  },

  /* ---------- naive line counter ---------- */
  {
    name: 'naive-line-count',
    note: 'Sums split("\\n").length per chunk. Scalar output, still wrong.',
    fn: function (chunks, done) {
      let total = 0;
      for (const c of chunks) total += c.split('\n').length;
      done(total);
    },
  },

  /* ---------- correct line counter ---------- */
  {
    name: 'stateful-line-count',
    note: 'Subtracts the line double-counted at each seam.',
    fn: function (chunks, done) {
      let total = 0;
      for (let i = 0; i < chunks.length; i++) {
        total += chunks[i].split('\n').length;
        if (i > 0 && chunks[i].length > 0) total -= 1;
      }
      done(total);
    },
  },
];

/* Each target may name a control: an implementation known to be wrong.
   If the control also passes on a fixture, that fixture cannot distinguish
   a correct implementation from a broken one, so the pass means nothing. */
const CONTROLS = {
  'naive-csv-split': null,
  'stateful-csv': 'naive-csv-split',
  'naive-json-parse': null,
  'naive-line-count': null,
  'stateful-line-count': 'naive-line-count',
};

/* ============================================================
   Core: feed input in chunks and compare against the whole-input baseline.
   ============================================================ */

function runChunked(target, text, chunkSize) {
  const chunks = [];
  for (let i = 0; i < text.length; i += chunkSize) {
    chunks.push(text.slice(i, i + chunkSize));
  }
  let result;
  target.fn(chunks, (r) => { result = r; });
  return result;
}

function probe(target, text, maxChunk) {
  const baseline = runChunked(target, text, text.length || 1);
  const baseStr = JSON.stringify(baseline);
  const diffs = [];

  for (let size = 1; size <= maxChunk; size++) {
    const r = runChunked(target, text, size);
    const s = JSON.stringify(r);
    if (s !== baseStr) {
      diffs.push({ size, result: r, str: s });
    }
  }
  return { baseline, baseStr, diffs };
}

/* ============================================================
   Fixtures: each contains structure that breaks at boundaries.
   ============================================================ */

const FIXTURES = [
  {
    name: 'quoted comma',
    text: 'id,name,note\n1,Alice,"says hi, ok"\n2,Bob,plain\n',
  },
  {
    name: 'quoted newline',
    text: 'a,b\n1,"line one\nline two"\n2,x\n',
  },
  {
    name: 'escaped quote',
    text: 'a,b\n1,"she said ""hi"""\n2,z\n',
  },
  {
    name: 'json number',
    text: '{"n":123456,"m":789}',
  },
  {
    name: 'crlf',
    text: 'a,b\r\n1,2\r\n',
  },
];

/* ============================================================
   CLI
   ============================================================ */

function main() {
  const args = process.argv.slice(2);
  let maxChunk = 20;
  let customInput = null;
  let jsonOut = false;
  let quiet = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--max' && args[i + 1]) { maxChunk = parseInt(args[++i], 10); }
    else if (args[i] === '--input' && args[i + 1]) { customInput = args[++i]; }
    else if (args[i] === '--json') { jsonOut = true; }
    else if (args[i] === '--quiet' || args[i] === '-q') { quiet = true; }
    else if (args[i] === '--help' || args[i] === '-h') {
      console.log('Usage: node chunk-probe.js [--max N] [--input "text"] [--json] [--quiet]');
      console.log('  --max N        largest chunk size to probe, default 20');
      console.log('  --input TEXT   use this input instead of the built-in fixtures');
      console.log('  --json         print a machine-readable report instead of text');
      console.log('  --quiet, -q    suppress the text progress log');
      console.log('');
      console.log('Exit code: 0 if no inconsistency was found, 1 if any target was');
      console.log('inconsistent, 2 on a usage error.');
      return;
    }
  }

  if (!Number.isFinite(maxChunk) || maxChunk < 1) {
    console.error('chunk-probe: --max must be a positive integer');
    process.exit(2);
  }

  const fixtures = customInput !== null
    ? [{ name: 'custom input', text: customInput }]
    : FIXTURES;

  let totalChecks = 0;
  let totalBad = 0;
  let totalUninformative = 0;
  const records = [];

  const say = (s) => { if (!jsonOut && !quiet) console.log(s); };

  say('='.repeat(72));
  say('  chunk-probe  chunked-consistency check');
  say('  largest chunk size: ' + maxChunk);
  say('='.repeat(72));

  for (const target of TARGETS) {
    say('');
    say('target: ' + target.name);
    say('  ' + target.note);

    const controlName = CONTROLS[target.name];
    const control = controlName ? TARGETS.find(x => x.name === controlName) : null;
    if (control) say('  control: ' + controlName);

    for (const fx of fixtures) {
      const { baseline, diffs } = probe(target, fx.text, maxChunk);
      totalChecks++;

      const rec = {
        target: target.name,
        fixture: fx.name,
        inputBytes: fx.text.length,
        maxChunk: maxChunk,
        verdict: '',
        diffCount: diffs.length,
        firstDiffChunkSize: diffs.length ? diffs[0].size : null,
        baseline: baseline,
        firstDiffResult: diffs.length ? diffs[0].result : null,
      };

      if (diffs.length === 0) {
        if (control) {
          const ctl = probe(control, fx.text, maxChunk);
          if (ctl.diffs.length === 0) {
            totalUninformative++;
            rec.verdict = 'no-diagnostic-power';
            rec.controlDiffCount = 0;
            say('    n/a   ' + fx.name.padEnd(18) +
              'control also passes -> fixture has no diagnostic power');
          } else {
            rec.verdict = 'consistent-meaningful';
            rec.controlDiffCount = ctl.diffs.length;
            say('    OK    ' + fx.name.padEnd(18) +
              'consistent, and control fails (' + ctl.diffs.length + '/' + maxChunk +
              ') -> meaningful');
          }
        } else {
          totalUninformative++;
          rec.verdict = 'no-control';
          say('    n/a   ' + fx.name.padEnd(18) +
            'no control -> cannot tell a correct result from a vacuous one');
        }
      } else {
        totalBad++;
        rec.verdict = 'inconsistent';
        say('    DIFF  ' + fx.name.padEnd(18) +
          diffs.length + '/' + maxChunk + ' chunk sizes disagree   first: size=' + diffs[0].size);
        say('          whole input: ' + JSON.stringify(baseline).slice(0, 90));
        say('          size=' + diffs[0].size + ':      ' +
          JSON.stringify(diffs[0].result).slice(0, 90));
      }
      records.push(rec);
    }
  }

  const summary = {
    tool: 'chunk-probe',
    version: require('./package.json').version,
    largestChunkSize: maxChunk,
    inputMode: customInput !== null ? 'custom' : 'built-in',
    combinations: totalChecks,
    inconsistent: totalBad,
    consistentMeaningful: totalChecks - totalBad - totalUninformative,
    noDiagnosticPower: totalUninformative,
    ok: totalBad === 0,
    results: records,
  };

  if (jsonOut) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    say('');
    say('='.repeat(72));
    say('  target x fixture combinations: ' + totalChecks);
    say('    inconsistent (real bug):  ' + totalBad);
    say('    consistent and meaningful: ' + (totalChecks - totalBad - totalUninformative));
    say('    no diagnostic power:       ' + totalUninformative);
    say('');
    say('  "inconsistent" means the same function, given the same data,');
    say('  returns a different answer only because of how the input was');
    say('  sliced. That is the bug.');
    say('='.repeat(72));
  }

  process.exit(totalBad > 0 ? 1 : 0);
}

if (require.main === module) main();

module.exports = { probe, runChunked, TARGETS, FIXTURES, CONTROLS };
