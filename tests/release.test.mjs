import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RELEASE_SCRIPT = path.resolve(__dirname, "../release.mjs");

const GIT_ENV = {
    ...process.env,
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Example Author",
    GIT_AUTHOR_EMAIL: "author@example.com",
    GIT_COMMITTER_NAME: "Example Author",
    GIT_COMMITTER_EMAIL: "author@example.com",
};

function git(cwd, ...args) {
    const result = spawnSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
}

function withRepo(files, callback) {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-release-"));
    try {
        git(repoDir, "init", "-b", "main");
        fs.writeFileSync(path.join(repoDir, "README.md"), "hello\n");
        for (const [name, content] of Object.entries(files)) {
            fs.writeFileSync(path.join(repoDir, name), content);
        }
        git(repoDir, "add", ".");
        git(repoDir, "commit", "-m", "init");
        callback(repoDir);
    } finally {
        fs.rmSync(repoDir, { recursive: true, force: true });
    }
}

function release(cwd, ...args) {
    return spawnSync(RELEASE_SCRIPT, args, { cwd, env: GIT_ENV, encoding: "utf8" });
}

test("release bumps the package.json version, commits and tags it", () => {
    for (const [type, expected] of [["major", "2.0.0"], ["minor", "1.3.0"], ["patch", "1.2.4"]]) {
        withRepo({ "package.json": '{"version":"1.2.3"}\n' }, (repoDir) => {
            const result = release(repoDir, type);

            assert.equal(result.status, 0, result.stderr);
            assert.equal(JSON.parse(fs.readFileSync(path.join(repoDir, "package.json"))).version, expected);
            assert.equal(git(repoDir, "log", "-1", "--format=%s"), `Release ${expected}`);
            assert.equal(git(repoDir, "tag", "--points-at", "HEAD"), expected);
        });
    }
});

test("release prefers meta.json over package.json and keeps a trailing newline", () => {
    withRepo({ "meta.json": '{"version":"2.0.0"}\n', "package.json": '{"version":"1.0.0"}\n' }, (repoDir) => {
        const result = release(repoDir, "patch");

        assert.equal(result.status, 0, result.stderr);
        assert.equal(fs.readFileSync(path.join(repoDir, "meta.json"), "utf8"), '{\n  "version": "2.0.1"\n}\n');
        assert.equal(fs.readFileSync(path.join(repoDir, "package.json"), "utf8"), '{"version":"1.0.0"}\n');
    });
});

test("release falls back to the latest git tag without a commit", () => {
    withRepo({}, (repoDir) => {
        git(repoDir, "tag", "1.4.9");

        const result = release(repoDir, "patch");

        assert.equal(result.status, 0, result.stderr);
        assert.equal(git(repoDir, "tag", "--points-at", "HEAD"), "1.4.10\n1.4.9");
        assert.equal(git(repoDir, "rev-list", "--count", "HEAD"), "1");
    });
});

test("release keeps quotes and shell syntax in the commit message literal", () => {
    withRepo({ "package.json": '{"version":"1.2.3"}\n' }, (repoDir) => {
        const result = release(repoDir, "patch", "Fix user's", "$HOME", "$(id)", "handling");

        assert.equal(result.status, 0, result.stderr);
        assert.equal(git(repoDir, "log", "-1", "--format=%s"), "[1.2.4] Fix user's $HOME $(id) handling");
    });
});

test("release exits 1 on an invalid release type", () => {
    withRepo({ "package.json": '{"version":"1.2.3"}\n' }, (repoDir) => {
        const result = release(repoDir, "huge");

        assert.equal(result.status, 1);
        assert.match(result.stderr, /Invalid Release Type: major, minor, patch/);
        assert.equal(git(repoDir, "tag"), "");
    });
});

test("release exits 3 with a clear error when there is no version file or tag", () => {
    withRepo({}, (repoDir) => {
        const result = release(repoDir, "patch");

        assert.equal(result.status, 3);
        assert.match(result.stderr, /No file or git tag to update!/);
    });
});
