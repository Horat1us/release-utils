import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../env/export-json.mjs");

// Runs the script in a temp dir holding meta.json, with only PATH and the given variables set.
function run(t, json, args = [], env = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-export-json-env-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    if (json !== undefined) {
        fs.writeFileSync(path.join(dir, "meta.json"), typeof json === "string" ? json : JSON.stringify(json));
    }
    const resolved = Object.fromEntries(Object.entries(env).map(([key, value]) => [key, value.replace("<dir>", dir)]));
    const result = spawnSync(process.execPath, [SCRIPT, ...args], {
        cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, ...resolved },
    });
    return { ...result, dir };
}

// What a POSIX shell sees after eval-ing the stdout output.
function evalInShell(output, names) {
    const script = `eval "$1"; printf '%s\\0' ${names.map((name) => `"$${name}"`).join(" ")}`;
    const result = spawnSync("sh", ["-c", script, "sh", output], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.split("\0").slice(0, -1);
}

test("exports scalars from ./meta.json with the META_ prefix as shell lines", (t) => {
    const { status, stdout, stderr } = run(t, { version: "1.2.3", buildNumber: 42, ratio: 0.5, beta: false });
    assert.equal(status, 0, stderr);
    assert.equal(stdout, "export META_VERSION='1.2.3'\nexport META_BUILD_NUMBER='42'\nexport META_RATIO='0.5'\nexport META_BETA='false'\n");
});

test("stdout output keeps multiline values, quotes and shell syntax intact through eval", (t) => {
    const message = "line one\nit's $HOME `id` \"two\"\n\nend\n";
    const { status, stdout, stderr } = run(t, { message, plain: "x" });
    assert.equal(status, 0, stderr);
    assert.deepEqual(evalInShell(stdout, ["META_MESSAGE", "META_PLAIN"]), [message, "x"]);
});

test("appends heredoc entries to GITHUB_ENV by default when it is set", (t) => {
    const { status, stdout, stderr, dir } = run(t, { version: "1.2.3", notes: "a\nb" }, [], { GITHUB_ENV: "<dir>/github-env" });
    assert.equal(status, 0, stderr);
    assert.equal(stdout, "");
    const written = fs.readFileSync(path.join(dir, "github-env"), "utf8");
    const delimiter = written.match(/^META_VERSION<<(ghadelimiter_[0-9a-f-]{36})\n/)[1];
    assert.equal(written, `META_VERSION<<${delimiter}\n1.2.3\n${delimiter}\nMETA_NOTES<<${delimiter}\na\nb\n${delimiter}\n`);
});

test("--output stdout wins over GITHUB_ENV, and --output github-env needs it", (t) => {
    const toStdout = run(t, { version: "1" }, ["--output", "stdout"], { GITHUB_ENV: "<dir>/github-env" });
    assert.equal(toStdout.stdout, "export META_VERSION='1'\n");
    assert.equal(fs.existsSync(path.join(toStdout.dir, "github-env")), false);

    const missing = run(t, { version: "1" }, ["--output", "github-env"]);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /--output github-env needs GITHUB_ENV/);
});

test("reads another file with another prefix", (t) => {
    const { dir } = run(t, undefined);
    fs.writeFileSync(path.join(dir, "build.json"), '{"channel":"beta"}');
    const result = spawnSync(process.execPath, [SCRIPT, "build.json", "--prefix", "BUILD_"], { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "export BUILD_CHANNEL='beta'\n");
});

for (const prefix of ["", "meta_", "1META_", "META-"]) {
    test(`rejects the prefix "${prefix}"`, (t) => {
        const { status, stdout, stderr } = run(t, { version: "1" }, ["--prefix", prefix]);
        assert.equal(status, 1);
        assert.equal(stdout, "");
        assert.match(stderr, /--prefix must match/);
    });
}

test("normalises camelCase, dashes and dots to upper snake case", (t) => {
    const { status, stdout, stderr } = run(t, { appVersion: "a", "build-id": "b", "git.sha": "c", v2Name: "d", URL: "e" });
    assert.equal(status, 0, stderr);
    assert.deepEqual(stdout.split("\n").filter(Boolean).map((line) => line.split("=")[0]),
        ["export META_APP_VERSION", "export META_BUILD_ID", "export META_GIT_SHA", "export META_V2_NAME", "export META_URL"]);
});

test("fails on keys that become the same name, and writes nothing", (t) => {
    const { status, stderr, dir } = run(t, { version: "1", fooBar: "a", foo_bar: "b" }, [], { GITHUB_ENV: "<dir>/github-env" });
    assert.equal(status, 1);
    assert.match(stderr, /"fooBar" and "foo_bar" both become META_FOO_BAR/);
    assert.equal(fs.existsSync(path.join(dir, "github-env")), false);
});

test("a key with a newline cannot inject another variable", (t) => {
    const { status, stdout } = run(t, { "a\nPATH": "x" });
    assert.equal(status, 0);
    assert.equal(stdout, "export META_A_PATH='x'\n");
});

test("skips null, arrays and objects with a warning", (t) => {
    const { status, stdout, stderr } = run(t, { version: "1", none: null, list: [1], nested: { a: 1 } });
    assert.equal(status, 0, stderr);
    assert.equal(stdout, "export META_VERSION='1'\n");
    assert.match(stderr, /skipping "none": null/);
    assert.match(stderr, /skipping "list": an array/);
    assert.match(stderr, /skipping "nested": an object/);
});

test("fails on numbers that are not exact", (t) => {
    for (const json of ['{"big":1e21}', '{"huge":1e999}', '{"id":12345678901234567890}']) {
        const { status, stderr } = run(t, json);
        assert.equal(status, 1, json);
        assert.match(stderr, /write it as a string/);
    }
});

test("fails clearly on a missing, invalid or non-object file", (t) => {
    const cases = [
        [undefined, /cannot read meta\.json: ENOENT/],
        ["{", /meta\.json is not valid JSON/],
        ["[1]", /must hold a JSON object/],
        ["null", /must hold a JSON object/],
        ['"text"', /must hold a JSON object/],
    ];
    for (const [json, message] of cases) {
        const { status, stdout, stderr } = run(t, json);
        assert.equal(status, 1);
        assert.equal(stdout, "");
        assert.match(stderr, message);
    }
});
