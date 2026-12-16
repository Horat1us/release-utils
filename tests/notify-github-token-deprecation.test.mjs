import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { sendNotification } from "../notify/index.mjs";
import { FAKE_BOT_TOKEN, FAKE_GH_TOKEN, assertNoSecrets, captureWarnings, withMockServer } from "./notify/helpers.mjs";

const DEPRECATION = /GITHUB_AUTH_TOKEN is deprecated/;

const BASE_ENV = { TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN, TELEGRAM_CHAT_ID: "-100123456" };
const AWS_ENV = { ...BASE_ENV, REPO_OWNER: "example-org", REPO_NAME: "example-api" };
const GITHUB_ENV = {
    ...BASE_ENV, GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "example-org/example-api",
    GIT_COMMIT_MESSAGE: "fix: guard callback", GIT_COMMIT_AUTHOR: "Jane Doe",
    GIT_COMMIT_URL: "https://github.com/example-org/example-api/commit/f00dbabe12345678",
    RELEASE_TYPE: "backend",
};

const cases = [
    { name: "token set in CodeBuild mode warns and still runs the lookup", env: { ...AWS_ENV, GITHUB_AUTH_TOKEN: FAKE_GH_TOKEN }, warns: true, lookups: 1 },
    { name: "token unset in CodeBuild mode does not warn", env: AWS_ENV, warns: false, lookups: 0 },
    { name: "empty token in CodeBuild mode does not warn", env: { ...AWS_ENV, GITHUB_AUTH_TOKEN: "" }, warns: false, lookups: 0 },
    // A whitespace-only token is still truthy for the lookup, as before; only the warning needs a real value.
    { name: "whitespace-only token does not warn", env: { ...AWS_ENV, GITHUB_AUTH_TOKEN: "  " }, warns: false, lookups: 1 },
    { name: "token set in GitHub Actions mode does not warn", env: { ...GITHUB_ENV, GITHUB_AUTH_TOKEN: FAKE_GH_TOKEN }, github: true, warns: false, lookups: 0 },
];

for (const { name, env, github, warns, lookups } of cases) {
    test(`GITHUB_AUTH_TOKEN deprecation: ${name}`, async () => {
        const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-test-"));
        const requests = [];
        const capture = captureWarnings();
        try {
            if (!github) {
                fs.writeFileSync(path.join(cwd, "env.json"), JSON.stringify({
                    CODEBUILD_BUILD_SUCCEEDING: "1",
                    CODEBUILD_PROJECT: "example-api:1234",
                    CODEBUILD_RESOLVED_SOURCE_VERSION: "f00dbabe12345678",
                    RELEASE_TYPE: "backend",
                }));
            }
            await withMockServer((req, res) => {
                requests.push(`${req.method} ${req.url}`);
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify(req.url.startsWith("/bot")
                    ? { ok: true, result: { message_id: 1 } }
                    : { html_url: "https://github.com/example-org/example-api/commit/f00dbabe12345678", author: { name: "Jane Doe" }, message: "fix: guard callback" }));
            }, (baseUrl) => sendNotification({
                env, cwd, argv: ["node", "telegram-notify-deploy"], telegramApiBaseUrl: baseUrl, githubApiBaseUrl: baseUrl,
            }));
        } finally {
            capture.restore();
            fs.rmSync(cwd, { recursive: true, force: true });
        }

        const deprecations = capture.warnings.filter((line) => DEPRECATION.test(line));
        assert.equal(deprecations.length, warns ? 1 : 0, capture.warnings.join("\n"));
        assert.equal(requests.filter((line) => line.startsWith("GET /repos/")).length, lookups);
        assertNoSecrets(capture.warnings.join("\n"));
        if (warns) {
            assert.match(deprecations[0], /commit lookup will be removed/);
            assert.match(deprecations[0], /CODEBUILD_GIT_MESSAGE and CODEBUILD_GIT_AUTHOR/);
            assert.match(deprecations[0], /CodePipeline handler/);
        }
    });
}
