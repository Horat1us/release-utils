import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { sendNotification } from "../../notify/index.mjs";
import { captureWarnings } from "./helpers.mjs";

const ENV = {
    GITHUB_REPOSITORY: "org/repo",
    GIT_COMMIT_MESSAGE: "feat: x",
    GIT_COMMIT_AUTHOR: "Jane",
    GIT_COMMIT_URL: "https://github.com/org/repo/commit/abcdef0",
};

// Runs a dry run; returns what it printed (parsed when it printed a payload) and the warnings.
const dryRun = async (env, ...args) => {
    const lines = [];
    const log = console.log;
    const { warnings, restore } = captureWarnings();
    console.log = (...parts) => lines.push(parts.join(" "));
    try {
        const result = await sendNotification({ env, argv: ["node", "telegram-notify-deploy", "--dry-run", "--release-type=web", ...args] });
        const output = lines.join("\n");
        return { result, output, payload: result.dryRun ? JSON.parse(output) : undefined, warnings };
    } finally {
        console.log = log;
        restore();
    }
};

// What each status prints in GitHub mode: the header start, the classification line and whether it is silent.
const statusCases = [
    { value: "success", header: "✅🧪", tags: "#success · #web · #test", silent: true },
    { value: "Succeeded", header: "✅🧪", tags: "#success · #web · #test", silent: true },
    { value: "failed", header: "🛑🧪", tags: "#failed · #web · #test", silent: undefined },
    { value: "FAILURE", header: "🛑🧪", tags: "#failed · #web · #test", silent: undefined },
    { value: "cancelled", header: "⏹️🧪", tags: "#cancelled · #web · #test", silent: true },
    { value: "canceled", header: "⏹️🧪", tags: "#cancelled · #web · #test", silent: true },
    { value: "superseded", header: "⏭️🧪", tags: "#superseded · #web · #test", silent: true },
];
for (const { value, header, tags, silent } of statusCases) {
    test(`RELEASE_STATUS=${value} sends the ${header} header, "${tags}" and disable_notification ${silent}`, async () => {
        const { payload, warnings } = await dryRun({ ...ENV, RELEASE_STATUS: value }, "--environment=test");
        assert.ok(payload.text.startsWith(header), payload.text);
        assert.ok(payload.text.includes(`\n${tags}`), payload.text);
        assert.equal(payload.disable_notification, silent);
        assert.deepEqual(warnings, []);
    });
}

test("--status takes the place of RELEASE_STATUS from the environment", async () => {
    const { payload } = await dryRun({ ...ENV, RELEASE_STATUS: "failed" }, "--environment=test", "--status=superseded");
    assert.ok(payload.text.startsWith("⏭️🧪"), payload.text);
});

const skippedCases = [
    { name: "with credentials", env: { TELEGRAM_BOT_API_KEY: "1:secret", TELEGRAM_CHAT_ID: "-1" }, args: [] },
    { name: "without credentials", env: {}, args: [] },
    { name: "under --dry-run", env: {}, args: ["--dry-run"] },
];
for (const { name, env, args } of skippedCases) {
    test(`a skipped status logs one line and sends nothing ${name}`, async () => {
        const lines = [];
        const log = console.log;
        console.log = (...parts) => lines.push(parts.join(" "));
        try {
            const result = await sendNotification({
                env: { ...ENV, ...env, RELEASE_STATUS: "skipped" },
                argv: ["node", "telegram-notify-deploy", "--release-type=web", ...args],
                telegramApiBaseUrl: "http://127.0.0.1:1",
            });
            assert.deepEqual(result, { skipped: true });
        } finally {
            console.log = log;
        }
        assert.equal(lines.length, 1, lines.join("\n"));
        assert.ok(!lines[0].includes("sendMessage") && !lines[0].includes("chat_id"));
    });
}

test("an invalid status is a configuration error before anything is sent", async () => {
    await assert.rejects(dryRun({ ...ENV, RELEASE_STATUS: "done" }), /Invalid release status "done"/);
    await assert.rejects(
        sendNotification({ env: { ...ENV, RELEASE_STATUS: "done" }, argv: ["node", "telegram-notify-deploy"], telegramApiBaseUrl: "http://127.0.0.1:1" }),
        /Invalid release status "done"/,
    );
});

const fallbackCases = [
    { name: "FAILURE=1", env: { FAILURE: "1" }, header: "🛑", warns: true },
    { name: "FAILURE=0", env: { FAILURE: "0" }, header: "✅", warns: true },
    { name: "no FAILURE", env: {}, header: "✅", warns: false },
    { name: "FAILURE=1 and RELEASE_STATUS=cancelled", env: { FAILURE: "1", RELEASE_STATUS: "cancelled" }, header: "⏹️", warns: true },
];
for (const { name, env, header, warns } of fallbackCases) {
    test(`without a status, ${name} gives ${header}${warns ? " and a deprecation warning" : ""}`, async () => {
        const { payload, warnings } = await dryRun({ ...ENV, ...env });
        assert.ok(payload.text.startsWith(header), payload.text);
        assert.equal(warnings.length, warns ? 1 : 0, warnings.join("\n"));
    });
}

test("in CodeBuild mode the env.json status wins over CODEBUILD_BUILD_SUCCEEDING", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-status-"));
    const log = console.log;
    const lines = [];
    console.log = (...parts) => lines.push(parts.join(" "));
    try {
        fs.writeFileSync(path.join(dir, "env.json"), JSON.stringify({
            CODEBUILD_BUILD_SUCCEEDING: "1", CODEBUILD_PROJECT: "site:1", CODEBUILD_GIT_MESSAGE: "feat: x", CODEBUILD_GIT_AUTHOR: "Jane",
            RELEASE_TYPE: "web", RELEASE_ENVIRONMENT: "test", RELEASE_STATUS: "superseded",
        }));
        await sendNotification({ env: {}, cwd: dir, argv: ["node", "telegram-notify-deploy", "--dry-run"] });
    } finally {
        console.log = log;
        fs.rmSync(dir, { recursive: true, force: true });
    }
    const { text } = JSON.parse(lines.join("\n"));
    assert.ok(text.startsWith("⏭️🧪"), text);
    assert.ok(text.includes("#superseded · #web · #test"), text);
});
