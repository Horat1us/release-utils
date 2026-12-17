import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import * as util from "node:util";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { sendNotification } from "../notify/index.mjs";
import { collectSecrets } from "../notify/config.mjs";
import { formatErrorForLog } from "../utils/redact.mjs";
import {
    FAKE_BOT_TOKEN, FAKE_GH_TOKEN, FAKE_GH_TOKEN_B64, SOCKET_DROP, assertNoSecrets, captureWarnings, withMockServer,
} from "./notify/helpers.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_PATH = path.resolve(__dirname, "../notify/index.mjs");
const ARGV = ["node", "telegram-notify-deploy"];

const GITHUB_ENV = {
    TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN,
    TELEGRAM_CHAT_ID: "-100123456",
    GIT_COMMIT_MESSAGE: "test commit",
    GIT_COMMIT_AUTHOR: "Author",
    GIT_COMMIT_URL: "https://github.com/org/repo/commit/123",
    GITHUB_REPOSITORY: "org/repo",
    RELEASE_TYPE: "backend",
};

// A mock Telegram server that records every request and answers with `reply(req)` or by default.
const recordingServer = (requests, reply) => (req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
        requests.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : undefined });
        const answer = (reply && reply(req)) || {
            status: 200,
            body: { ok: true, result: { message_id: 42 } },
        };
        if (answer.status) {
            res.writeHead(answer.status, { "Content-Type": "application/json" });
            res.end(JSON.stringify(answer.body));
        }
    });
};

// Runs fn(baseUrl) against a recording mock server; returns the recorded requests next to the result.
const withRecording = async (fn, reply) => {
    const requests = [];
    const result = await withMockServer(recordingServer(requests, reply), (baseUrl) => fn(baseUrl));
    return { requests, result };
};

const send = (baseUrl, env, extra = {}) => sendNotification({
    env, argv: [...ARGV, ...(extra.args || [])], telegramApiBaseUrl: baseUrl, ...extra,
});

// Runs fn while collecting what it prints with console.log.
async function captureLog(fn) {
    const lines = [];
    const original = console.log;
    console.log = (...args) => lines.push(args.join(" "));
    try {
        return { result: await fn(), output: lines.join("\n") };
    } finally {
        console.log = original;
    }
}

test("sendNotification posts the expected Telegram payload in GitHub mode", async () => {
    const { requests, result } = await withRecording((baseUrl) => send(baseUrl, {
        ...GITHUB_ENV,
        GIT_COMMIT_MESSAGE: "fix: mask token",
        GIT_COMMIT_AUTHOR: "Test Author",
        GIT_COMMIT_URL: "https://github.com/org/repo/commit/abc1234",
        RELEASE_ENVIRONMENT: "production",
        GITHUB_REF_TYPE: "branch",
        GITHUB_REF_NAME: "main",
    }));

    assert.deepEqual(result, { message_id: 42 });
    assert.deepEqual(requests, [{
        method: "POST",
        url: `/bot${FAKE_BOT_TOKEN}/sendMessage`,
        body: {
            chat_id: "-100123456",
            parse_mode: "HTML",
            text: [
                "✅ <b>repo</b> <code>main</code>",
                "<blockquote expandable>fix: mask token</blockquote>",
                `<code>main</code> · <a href="https://github.com/org/repo/commit/abc1234">abc1234</a> · 👤 #test_author`,
                "#org · #repo\n#success · #backend · #production",
            ].join("\n\n"),
            link_preview_options: { is_disabled: true },
        },
    }]);
});

test("sendNotification posts the expected Telegram payload in AWS mode, with the commit from env.json, a local commit link and no GitHub request", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-test-"));
    const fetched = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (url, init) => {
        fetched.push(String(url));
        return originalFetch(url, init);
    };
    const capture = captureWarnings();
    try {
        fs.writeFileSync(path.join(cwd, "env.json"), JSON.stringify({
            CODEBUILD_BUILD_SUCCEEDING: "1",
            CODEBUILD_PROJECT: "org-site-release:1234",
            CODEBUILD_RESOLVED_SOURCE_VERSION: "f00dbabe" + "1".repeat(32),
            // The checkout's HEAD differs: the hash follows the linked build source.
            CODEBUILD_GIT_SHORT_COMMIT: "c0ffee0",
            CODEBUILD_GIT_MESSAGE: "fix(payments): guard callback\r\n\r\nEmpty body & no signature.\r\n",
            CODEBUILD_GIT_AUTHOR: "Jane Doe",
            CODEBUILD_BUILD_NUMBER: "42",
            CODEBUILD_BUILD_URL: "https://console.aws.amazon.com/codebuild/42",
            RELEASE_ORGANIZATION: "Example Co",
            RELEASE_PROJECT: "Web-App",
            RELEASE_TYPE: "web",
            RELEASE_ENVIRONMENT: "production",
            // Never read from env.json: the message must not be silent.
            TELEGRAM_SILENT: "always",
        }));
        fs.writeFileSync(path.join(cwd, "meta.json"), JSON.stringify({ version: "1.4.2" }));

        // A token left in the build changes nothing: the only request is the Telegram one.
        const { requests } = await withRecording((baseUrl) => send(baseUrl, {
            TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN, TELEGRAM_CHAT_ID: "-100123456",
            GITHUB_AUTH_TOKEN: FAKE_GH_TOKEN, REPO_OWNER: "example-org", REPO_NAME: "site",
        }, { cwd }));

        assert.deepEqual(requests.map(({ method, url }) => `${method} ${url}`), [`POST /bot${FAKE_BOT_TOKEN}/sendMessage`]);
        assert.deepEqual(fetched.map((url) => new URL(url).pathname), [`/bot${FAKE_BOT_TOKEN}/sendMessage`]);
        assert.deepEqual(capture.warnings, []);
        assert.deepEqual(requests[0].body, {
            chat_id: "-100123456",
            parse_mode: "HTML",
            text: [
                "✅ <b>Web-App</b> <code>1.4.2</code>",
                "<blockquote expandable>fix(payments): guard callback\n\nEmpty body &amp; no signature.</blockquote>",
                `<a href="https://github.com/example-org/site/commit/f00dbabe${"1".repeat(32)}">f00dbab</a> · 👤 #jane_doe`,
                "#example_co · #web_app\n#success · #web · #production",
                `AWS <a href="https://console.aws.amazon.com/codebuild/42">CodeBuild #42</a>`,
            ].join("\n\n"),
            link_preview_options: { is_disabled: true },
        });
    } finally {
        capture.restore();
        globalThis.fetch = originalFetch;
        fs.rmSync(cwd, { recursive: true, force: true });
    }
});

test("sendNotification links the CodeBuild commit only for a full SHA and a complete repository", async () => {
    const sha = "a".repeat(40);
    const repo = { REPO_OWNER: "example-org", REPO_NAME: "site" };
    const cases = [
        ["source SHA", { CODEBUILD_RESOLVED_SOURCE_VERSION: sha }, repo, sha],
        ["non-SHA source, checkout SHA", { CODEBUILD_RESOLVED_SOURCE_VERSION: "f00dbabe12345678", CODEBUILD_GIT_COMMIT: "b".repeat(40) }, repo, "b".repeat(40)],
        ["no revision", {}, repo, undefined],
        ["non-SHA revisions", { CODEBUILD_RESOLVED_SOURCE_VERSION: "refs/heads/master", CODEBUILD_GIT_COMMIT: "abc1234" }, repo, undefined],
        ["all-zero SHA", { CODEBUILD_RESOLVED_SOURCE_VERSION: "0".repeat(40) }, repo, undefined],
        ["no REPO_NAME", { CODEBUILD_RESOLVED_SOURCE_VERSION: sha }, { REPO_OWNER: "example-org" }, undefined],
        ["no REPO_OWNER", { CODEBUILD_RESOLVED_SOURCE_VERSION: sha }, { REPO_NAME: "site" }, undefined],
    ];
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-test-"));
    try {
        for (const [name, variables, env, linked] of cases) {
            fs.writeFileSync(path.join(cwd, "env.json"), JSON.stringify({
                CODEBUILD_BUILD_SUCCEEDING: "1", CODEBUILD_PROJECT: "site:1", CODEBUILD_GIT_AUTHOR: "Jane Doe",
                META_VERSION: "1.4.2", RELEASE_TYPE: "web", ...variables,
            }));
            const { output } = await captureLog(() => sendNotification({
                env: { TELEGRAM_CHAT_ID: "-100123456", ...env }, argv: [...ARGV, "--dry-run"], cwd,
            }));
            const commitLine = JSON.parse(output).text.split("\n\n")[1];
            assert.equal(commitLine, linked
                ? `<a href="https://github.com/example-org/site/commit/${linked}">${linked.slice(0, 7)}</a> · 👤 #jane_doe`
                : "👤 #jane_doe", name);
        }
    } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
    }
});

test("sendNotification --dry-run in AWS mode redacts a leftover GITHUB_AUTH_TOKEN", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-test-"));
    try {
        fs.writeFileSync(path.join(cwd, "env.json"), JSON.stringify({
            CODEBUILD_BUILD_SUCCEEDING: "1",
            CODEBUILD_PROJECT: "example-api:1234",
            CODEBUILD_GIT_MESSAGE: `leak ${FAKE_GH_TOKEN} ${FAKE_GH_TOKEN_B64}`,
            RELEASE_TYPE: "backend",
        }));
        const { output } = await captureLog(() => sendNotification({
            env: { TELEGRAM_CHAT_ID: "-100123456", GITHUB_AUTH_TOKEN: ` ${FAKE_GH_TOKEN} ` },
            argv: [...ARGV, "--dry-run"], cwd,
        }));
        assertNoSecrets(output);
        // The raw value takes its surrounding spaces with it.
        assert.match(output, /leak\[REDACTED\]\[REDACTED\]/);
    } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
    }
});

test("sendNotification does not leak the bot key when Telegram drops the connection, returns HTTP 400 or ok=false", async () => {
    const json = (status, body) => () => ({ status, body });
    const cases = [
        {
            name: "dropped connection", requests: 3, transient: true, delays: [1000, 3000],
            reply: (req) => { req.socket.destroy(); return { status: 0 }; },
            message: new RegExp(`^Telegram sendMessage failed \\(${SOCKET_DROP}\\):`),
        },
        {
            name: "HTTP 400", requests: 1, transient: false, delays: [],
            reply: json(400, { ok: false, error_code: 400, description: "Bad Request: chat not found" }),
            message: /^Telegram sendMessage failed \(HTTP 400.*Bad Request: chat not found/,
        },
        {
            name: "ok=false", requests: 1, transient: false, delays: [],
            reply: json(200, { ok: false, description: `Echoed url https://api.telegram.org/bot${FAKE_BOT_TOKEN}/sendMessage` }),
            message: /^Telegram sendMessage failed: Echoed url/,
        },
    ];
    for (const { name, reply, requests, transient, delays, message } of cases) {
        const sleeps = [];
        const { warnings, restore } = captureWarnings();
        let caught;
        let recorded;
        try {
            ({ requests: recorded } = await withRecording(async (baseUrl) => {
                try {
                    await send(baseUrl, { ...GITHUB_ENV }, { sleep: async (ms) => { sleeps.push(ms); } });
                } catch (err) {
                    caught = err;
                }
            }, reply));
        } finally {
            restore();
        }

        assert.ok(caught instanceof Error, name);
        assert.equal(recorded.length, requests, name);
        assert.equal(caught.transient === true, transient, name);
        assert.deepEqual(sleeps, delays, name);
        assert.match(caught.message, message, name);
        assert.equal(caught.cause, undefined);
        assert.equal(caught.response, undefined);
        assertNoSecrets(warnings.join("\n"));
        assertNoSecrets(util.inspect(caught, { depth: null }));
        assertNoSecrets(formatErrorForLog(caught, collectSecrets(GITHUB_ENV)));
    }
});

test("sendNotification --dry-run prints the payload normal mode sends, sends nothing and needs no bot key", async () => {
    const env = { ...GITHUB_ENV, RELEASE_URL: "https://example.com/release", RELEASE_URL_STYLE: "button" };
    const { requests, result } = await withRecording(async (baseUrl) => {
        await send(baseUrl, env);
        return captureLog(() => send(baseUrl, { ...env, TELEGRAM_BOT_API_KEY: "" }, { args: ["--dry-run"] }));
    });

    assert.equal(requests.length, 1, "Dry run sent a request");
    assert.equal(result.result.dryRun, true);
    assert.deepEqual(JSON.parse(result.output), requests[0].body);
});

test("sendNotification --dry-run still rejects an invalid configuration, and does not print secrets", async () => {
    for (const [args, message] of [[["--dry-run", "--release-type=mobile"], /Invalid release type "mobile"/], [["--dry-run=true"], /--dry-run does not take a value/]]) {
        await assert.rejects(
            sendNotification({ env: { ...GITHUB_ENV, TELEGRAM_BOT_API_KEY: "" }, argv: [...ARGV, ...args] }),
            (error) => message.test(error.message) && error.transient !== true
        );
    }

    const { result, output } = await captureLog(() => sendNotification({
        env: { ...GITHUB_ENV, GITHUB_AUTH_TOKEN: FAKE_GH_TOKEN, GIT_COMMIT_MESSAGE: `leak ${FAKE_BOT_TOKEN} ${FAKE_GH_TOKEN}` },
        argv: [...ARGV, "--dry-run"],
    }));
    assert.equal(result.dryRun, true);
    assertNoSecrets(output);
    assert.match(output, /leak \[REDACTED\] \[REDACTED\]/);
});

test("the CLI exits non-zero on a configuration error directly and through a symlink", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-bin-"));
    const symlinkPath = path.join(dir, "telegram-notify-deploy");
    try {
        fs.symlinkSync(INDEX_PATH, symlinkPath);
        for (const entry of [INDEX_PATH, symlinkPath]) {
            const result = spawnSync(process.execPath, [entry, "--release-type=bogus"], { encoding: "utf8", env: { PATH: process.env.PATH, ...GITHUB_ENV } });
            assert.equal(result.status, 255, entry);
            assert.match(result.stderr, /Invalid release type "bogus"/);
            assertNoSecrets(result.stderr);
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("the CLI exits 0 with a warning and no token leak on a transient network failure", async () => {
    const deadPort = await new Promise((resolve) => {
        const server = http.createServer();
        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address();
            server.close(() => resolve(port));
        });
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-bin-"));
    // fetch ignores HTTP(S)_PROXY, so the child process sends Telegram requests to a closed local port instead.
    const preloadPath = path.join(dir, "dead-telegram.mjs");
    try {
        fs.writeFileSync(preloadPath, `const realFetch = globalThis.fetch;
globalThis.fetch = (url, init) => realFetch(String(url).replace("https://api.telegram.org", "http://127.0.0.1:${deadPort}"), init);
`);
        const result = spawnSync(
            process.execPath,
            ["--import", pathToFileURL(preloadPath).href, INDEX_PATH],
            { encoding: "utf8", env: { PATH: process.env.PATH, ...GITHUB_ENV } }
        );

        assert.equal(result.status, 0);
        assert.match(result.stderr, /Warning: notification not sent after retries: Telegram sendMessage failed/);
        assertNoSecrets(result.stdout);
        assertNoSecrets(result.stderr);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("sendNotification reports --commit, then RELEASE_COMMIT, instead of GITHUB_SHA", async () => {
    const [head, other, flag] = ["a".repeat(40), "b".repeat(40), "c".repeat(40)];
    for (const [args, expected] of [[[], other], [[`--commit=${flag}`], flag]]) {
        const looked = [];
        const { result } = await captureLog(() => sendNotification({
            env: { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "org/repo", GITHUB_SHA: head, RELEASE_COMMIT: other, RELEASE_TYPE: "backend" },
            argv: [...ARGV, ...args, "--dry-run"],
            readCommit: (ref) => { looked.push(ref); return { sha: ref, author: "Bot", message: "chore: release" }; },
        }));
        assert.deepEqual(looked, [expected]);
        assert.ok(result.payload.text.includes(`<a href="https://github.com/org/repo/commit/${expected}">${expected.slice(0, 7)}</a>`));
    }
});

test("sendNotification reads the commit with git in GitHub Actions, and stays in GitHub mode when that fails", async () => {
    const sha = "a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0";
    const looked = [];
    const { warnings, restore } = captureWarnings();
    const { result } = await captureLog(() => sendNotification({
        env: { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "org/repo", GITHUB_SHA: sha, RELEASE_TYPE: "backend" },
        argv: [...ARGV, "--dry-run"],
        readCommit: (ref) => { looked.push(ref); throw new Error("fatal: not a git repository"); },
    }).finally(restore));
    assert.deepEqual(looked, [sha]);
    const outside = [];
    await captureLog(() => sendNotification({ env: GITHUB_ENV, argv: [...ARGV, "--dry-run"], readCommit: (ref) => { outside.push(ref); return {}; } }));
    assert.deepEqual(outside, []);
    assert.match(result.payload.text, /commit\/a1b2c3d4[0-9a-f]+">a1b2c3d<\/a>/);
});

test("GitHub Actions routes by direct ID, type, environment, default, then General with dry-run parity", async () => {
    const map = "production:11,test:22,type.android:33,type.package:44,default:55";
    for (const [type, environment, threadMap, direct, args, expected] of [
        ["package", "production", map, "66", ["--thread-id=77"], 77],
        ["package", "production", map, " 66 ", [], 66],
        ["package", "production", map, " ", [], 44],
        ["package", undefined, map, "", [], 44],
        ["android", "test", map, "", [], 33],
        ["web", "test", map, "", [], 22],
        ["web", "production", "production:11", "", [], 11],
        ["web", "dev", map, "", [], 55],
        ["web", undefined, map, "", [], 55],
        ["web", "dev", "production:11", "", [], undefined],
        ["web", "production", "  ", " ", [], undefined],
    ]) {
        const env = {
            ...GITHUB_ENV, GITHUB_ACTIONS: "true", RELEASE_TYPE: type, RELEASE_ENVIRONMENT: environment,
            TELEGRAM_THREAD_MAP: threadMap, TELEGRAM_THREAD_ID: direct,
        };
        const { requests, result } = await withRecording(async (url) => {
            await send(url, env, { args });
            return captureLog(() => send(url, env, { args: [...args, "--dry-run"] }));
        });
        assert.equal(requests.length, 1);
        assert.equal(requests[0].body.message_thread_id, expected);
        assert.deepEqual(JSON.parse(result.output), requests[0].body);
    }
});

test("CodeBuild routes using artifact release metadata and only process-level Telegram settings", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-threads-"));
    try {
        for (const [type, expected] of [["ios", 33], ["web", 22]]) {
            fs.writeFileSync(path.join(cwd, "env.json"), JSON.stringify({
                CODEBUILD_BUILD_SUCCEEDING: "1", CODEBUILD_PROJECT: "example:42",
                RELEASE_TYPE: type, RELEASE_ENVIRONMENT: "test",
                TELEGRAM_THREAD_ID: "88", TELEGRAM_THREAD_MAP: "test:99",
            }));
            const { requests } = await withRecording((url) => send(url, {
                TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN, TELEGRAM_CHAT_ID: "-123",
                TELEGRAM_THREAD_MAP: "production:11 test:22 type.ios:33 type.package:44",
            }, { cwd, args: ["--release-type=package", "--environment=production"] }));
            assert.equal(requests[0].body.message_thread_id, expected);
        }
    } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
    }
});

test("the CLI exits non-zero on a rejected topic without resending to another destination", () => {
    const mock = `globalThis.fetch = async (url, init) => {
        console.log(JSON.parse(init.body).message_thread_id);
        return Response.json({ ok: false, description: "Bad Request: message thread not found" }, { status: 400 });
    };`;
    const result = spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(mock)}`, INDEX_PATH], {
        encoding: "utf8",
        env: { ...GITHUB_ENV, RELEASE_ENVIRONMENT: "production", TELEGRAM_THREAD_MAP: "production:11,default:22" },
    });
    assert.equal(result.status, 255);
    assert.match(result.stderr, /message thread not found/);
    assert.equal(result.stdout.trim(), "11");
});
