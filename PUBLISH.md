# Publishing to npm

Everything is prepared and tested. Two steps remain, and both need a browser —
they cannot be done by a script.

## What is already done

- `package.json` is complete: name, version, description, bin, exports, files,
  repository, homepage, keywords, `engines: node >= 16`.
- Name `chunk-probe` is **free on npm** (registry returns 404).
- `chunk-probe.js` has `#!/usr/bin/env node` on line 1.
- The package was built with `npm pack` and installed into a clean directory.
  After install, all three ways of using it were verified to work:

| usage | command | result |
|---|---|---|
| CLI via bin | `npx chunk-probe --help` | works |
| Machine-readable | `npx chunk-probe --json` | valid JSON, 25 combinations |
| As a library | `require('chunk-probe')` | exports `probe`, `runChunked`, `TARGETS`, `FIXTURES`, `CONTROLS` |

Package size 15.6 kB, 7 files. `npm pack --dry-run` output is clean.

## Step 1 — create an npm account and log in

```bash
npm config set registry https://registry.npmjs.org
npm adduser
```

`npm adduser` opens a browser. Create the account (or log in), enable 2FA if
asked, and the CLI picks up the token automatically.

Note the registry change: this machine currently points at
`https://registry.npmmirror.com`, which is a read-only mirror. Publishing to a
mirror is not possible, so the registry has to point at npmjs.org for the
publish. If you would rather not change it globally, use the flag form instead:

```bash
npm publish --registry https://registry.npmjs.org
```

## Step 2 — publish

```bash
cd "D:\dsh\PROJECT 300K\chunk-probe"
npm publish --access public
```

`--access public` matters: without it npm may default the package to restricted
for a scoped-looking name, and a restricted publish on a free account fails.

## Step 3 — verify it is actually live

Do not trust the publish output. Check:

```bash
# the registry should return 200 within a minute or two
curl -s -o /dev/null -w "%{http_code}" https://registry.npmjs.org/chunk-probe

# and this should work from a machine that has never seen the package
npx chunk-probe@latest --max 5
```

If the registry still 404s after a few minutes, the publish did not land, even
if the command printed success.

## Why this is worth doing

The tool is not competing with the CSV libraries it tests — it points at them.
The npm listing is the one distribution channel that reaches people who are
already looking for a way to test their parser, without needing an introduction,
a domain, or an advertising budget.

Concretely, `chunk-probe` will appear in npm search for: `streaming`, `chunk`,
`chunked`, `parser`, `csv`, `testing`, `debugging`, `fuzzing`,
`differential-testing`. Someone debugging a streaming parser may find it. That is
the entire mechanism, and it costs nothing.

It is also the only channel available that does not require guessing an
address or asking someone to look.

## If something goes wrong

| symptom | cause | fix |
|---|---|---|
| `npm error code ENEEDAUTH` | not logged in | run `npm adduser` |
| `npm error code E403` | name taken, or 2FA required | name is currently free; if 403 appears, enable 2FA or use a scope |
| `npm error code E409` | version 1.0.0 already published | bump `version` in package.json and republish |
| published but npx finds an old version | registry cache | `npx chunk-probe@1.0.0` explicitly |

## What I will do once it is published

Nothing on your behalf. But the published version number, the registry URL and
the install command then belong in `MEASURED-FACTS.md` and the README, and the
tool stops depending on a GitHub link to be usable.
