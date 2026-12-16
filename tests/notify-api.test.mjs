import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as util from "node:util";

import { sendDeployNotice } from "../notify/api.mjs";
import { sendDeployNoticeWith } from "../notify/deliver.mjs";
import { FAKE_BOT_TOKEN, assertNoSecrets, captureWarnings, withMockServer } from "./notify/helpers.mjs";

const DEPLOYMENT = { status: "success", organization: "example-org", project: "example-api", releaseType: "backend", environment: "production" };
const TELEGRAM = { botApiKey: FAKE_BOT_TOKEN, chatId: "-100123456" };

// Runs the API against a mock Telegram that records its requests; `reply` may change the answer.
const send = async (deployment, options, reply) => {
    const requests = [];
    const sleeps = [];
    let caught;
    let result;
    const { warnings, restore } = captureWarnings();
    try {
        await withMockServer((req, res) => {
            let body = "";
            req.on("data", (chunk) => { body += chunk; });
            req.on("end", () => {
                requests.push({ url: req.url, body: JSON.parse(body) });
                const answer = reply?.(req);
                if (answer?.drop) {
                    req.socket.destroy();
                    return;
                }
                res.writeHead(answer?.status ?? 200, { "Content-Type": "application/json" });
                res.end(JSON.stringify(answer?.body ?? { ok: true, result: { message_id: 42 } }));
            });
        }, async (baseUrl) => {
            try {
                result = await sendDeployNoticeWith(deployment, options, { telegramApiBaseUrl: baseUrl, sleep: async (ms) => { sleeps.push(ms); } });
            } catch (error) {
                caught = error;
            }
        });
    } finally {
        restore();
    }
    return { requests, sleeps, warnings, caught, result };
};

const captureLog = async (fn) => {
    const lines = [];
    const original = console.log;
    console.log = (...args) => lines.push(args.join(" "));
    try {
        return { result: await fn(), output: lines.join("\n") };
    } finally {
        console.log = original;
    }
};

const statusCases = [
    ["success", "✅", "#success"],
    ["failed", "🛑", "#failed"],
    ["cancelled", "⏹️", "#cancelled"],
    ["superseded", "⏭️", "#superseded"],
];
for (const [status, emoji, hashtag] of statusCases) {
    test(`sendDeployNotice renders the ${status} status`, async () => {
        const { requests, result } = await send({ ...DEPLOYMENT, status }, { telegram: TELEGRAM });
        assert.deepEqual(result, { message_id: 42 });
        assert.equal(requests.length, 1);
        assert.equal(requests[0].url, `/bot${FAKE_BOT_TOKEN}/sendMessage`);
        assert.equal(requests[0].body.chat_id, "-100123456");
        assert.equal(requests[0].body.text, `${emoji} <b>example-api</b>\n\n#example_org · #example_api\n${hashtag} · #backend · #production`);
    });
}

// The examples of docs/telegram-notify.md. The API takes no run link, so the CI line has no CI item.
const exampleCases = [
    {
        name: "package release",
        deployment: {
            organization: "example-org", project: "example-lib", tag: "v5.2.0", releaseType: "package", environment: "production",
            tags: ["staged"], commit: { message: "chore(release): 5.2.0 (#101)", author: "developer", sha: "1b6b04f", url: "https://github.com/example-org/example-lib/commit/1b6b04f" },
            repositoryUrl: "https://github.com/example-org/example-lib", previousCommit: "1111111",
            releaseUrl: { url: "https://example.com", style: "link" },
        },
        expected: [
            "✅ <b>example-lib</b> <code>v5.2.0</code>",
            "<blockquote expandable>chore(release): 5.2.0 (#101)</blockquote>",
            '<a href="https://github.com/example-org/example-lib/commit/1b6b04f">1b6b04f</a> · 👤 #developer',
            "#example_org · #example_lib\n#success · #package · #production · #staged",
            '<a href="https://github.com/example-org/example-lib/compare/1111111...1b6b04f">Diff</a> · <a href="https://example.com">Open ↗</a>',
        ],
    },
    {
        name: "production deployment",
        deployment: {
            organization: "example-org", project: "example-api", version: "2026.12.15", branch: "master", releaseType: "backend", environment: "production",
            actor: "maintainer", releaseUrl: { url: "https://example.com", style: "link" },
            commit: {
                message: "fix(payment): handle duplicate payment callbacks\r\n\r\nPrevent processing the same transaction twice.\r\nAdd regression coverage for repeated callbacks.\r\n",
                author: "developer", sha: "a1b2c3d", url: "https://github.com/example-org/example-api/commit/a1b2c3d",
            },
            repositoryUrl: "https://github.com/example-org/example-api", previousCommit: "1111111",
        },
        expected: [
            "✅ <b>example-api</b> <code>2026.12.15</code>",
            "<blockquote expandable>fix(payment): handle duplicate payment callbacks\n\nPrevent processing the same transaction twice.\nAdd regression coverage for repeated callbacks.</blockquote>",
            '<code>master</code> · <a href="https://github.com/example-org/example-api/commit/a1b2c3d">a1b2c3d</a> · 👤 #developer · ▶️ #maintainer',
            "#example_org · #example_api\n#success · #backend · #production",
            '<a href="https://github.com/example-org/example-api/compare/1111111...a1b2c3d">Diff</a> · <a href="https://example.com">Open ↗</a>',
        ],
    },
    {
        name: "failed test deployment",
        deployment: {
            status: "failed", organization: "example-org", project: "personal-area", version: "2026.12.8", branch: "develop", releaseType: "web", environment: "test",
            commit: { message: "feat(auth): introduce biometric authentication", author: "developer", sha: "f3a42bc", url: "https://github.com/example-org/personal-area/commit/f3a42bc" },
            repositoryUrl: "https://github.com/example-org/personal-area", previousCommit: "1111111",
        },
        expected: [
            "🛑🧪 <b>personal-area</b> <code>2026.12.8</code>",
            "<blockquote expandable>feat(auth): introduce biometric authentication</blockquote>",
            '<code>develop</code> · <a href="https://github.com/example-org/personal-area/commit/f3a42bc">f3a42bc</a> · 👤 #developer',
            "#example_org · #personal_area\n#failed · #web · #test",
            '<a href="https://github.com/example-org/personal-area/compare/1111111...f3a42bc">Diff</a>',
        ],
    },
    {
        name: "mobile release",
        deployment: {
            organization: "example-org", project: "personal-area", version: "2.4.1", branch: "master", releaseType: "android", environment: "production",
            releaseUrl: { url: "https://example.com", style: "link" },
            commit: { message: "feat(mobile): add push notification preferences", author: "developer", sha: "12ab34c", url: "https://github.com/example-org/personal-area/commit/12ab34c" },
            repositoryUrl: "https://github.com/example-org/personal-area", previousCommit: "1111111",
        },
        expected: [
            "✅ <b>personal-area</b> · Android <code>2.4.1</code>",
            "<blockquote expandable>feat(mobile): add push notification preferences</blockquote>",
            '<code>master</code> · <a href="https://github.com/example-org/personal-area/commit/12ab34c">12ab34c</a> · 👤 #developer',
            "#example_org · #personal_area\n#success · #android · #production",
            '<a href="https://github.com/example-org/personal-area/compare/1111111...12ab34c">Diff</a> · <a href="https://example.com">Open ↗</a>',
        ],
    },
];
exampleCases.push({
    name: "failed pipeline run",
    deployment: {
        status: "failed", organization: "example-org", project: "example-api", version: "2026.12.16", releaseType: "backend", environment: "test",
        run: { provider: "AWS", label: "CodePipeline", url: "https://console.aws.amazon.com/codesuite/x", durationMs: 302_000 },
        failedStep: "Build / Build",
    },
    expected: [
        "🛑🧪 <b>example-api</b> <code>2026.12.16</code>",
        "Failed at <b>Build / Build</b>",
        "#example_org · #example_api\n#failed · #backend · #test",
        'AWS <a href="https://console.aws.amazon.com/codesuite/x">CodePipeline</a> (5m 2s)',
    ],
});
for (const { name, deployment, expected } of exampleCases) {
    test(`sendDeployNotice renders the ${name} example`, async () => {
        const { requests, caught } = await send({ status: "success", ...deployment }, { telegram: TELEGRAM });
        assert.equal(caught, undefined);
        assert.equal(requests[0].body.text, expected.join("\n\n"));
    });
}

const routingCases = [
    { name: "a non-production success is silent", deployment: { environment: "test" }, telegram: {}, expected: { disable_notification: true } },
    { name: "a failure stays loud", deployment: { environment: "test", status: "failed" }, telegram: {}, expected: { disable_notification: undefined } },
    { name: "silent=always silences a failure", deployment: { status: "failed" }, telegram: { silent: "always" }, expected: { disable_notification: true } },
    { name: "silent=never keeps a test deploy loud", deployment: { environment: "test" }, telegram: { silent: "never" }, expected: { disable_notification: undefined } },
    { name: "a thread ID wins over the map", deployment: {}, telegram: { threadId: 5, threadMap: { default: 3 } }, expected: { message_thread_id: 5 } },
    { name: "the release type picks the topic", deployment: {}, telegram: { threadMap: { "type.backend": 12, production: 7, default: 3 } }, expected: { message_thread_id: 12 } },
    { name: "the environment picks the topic", deployment: { releaseType: "web" }, telegram: { threadMap: { "type.backend": 12, production: 7, default: 3 } }, expected: { message_thread_id: 7 } },
    { name: "the default topic is the fallback", deployment: { releaseType: "web", environment: "dev" }, telegram: { threadMap: { production: 7, default: 3 } }, expected: { message_thread_id: 3 } },
    { name: "a button release URL becomes reply_markup", deployment: { releaseUrl: { url: "https://example.com", style: "button" } }, telegram: {}, expected: { reply_markup: { inline_keyboard: [[{ text: "Open ↗", url: "https://example.com" }]] } } },
];
for (const { name, deployment, telegram, expected } of routingCases) {
    test(`sendDeployNotice: ${name}`, async () => {
        const { requests, caught } = await send({ ...DEPLOYMENT, ...deployment }, { telegram: { ...TELEGRAM, ...telegram } });
        assert.equal(caught, undefined);
        for (const [key, value] of Object.entries(expected)) {
            assert.deepEqual(requests[0].body[key], value, key);
        }
    });
}

const validationCases = [
    { name: "a missing status", deployment: { status: undefined }, message: /Invalid release status "undefined"/ },
    { name: "an unknown status", deployment: { status: "skipped" }, message: /Invalid release status "skipped"/ },
    { name: "an unknown release type", deployment: { releaseType: "mobile" }, message: /Invalid release type "mobile"/ },
    { name: "an unknown environment", deployment: { environment: "qa" }, message: /Invalid environment "qa"/ },
    { name: "a release URL that is not http(s)", deployment: { releaseUrl: { url: "ftp://example.com" } }, message: /Invalid release URL/ },
    { name: "an unknown release URL style", deployment: { releaseUrl: { url: "https://example.com", style: "popup" } }, message: /Invalid release URL style "popup"/ },
    { name: "tags that are not an array", deployment: { tags: "hotfix" }, message: /Invalid tags/ },
    { name: "a missing bot key", telegram: { botApiKey: " " }, message: /Missing required option telegram\.botApiKey/ },
    { name: "a missing chat ID", telegram: { chatId: undefined }, message: /Missing required option telegram\.chatId/ },
    { name: "an unknown silent mode", telegram: { silent: "sometimes" }, message: /Invalid silent mode "sometimes"/ },
    { name: "a thread ID of zero", telegram: { threadId: 0 }, message: /expected a positive integer thread ID/ },
    { name: "a malformed thread map entry", telegram: { threadMap: { "bad key": 1 } }, message: /expected key:id/ },
    { name: "a thread map ID that is not a number", telegram: { threadMap: { default: "x" } }, message: /expected a positive integer thread ID/ },
];
for (const { name, deployment, telegram, message } of validationCases) {
    test(`sendDeployNotice rejects ${name} before sending`, async () => {
        const { requests, caught } = await send({ ...DEPLOYMENT, ...deployment }, { telegram: { ...TELEGRAM, ...telegram } });
        assert.ok(caught instanceof Error);
        assert.match(caught.message, message);
        assert.notEqual(caught.transient, true);
        assert.equal(requests.length, 0);
    });
}

test("sendDeployNotice --dryRun returns the payload without a bot key and sends nothing", async () => {
    const { result, output } = await captureLog(() => sendDeployNotice(DEPLOYMENT, { telegram: {}, dryRun: true }));
    assert.equal(result.dryRun, true);
    assert.equal(result.payload.parse_mode, "HTML");
    assert.equal(result.payload.chat_id, undefined);
    assert.deepEqual(JSON.parse(output), JSON.parse(JSON.stringify(result.payload)));

    const sent = await send(DEPLOYMENT, { telegram: TELEGRAM, dryRun: true });
    assert.equal(sent.requests.length, 0);
    assertNoSecrets(JSON.stringify(sent.result));
});

const failureCases = [
    {
        name: "a dropped connection", transient: true, requests: 3, sleeps: [1000, 3000],
        reply: () => ({ drop: true }), message: /^Telegram sendMessage failed \((?:ECONNRESET|UND_ERR_SOCKET)\):/,
    },
    {
        name: "HTTP 400", transient: false, requests: 1, sleeps: [],
        reply: () => ({ status: 400, body: { ok: false, error_code: 400, description: "Bad Request: chat not found" } }),
        message: /^Telegram sendMessage failed \(HTTP 400.*Bad Request: chat not found/,
    },
    {
        name: "ok=false that echoes the key", transient: false, requests: 1, sleeps: [],
        reply: () => ({ body: { ok: false, description: `Echoed url https://api.telegram.org/bot${FAKE_BOT_TOKEN}/sendMessage ${Buffer.from(FAKE_BOT_TOKEN).toString("base64")}` } }),
        message: /^Telegram sendMessage failed: Echoed url/,
    },
];
for (const { name, transient, requests, sleeps, reply, message } of failureCases) {
    test(`sendDeployNotice on ${name} rejects without the bot key`, async () => {
        const result = await send(DEPLOYMENT, { telegram: TELEGRAM }, reply);
        assert.ok(result.caught instanceof Error);
        assert.equal(result.caught.transient === true, transient);
        assert.equal(result.requests.length, requests);
        assert.deepEqual(result.sleeps, sleeps);
        assert.match(result.caught.message, message);
        assertNoSecrets(util.inspect(result.caught, { depth: null }));
        assertNoSecrets(result.warnings.join("\n"));
    });
}

test("sendDeployNotice reads neither process.env nor a file", async () => {
    const cwd = process.cwd();
    const env = { ...process.env };
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "notify-api-"));
    for (const key of Object.keys(process.env)) {
        delete process.env[key];
    }
    process.chdir(temp);
    try {
        const { result } = await captureLog(() => sendDeployNotice(DEPLOYMENT, { telegram: {}, dryRun: true }));
        assert.equal(result.dryRun, true);
        assert.match(result.payload.text, /^✅ <b>example-api<\/b>/);
        const sent = await send(DEPLOYMENT, { telegram: TELEGRAM });
        assert.equal(sent.caught, undefined);
        assert.equal(sent.requests.length, 1);
    } finally {
        process.chdir(cwd);
        Object.assign(process.env, env);
        fs.rmSync(temp, { recursive: true, force: true });
    }
});
