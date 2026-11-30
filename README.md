# chunk-probe

Finds the bug where a function gives different answers depending on how you
slice its input.

```bash
node chunk-probe.js
```

No dependencies. No install. No account.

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
```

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
