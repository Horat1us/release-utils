import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";

import { readGitCommit, withGitHubCommit, loadContext } from "../../notify/sources/github.mjs";
import { captureWarnings } from "./helpers.mjs";

const SHA = "a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0";
const BASE = { GITHUB_REPOSITORY: "org/repo" };
const URL_OF = (sha, server = "https://github.com") => `${server}/org/repo/commit/${sha}`;

test("withGitHubCommit fills unset commit details from git, explicit values first", () => {
    const fromGit = { sha: SHA, author: "Jane Doe", message: "feat: from git\n\nLine one\n" };
    const cases = [
        { env: BASE, refs: ["HEAD"], expected: { GITHUB_SHA: SHA, GIT_COMMIT_MESSAGE: fromGit.message, GIT_COMMIT_AUTHOR: "Jane Doe", GIT_COMMIT_URL: URL_OF(SHA) } },
        {
            env: { ...BASE, GITHUB_SHA: SHA, GITHUB_SERVER_URL: "https://github.example.com", GIT_COMMIT_MESSAGE: "fix: from env" },
            refs: [SHA],
            expected: { GITHUB_SHA: SHA, GIT_COMMIT_MESSAGE: "fix: from env", GIT_COMMIT_AUTHOR: "Jane Doe", GIT_COMMIT_URL: URL_OF(SHA, "https://github.example.com") },
        },
        {
            env: { ...BASE, GITHUB_SHA: "v1.2", GIT_COMMIT_MESSAGE: "m", GIT_COMMIT_AUTHOR: "Author" },
            refs: ["v1.2"],
            expected: { GITHUB_SHA: SHA, GIT_COMMIT_MESSAGE: "m", GIT_COMMIT_AUTHOR: "Author", GIT_COMMIT_URL: URL_OF(SHA) },
        },
        {
            env: { ...BASE, GITHUB_SHA: SHA, GIT_COMMIT_MESSAGE: "m", GIT_COMMIT_AUTHOR: "Author", GIT_COMMIT_URL: "https://github.com/org/repo/commit/123" },
            refs: [],
            expected: { GITHUB_SHA: SHA, GIT_COMMIT_MESSAGE: "m", GIT_COMMIT_AUTHOR: "Author", GIT_COMMIT_URL: "https://github.com/org/repo/commit/123" },
        },
    ];
    for (const { env, refs, expected } of cases) {
        const looked = [];
        const result = withGitHubCommit(env, "/unused", (ref) => { looked.push(ref); return fromGit; });
        assert.deepEqual(looked, refs);
        for (const [name, value] of Object.entries(expected)) {
            assert.equal(result[name], value, name);
        }
    }
});

test("withGitHubCommit warns and keeps going when the git lookup fails", () => {
    const { warnings, restore } = captureWarnings();
    let result;
    try {
        result = withGitHubCommit({ ...BASE, GITHUB_SHA: SHA }, "/unused", () => { throw new Error("fatal: not a git repository"); });
    } finally {
        restore();
    }
    assert.match(warnings.join("\n"), /could not read the git commit/);
    assert.equal(result.GIT_COMMIT_URL, URL_OF(SHA));
    assert.equal(result.GIT_COMMIT_MESSAGE, undefined);
    assert.equal(result.GIT_COMMIT_AUTHOR, undefined);
});

test("withGitHubCommit reads the commit from a real git checkout", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-git-"));
    const git = (...args) => execFileSync("git", ["-c", "user.name=Jane Doe", "-c", "user.email=jane@example.com", ...args], {
        cwd: repo, encoding: "utf8", stdio: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1" },
    }).trim();
    try {
        git("init", "-q");
        git("commit", "-q", "--allow-empty", "-m", "feat: from git", "-m", "Line one\nLine two");
        const sha = git("rev-parse", "HEAD");
        const env = withGitHubCommit(BASE, repo, readGitCommit);
        assert.equal(env.GITHUB_SHA, sha);
        assert.equal(env.GIT_COMMIT_URL, URL_OF(sha));
        assert.equal(env.GIT_COMMIT_AUTHOR, "Jane Doe");
        assert.equal(env.GIT_COMMIT_MESSAGE.trim(), "feat: from git\n\nLine one\nLine two");
    } finally {
        fs.rmSync(repo, { recursive: true, force: true });
    }
});

test("loadContext maps the GitHub Actions variables to the deploy context", () => {
    assert.deepEqual(loadContext({
        GITHUB_REPOSITORY: "org/repo", GITHUB_SERVER_URL: "https://github.example.com", GITHUB_RUN_ID: "99", GITHUB_RUN_NUMBER: "128",
        GITHUB_REF_TYPE: "branch", GITHUB_REF_NAME: "main", GITHUB_SHA: SHA, GITHUB_EVENT_BEFORE: "1".repeat(40), FAILURE: "1",
        GIT_COMMIT_URL: URL_OF(SHA), GIT_COMMIT_AUTHOR: "Jane Doe", GIT_COMMIT_MESSAGE: "m",
    }), {
        status: "failed", organization: "org", project: "repo", tag: undefined, branch: "main", commitUrl: URL_OF(SHA), author: "Jane Doe",
        commitMessage: "m", shortCommit: SHA, headCommit: SHA, prevCommit: "1".repeat(40), repoUrl: "https://github.example.com/org/repo",
        run: { label: "GitHub Actions", number: "128", url: "https://github.example.com/org/repo/actions/runs/99" },
    });

    const tagged = loadContext({ ...BASE, GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "v1.4.2", FAILURE: "0" });
    assert.equal(tagged.tag, "v1.4.2");
    assert.equal(tagged.branch, undefined);
    assert.equal(tagged.status, "success");
    assert.equal(tagged.run, undefined);
    assert.equal(tagged.repoUrl, "https://github.com/org/repo");
});
