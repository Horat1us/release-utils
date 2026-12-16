import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { collectSecrets } from "../../notify/config.mjs";
import { readVariables, loadContext } from "../../notify/sources/aws.mjs";
import { FAKE_GH_TOKEN, FAKE_GH_TOKEN_B64, SOCKET_DROP, assertNoSecrets, captureWarnings, withMockServer } from "./helpers.mjs";

const ENV_JSON = { CODEBUILD_BUILD_SUCCEEDING: "1", CODEBUILD_PROJECT: "example-service:1", RELEASE_TYPE: "backend" };
const NOW = 1_700_000_000_000;
const noSleep = async () => {};
const load = (variables, env = {}, options = {}) => loadContext(variables, env, { githubApiBaseUrl: "http://unused", sleep: noSleep, now: () => NOW, secrets: [], ...options });

test("readVariables takes META_VERSION from env.json, then meta.json's version", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-test-"));
    const cases = [
        [{ META_VERSION: "2.0.0" }, { version: "3" }, "2.0.0"],
        [{ META_VERSION: "" }, { version: "1.5.0" }, "1.5.0"],
        [{ META_VERSION: "2.0.0" }, {}, "2.0.0"],
        [{}, { version: 3 }, undefined],
        [{ META_VERSION: "2.0.0" }, undefined, "2.0.0"],
    ];
    try {
        for (const [envJson, meta, version] of cases) {
            fs.writeFileSync(path.join(dir, "env.json"), JSON.stringify({ ...ENV_JSON, ...envJson }));
            fs.rmSync(path.join(dir, "meta.json"), { force: true });
            if (meta) {
                fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(meta));
            }
            const variables = await readVariables(dir);
            assert.equal(variables.RELEASE_TYPE, "backend");
            assert.equal(variables.META_VERSION || undefined, version, JSON.stringify([envJson, meta]));
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("loadContext maps the CodeBuild variables to the deploy context", async () => {
    const context = await load({
        ...ENV_JSON,
        CODEBUILD_PROJECT: "org-site-release:1234",
        CODEBUILD_GIT_BRANCH: "master",
        CODEBUILD_GIT_TAG: "v1.4.2",
        CODEBUILD_GIT_COMMIT: "2".repeat(40),
        CODEBUILD_WEBHOOK_PREV_COMMIT: "1".repeat(40),
        CODEBUILD_GIT_SHORT_COMMIT: "2222222",
        CODEBUILD_GIT_MESSAGE: "fallback message",
        CODEBUILD_GIT_AUTHOR: "Fallback Author",
        CODEBUILD_BUILD_NUMBER: "42",
        CODEBUILD_BUILD_URL: "https://console.aws.amazon.com/codebuild/42",
        CODEBUILD_START_TIME: String(NOW - 42_000),
        META_VERSION: "1.4.2",
    }, { REPO_OWNER: "example-org", REPO_NAME: "site" });

    assert.deepEqual(context, {
        status: "success", organization: "example-org", project: "site", version: "1.4.2", tag: "v1.4.2", branch: "master",
        commitUrl: undefined, author: "Fallback Author", commitMessage: "fallback message", shortCommit: "2222222",
        headCommit: "2".repeat(40), prevCommit: "1".repeat(40), repoUrl: "https://github.com/example-org/site",
        run: { provider: "AWS", label: "CodeBuild", number: "42", url: "https://console.aws.amazon.com/codebuild/42", durationMs: 42_000 },
    });
    assert.equal((await load({ ...ENV_JSON, CODEBUILD_GIT_BRANCH: "HEAD" })).branch, undefined);
    assert.equal((await load({ ...ENV_JSON, CODEBUILD_BUILD_SUCCEEDING: "0" })).status, "failed");
});

test("loadContext keeps an artifact commit message even without an author", async () => {
    const context = await load({ ...ENV_JSON, CODEBUILD_GIT_MESSAGE: "Subject\n\n  Body" });
    assert.equal(context.commitMessage, "Subject\n\n  Body");
    assert.equal(context.author, undefined);
});

test("loadContext ignores a start time in the future, a day old or not a number", async () => {
    for (const startTime of [NOW + 1000, NOW - 24 * 60 * 60 * 1000, "not-a-number"]) {
        const variables = { ...ENV_JSON, CODEBUILD_BUILD_NUMBER: "42", CODEBUILD_BUILD_URL: "https://console.aws.amazon.com/codebuild/42", CODEBUILD_START_TIME: String(startTime) };
        assert.equal((await load(variables)).run.durationMs, undefined, String(startTime));
    }
});

test("loadContext reads the commit from GitHub, and falls back to the CODEBUILD_GIT_* variables without leaking the token", async () => {
    const variables = {
        ...ENV_JSON,
        CODEBUILD_RESOLVED_SOURCE_VERSION: "deadbeef1234",
        CODEBUILD_GIT_MESSAGE: "fallback commit message",
        CODEBUILD_GIT_AUTHOR: "Fallback Author",
    };
    const env = { GITHUB_AUTH_TOKEN: FAKE_GH_TOKEN, REPO_OWNER: "example-org", REPO_NAME: "example-repo" };
    const secrets = collectSecrets(env);
    let requests = [];
    let respond;
    await withMockServer(
        (req, res) => {
            requests.push({ url: req.url, authorization: req.headers.authorization });
            respond(req, res);
        },
        async (baseUrl) => {
            respond = (req, res) => {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ html_url: "https://github.com/example-org/example-repo/commit/deadbeef1234", author: { name: "Jane Doe" }, message: "fix: from GitHub" }));
            };
            const found = await load(variables, env, { githubApiBaseUrl: baseUrl, secrets });
            assert.deepEqual(requests, [{
                url: "/repos/example-org/example-repo/git/commits/deadbeef1234",
                authorization: `Basic ${FAKE_GH_TOKEN_B64}`,
            }]);
            assert.equal(found.commitUrl, "https://github.com/example-org/example-repo/commit/deadbeef1234");
            assert.equal(found.author, "Jane Doe");
            assert.equal(found.commitMessage, "fix: from GitHub");

            const failures = [
                [(req, res) => { res.writeHead(401, { "Content-Type": "application/json" }); res.end(JSON.stringify({ message: `Bad credentials ${FAKE_GH_TOKEN}` })); }, 1, /GitHub getCommitInfo failed \(HTTP 401.*Bad credentials/],
                [(req) => { req.socket.destroy(); }, 3, new RegExp(`GitHub getCommitInfo failed \\(${SOCKET_DROP}\\):`)],
                [(req, res) => { res.writeHead(500, { "Content-Type": "application/json" }); res.end(JSON.stringify({ message: "Server Error" })); }, 3, /GitHub getCommitInfo failed \(HTTP 500/],
            ];
            for (const [handler, attempts, warning] of failures) {
                respond = handler;
                requests = [];
                const { warnings, restore } = captureWarnings();
                let context;
                try {
                    context = await load(variables, env, { githubApiBaseUrl: baseUrl, secrets });
                } finally {
                    restore();
                }
                assert.equal(requests.length, attempts);
                assert.match(warnings.join("\n"), warning);
                assert.match(warnings.join("\n"), /falling back to CODEBUILD_GIT_MESSAGE/);
                assertNoSecrets(warnings.join("\n"));
                assert.equal(context.author, "Fallback Author");
                assert.equal(context.commitMessage, "fallback commit message");
                assert.equal(context.commitUrl, undefined);
            }
        }
    );
});
