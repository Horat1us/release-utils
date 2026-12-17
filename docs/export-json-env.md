# Export JSON Env (`export-json-env`)

Exports the top-level fields of a JSON object, such as the `version` in `meta.json`, as environment variables named `<PREFIX><KEY>`: to `$GITHUB_ENV` in GitHub Actions, or as shell lines to `eval` anywhere else.

## Usage

```bash
export-json-env [file] [--prefix META_] [--output github-env|stdout]
```

| Argument | Default | Meaning |
| --- | --- | --- |
| `file` | `./meta.json` | The JSON file to read; it must hold an object |
| `--prefix` | `META_` | Prepended to every name; must match `[A-Z_][A-Z0-9_]*` |
| `--output` | `github-env` when `GITHUB_ENV` is set, else `stdout` | Where the variables go |

The prefix is required, so a JSON file can never set `PATH`, `BASH_ENV`, `LD_PRELOAD` or any other variable outside it.

## Names

A key becomes upper snake case: an `_` goes between a lowercase letter or digit and an uppercase letter, every character other than an ASCII letter or digit becomes `_`, and the result is uppercased.

| Key | Variable |
| --- | --- |
| `version` | `META_VERSION` |
| `buildNumber` | `META_BUILD_NUMBER` |
| `build-number`, `build.number` | `META_BUILD_NUMBER` |
| `URL` | `META_URL` |

Two keys that give the same name (`fooBar` and `foo_bar`) are an error, and so is an empty key.

## Values

| JSON | Exported as |
| --- | --- |
| string | as is, newlines included |
| `true`, `false` | `true`, `false` |
| number | JavaScript's `String(number)`: `42`, `0.5`, `1.5e-7`; `1.0` becomes `1` |
| `null`, array, object | skipped, with a warning on stderr |

A number outside the exact integer range (beyond `±9007199254740991`, such as `1e21` or a long ID) or one JSON cannot represent (`1e999`) is an error: write it as a string to keep its exact text. A string containing a NUL character is an error too, since no environment can hold one.

## Output

Nothing is written unless every field is valid: an error exits `1` with a message on stderr, and a skipped field is a warning only.

**`github-env`** appends each variable to the file named by `GITHUB_ENV` in GitHub's multiline form, with one random delimiter per run (a value that contains it is an error), and lists the exported names on stderr:

```text
META_VERSION<<ghadelimiter_1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed
1.2.3
ghadelimiter_1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed
```

**`stdout`** prints one POSIX shell line per variable, single-quoted so that newlines, `$`, backticks and quotes stay literal (a `'` is written as `'\''`). Load it with `eval` after the command succeeds, since `eval "$(export-json-env)"` exits `0` even when the command fails:

```bash
vars="$(export-json-env)" && eval "$vars"
echo "$META_VERSION"
```

```text
export META_VERSION='1.2.3'
export META_NOTES='first line
it'\''s the second'
```

## Example

```yaml
- run: npx --package @horat1us/release-utils export-json-env
- run: echo "Deploying $META_VERSION to $META_CHANNEL"
```
