# chunk-probe

Finds the bug where a function gives different answers depending on how you
slice its input.

A zero-dependency consistency checker for **incremental / streaming parsers**.
Point it at a CSV parser, a JSON parser, or your own chunked reader, and it
reports every chunk size where the output stops matching what the same data
produces in one piece.

```bash
node chunk-probe.js
```

No dependencies. No install. No account.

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

## Options

```bash
node chunk-probe.js --max 64              # probe chunk sizes 1..64
node chunk-probe.js --input "your text"   # probe your own input
node chunk-probe.js --json                # machine-readable report
```

## Exit codes and JSON output

For CI you want a signal, not a paragraph. The exit code is:

| code | meaning |
|---|---|
| 0 | every target was consistent at every chunk size |
| 1 | at least one target was inconsistent (the bug was reproduced) |
| 2 | bad usage, e.g. `--max 0` |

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
      "firstDiffResult": [["i"], ["d"], ["", ""], ["n"], ["a"], ["m"], ["e"]]
    }
  ]
}
```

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
