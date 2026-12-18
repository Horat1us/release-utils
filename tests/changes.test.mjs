import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../changes/index.mjs", import.meta.url));

function repo(t) {
    const cwd = mkdtempSync(join(tmpdir(), "release-changes-"));
    t.after(() => rmSync(cwd, { force: true, recursive: true }));
    const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Example");
    git("config", "user.email", "test@example.org");
    const commit = (...messages) => git("commit", "-q", "--allow-empty", ...messages.flatMap(m => ["-m", m]));
    commit("initial");
    const run = (args, options) => {
        const result = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: "utf8", ...options });
        assert.equal(result.status, 0, result.stderr);
        return result;
    };
    return { git, commit, run, read: (...args) => JSON.parse(run(args).stdout) };
}

test("previous tag, repeated globs, first parent and explicit end", t => {
    const { git, commit, read } = repo(t);
    git("tag", "-a", "v1", "-m", "one");
    git("switch", "-q", "-c", "side");
    commit("side");
    git("tag", "v2");
    git("switch", "-q", "main");
    commit("feat: first");
    git("tag", "v2-ios");
    git("merge", "-q", "--no-ff", "side", "-m", "merge");
    git("tag", "v3");
    commit("later");
    const result = read("--commit=v3", "--match=x*", "--match=v*", "--exclude=*-ios", "--exclude=*-web");
    assert.equal(result.from, "v1");
    assert.equal(result.fromSha, git("rev-parse", "v1^{}"));
    assert.equal(result.toSha, git("rev-parse", "v3"));
    assert.deepEqual(result.commits.map(c => c.description), ["merge", "first"]);
    assert.equal(read("--match=v*").from, "v3");
});

test("explicit ancestor and both breaking footers", t => {
    const { commit, read } = repo(t);
    commit("feat(api)!: drop the v1 payload", `* feat(api)!: drop the v1 payload

BREAKING CHANGE: send v2 requests.

* chore: tidy the fixtures

* docs: update the guide

Co-authored-by: Example <e@example.org>`);
    commit("second", "BREAKING-CHANGE: " + "x".repeat(301));
    const { commits } = read("--since=HEAD~2");
    assert.deepEqual(commits.map(c => [c.breaking, c.breakingNote]), [[true, "x".repeat(300)], [true, "send v2 requests."]]);
});

test("a range of only version bumps is empty", t => {
    const { git, commit, read } = repo(t);
    git("tag", "v1");
    for (const bump of ["7.2.0", "v7.2.0", "26.09.1", "Release 7.2.0"]) commit(bump);
    const result = read("--match=v*");
    assert.equal(result.total, 0);
    assert.equal(result.truncated, false);
    assert.deepEqual(result.commits, []);
});

test("drops oldest commits at 200 entries and 32 KB", t => {
    const { git, commit, read, run } = repo(t);
    git("tag", "v1");
    for (let i = 0; i <= 200; i++) commit(String(i));
    const result = read("--match=v*");
    assert.equal(result.total, 201);
    assert.equal(result.truncated, true);
    assert.equal(result.commits.length, 200);
    assert.equal(result.commits.at(-1).description, "1");
    const long = "é".repeat(9000);
    commit(long);
    commit(long);
    const { stdout } = run(["--since=HEAD~2"]);
    assert.ok(Buffer.byteLength(stdout.trim()) <= 32768);
    assert.equal(JSON.parse(stdout).truncated, true);
    assert.deepEqual(JSON.parse(stdout).commits.map(c => c.description), [long]);
});

test("missing git, tag, ancestor or full history warns without output", t => {
    const { git, commit, run } = repo(t);
    git("tag", "v1");
    commit("next");
    git("clone", "-q", "--depth=1", "file://" + git("rev-parse", "--show-toplevel"), "shallow");
    for (const result of [
        run(["--match=v*"], { env: { PATH: "" } }),
        run(["--match=x*"]),
        run(["--since=HEAD", "--commit=v1"]),
        run(["--match=v*"], { cwd: join(git("rev-parse", "--show-toplevel"), "shallow") }),
    ]) {
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /history unavailable/);
    }
});
