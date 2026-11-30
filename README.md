# chunk-probe

Finds the bug where a function gives different answers depending on how you
slice its input.

A zero-dependency consistency checker for **incremental / streaming parsers**.
Point it at a CSV parser, a JSON parser, or your own chunked reader, and it
reports every chunk size where the output stops matching what the same data
produces in one piece.

```bash
git clone https://github.com/maniu2475-glitch/chunk-probe
cd chunk-probe
node chunk-probe.js               # default sweep: chunk sizes 1..20
node chunk-probe.js --max 64      # wider sweep: 1..64
node chunk-probe.js --json        # machine-readable, for CI
```

The default sweep is `--max 20`, so it probes chunk sizes 1 through 20 and no
further. Every number in the report — including `firstDiffChunkSize` — is
relative to that ceiling. A parser can look consistent at 20 and still break at
21, so a clean default run is evidence about sizes 1..20, not a proof. Raise
`--max` when the input is long, when quoted fields are long, or when you are
chasing a report that only reproduces at a specific chunk size.

No dependencies. No account. Exit code 0 = consistent, 1 = found a
disagreement, 2 = bad usage.

> **Not on npm yet.** `npx chunk-probe` will 404 until it is published. The
> clone commands above are the supported way in. If you'd rather not clone,
> download [`chunk-probe.js`](./chunk-probe.js) on its own — it is one file
> with no imports.

**Keywords:** chunked input, chunk boundary, streaming parser, incremental
parser, silent data corruption, buffer split, edge cases, fuzz-style
differential testing, Node.js CLI, dependency-free.

## The problem

You write a function. It works on your test string. You ship it. Then a user
pastes a file and gets different results than the same content typed by hand.

The cause is usually not a logic error. It is a **chunk boundary**: your
function was written for whole input, but it receives the input in pieces, and
some state that should survive across pieces was dropped.

This class of bug is nasty because:

- Nothing throws. The output is well-formed.
- The result depends on the transport. The same bytes give different answers.
- Small test inputs never hit it. Boundaries only fall in bad places on large
  or unlucky input.
- Unit tests using whole strings pass forever.

## What this tool does

Take the same input. Run it once as a whole string (the baseline). Then run it
again at every chunk size from 1 to N. Compare every result to the baseline.

If any chunk size produces a different result, you have the bug.

```
size | bufferedSplit matches whole? | naivePerChunk matches whole?
   1 |   YES                 |   no  <- BUG
   2 |   YES                 |   no  <- BUG
  ...
```

## How this differs from a normal unit test

A unit test asserts that `parse(input)` equals an expected value. It cannot
find this class of bug, because the bug is not a wrong answer — it is **two
different answers from the same bytes**. You need a second dimension to compare
against, and the natural one is the chunk size.

This also means the tool needs no fixtures to be written by hand and no
expected output to maintain. It generates the baseline at runtime by parsing
the input in one piece, then varies the delivery. Any divergence from that
self-generated baseline is reported. That works on code you have no tests for.

It is a differential test, in the same family as fuzzing — differing only in
what gets varied: not the input, but the boundaries.

## Built-in demo

Running it with no arguments probes five targets against five fixtures:

| target | what it is | result |
|---|---|---|
| `naive-csv-split` | splits each chunk independently | 5/5 fixtures wrong |
| `stateful-csv` | keeps `inQuotes` + `quotePending` across chunks | 5/5 fixtures correct |
| `naive-json-parse` | `JSON.parse` each chunk separately | 5/5 fixtures wrong |
| `naive-line-count` | sums `split('\n').length` per chunk | 5/5 fixtures wrong |
| `stateful-line-count` | subtracts the seam line | 5/5 fixtures correct |

```
  target x fixture combinations: 25
    inconsistent (real bug):  15
    consistent and meaningful: 10
    no diagnostic power:       0
```

## Consistent is not the same as correct

`stateful-csv` came through the five built-in fixtures clean, and it was still
wrong in three ways. Consistency only says the answer does not depend on how the
input was sliced. An implementation that is wrong the same way at every chunk
size passes every consistency check there is.

I found the three bugs by comparing `stateful-csv` against Python's `csv`
module and `csv-parse`, not by staring at it:

| input | was | now (matches Python and `csv-parse`) |
|---|---|---|
| `ab\rcd,e\n` | `[["abcd","e"]]` — CR silently dropped | `[["ab"],["cd","e"]]` |
| `a,b\rc,d\r` | `[["a","bc","d"]]` — lone CR not a row break | `[["a","b"],["c","d"]]` |
| `ab"cd,e\n` | `[["abcd,e\n"]]` — quote mid-field ate the rest | `[["ab"cd","e"]]` |

The third one turned the entire file into a single field, with no error. That is
the same failure shape as the bugs this tool is meant to find, committed by the
tool's own reference implementation.

`verify.js` now pins all three, at every chunk size, plus 300 randomised cases
generated by Python's `csv.writer` and checked against its reader. Use your own
implementation as the target and you get a differential test for free; use it as
the reference and you need a second opinion.

## Checking the checker

The package ships three scripts beyond the CLI. They are not required to use
`chunk-probe`; they exist so you can audit the tool instead of trusting it.

```bash
npm test              # node verify.js       — 87 assertions, no dependencies
npm run verify        # same as above
npm run audit         # node audit-linecount3.js — the line-count target, in detail
npm run fuzz          # node audit-fuzz.js   — 300 random CSVs vs Python's csv module
npm run demo          # node chunk-probe.js  — the default run
```

`npm test` runs `verify.js`, which needs nothing but Node. It is the one to put
in CI.

Two of the scripts have requirements worth knowing before you run them and
conclude something is broken:

| script | needs | if the requirement is missing |
|---|---|---|
| `verify.js` | Node only | — |
| `audit-linecount3.js` | Node only | — |
| `audit-fuzz.js` | **Python 3** on `PATH` | prints `SKIP: no Python interpreter found on PATH`, exits **0** |

`audit-fuzz.js` prints that skip message and exits 0 on purpose: it is a
cross-check against Python's standard library, not part of the tool's own
correctness. A machine without Python is not a machine where `chunk-probe` is
broken. If you want that cross-check to actually run, install Python 3 and rerun
it; if you want to see the tool fail rather than skip, run `npm test`.

## Options

```bash
node chunk-probe.js --max 64              # probe chunk sizes 1..64
node chunk-probe.js --input "your text"   # probe your own input
node chunk-probe.js --json                # machine-readable report
```

### Putting a real newline into `--input`

`--input` reads the argument exactly as the shell hands it over — no escaping,
no unquoting. That matters because the interesting inputs are the ones that
contain line endings, and every shell passes those differently. There is no
`--input-file`; if you need a multi-line input, use the syntax for your shell:

```bash
# bash / zsh: $'...' turns \n and \r into real bytes
node chunk-probe.js --input $'a,b\nc,d\n'
node chunk-probe.js --input $'a,b\r\nc,d\r\n'      # CRLF

# PowerShell: use a here-string or build the string first
$text = "a,b`r`nc,d`r`n"
node chunk-probe.js --input $text
```

Passing `"a,b\nc,d\n"` in bash without `$'...'` hands over eight characters and
two backslashes, not two lines. The report will then be about an input you did
not mean to test, and it will look perfectly consistent — which is the worst
possible answer. Check `inputBytes` in the `--json` output against the length
you expected before believing any verdict.

## Exit codes and JSON output

For CI you want a signal, not a paragraph. The exit code is:

| code | meaning |
|---|---|
| 0 | every target was consistent at every chunk size |
| 1 | at least one target was inconsistent (the bug was reproduced) |
| 2 | bad usage: `--max 0`, `--max abc`, `--max` with no value, or any unknown flag |

An unrecognised flag is exit 2, never a silent default run. Until 2026-11-30
`--nonsense-flag` fell through the argument loop untouched, printed 87 lines of
the default demo and exited 1 — which a CI job reads as "found the bug" rather
than "you typed it wrong".


`--json` prints one object instead of the text log, so a pipeline can read it:

```json
{
  "tool": "chunk-probe",
  "version": "1.0.0",
  "largestChunkSize": 20,
  "inputMode": "built-in",
  "combinations": 25,
  "inconsistent": 15,
  "consistentMeaningful": 10,
  "noDiagnosticPower": 0,
  "ok": false,
  "results": [
    {
      "target": "naive-csv-split",
      "fixture": "quoted comma",
      "inputBytes": 47,
      "maxChunk": 20,
      "verdict": "inconsistent",
      "diffCount": 20,
      "firstDiffChunkSize": 1,
      "baseline": [["id", "name", "note"], ["1", "Alice", "says hi", " ok"], ["2", "Bob", "plain"]],
      "firstDiffResult": [["i"], ["d"], ["", ""], ["n"], ["a"], ["m"], ["e"], "… 37 more"]
    }
  ]
}
```

The `firstDiffResult` array above is abridged — that record actually has 44
entries; the last element of the sample is a placeholder, not a real field. Every
other value in this sample is verbatim output of `node chunk-probe.js --json`.

`verdict` is one of:

- `inconsistent` — the bug. `diffCount` chunk sizes disagree.
- `consistent-meaningful` — no diff, and the paired control target fails on the
  same fixture, so the pass is informative rather than vacuous.
- `no-diagnostic-power` — no diff, but the control also passes, so the fixture
  cannot distinguish a correct parser from a broken one.
- `no-control` — no diff and no control target was declared for this target.

That third and fourth case matter. A green result from a fixture that no broken
parser fails is not evidence of anything, and the tool says so instead of
counting it as a pass.

`--quiet` suppresses the text log; it changes nothing when `--json` is used.

Standalone, `--quiet` empties stdout **and** stderr completely. The exit code is
then the whole answer — a caller that ignores it learns nothing at all, including
whether the run finished. Use `--quiet` when you are reading `$?` and nothing
else; use `--json` when you want the details without the progress log; use
neither when a human is going to look at the output.

## Using it on your own function

Add a target to `TARGETS`:

```js
{
  name: 'my-parser',
  note: 'what it does',
  fn: function (chunks, done) {
    // chunks is an array of strings; their concatenation is the full input
    // call done(result) when finished
  },
}
```

`result` is compared with `JSON.stringify`, so it must be serialisable.

If your result is a large structure, compare a hash or a count instead -- just
be aware that a lossy comparison can hide differences.

## Debugging a reported difference

When the tool reports `DIFF`, it prints the first chunk size that disagrees
plus both results. To reproduce it by hand and find the root cause:

1. Take the smallest failing chunk size. Larger ones often hide the cause.
2. Write the chunks out and look at which one ends mid-token — mid-field,
   mid-escape, mid-UTF-8-sequence, or mid-CRLF.
3. Ask what state the parser must carry across that seam. If none is carried,
   that is the bug.
4. Add the smallest input that still fails as a regression fixture.

Chunk size 1 is the most informative case: every token gets split, so a
missing state variable shows up immediately. It is also the least realistic,
which is why the tool probes a range rather than only 1.

## A rule I got wrong

My first version skipped targets whose output was a scalar, reasoning that a
number cannot depend on slicing. That is false. A 5-line input (`a\nb\nc\nd\ne`)
counted per chunk and summed gives **13** instead of 5 at 1-byte chunks:

```
input:  "a\nb\nc\nd\ne"
whole:  5
size=1: 13
```

And on a 3-line CSV fixture the same naive counter reports **50**:

```
whole:  4
size=1: 50
```

A scalar result is not evidence that a function is chunk-safe. The only
reliable check is to compare against a control implementation known to be
wrong: if the control also passes, the fixture has no diagnostic power for
that target.

The tool now does exactly that, and reports `n/a` instead of a green check
when a fixture cannot distinguish a correct implementation from a broken one.

## See also

Two long-form write-ups of the underlying bugs, with reproducible scripts:

- [Why your streaming CSV parser silently corrupts data](https://maniu2475-glitch.github.io/tools-en/writing-streaming-csv-quote-boundary.html)
- [Two clarinet gotchas that will corrupt your JSON stats](https://maniu2475-glitch.github.io/tools-en/writing-clarinet-gotchas.html)

## License

MIT
