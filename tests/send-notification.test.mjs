import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import * as util from "node:util";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
    collectSecrets,
    redactSecrets,
    createSafeHttpError,
    formatErrorForLog,
    sendNotification,
    toHashtag,
} from "../utils/send-notification.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.resolve(__dirname, "../utils/send-notification.mjs");

const FAKE_BOT_TOKEN = "123456789:AAFake_Secret+Token.With$RegexChars-999";
const FAKE_GH_TOKEN = "example-bot:ghp_FakeSecretGitHubToken1234567890";
const FAKE_GH_TOKEN_B64 = Buffer.from(FAKE_GH_TOKEN, "utf-8").toString("base64");
// A dropped socket surfaces as ECONNRESET or as undici's UND_ERR_SOCKET, depending on timing and platform.
const SOCKET_DROP = "(?:ECONNRESET|UND_ERR_SOCKET)";

async function withMockServer(handler, fn) {
    const server = http.createServer(handler);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
        return await fn(baseUrl, server);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
}

async function getUnusedLocalPort() {
    const server = http.createServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    await new Promise((resolve) => server.close(resolve));
    return port;
}

const GITHUB_ENV = {
    TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN,
    TELEGRAM_CHAT_ID: "-100123456",
    GIT_COMMIT_MESSAGE: "test commit",
    GIT_COMMIT_AUTHOR: "Author",
    GIT_COMMIT_URL: "https://github.com/org/repo/commit/123",
    GITHUB_REPOSITORY: "org/repo",
    FAILURE: "0",
    RELEASE_TYPE: "backend",
};

// Sends one notification to a mock Telegram/GitHub server and returns the message text.
async function sendAndCapture(options) {
    return (await sendAndCapturePayload(options)).text;
}

// Same, returning the whole sendMessage payload.
async function sendAndCapturePayload({ env, args = [], files = {}, githubCommit, now }) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-test-"));
    let payload;
    try {
        for (const [name, content] of Object.entries(files)) {
            fs.writeFileSync(path.join(cwd, name), JSON.stringify(content));
        }
        await withMockServer(
            (req, res) => {
                let body = "";
                req.on("data", (chunk) => { body += chunk; });
                req.on("end", () => {
                    const isTelegram = req.url.startsWith("/bot");
                    payload = isTelegram ? JSON.parse(body) : payload;
                    res.writeHead(200, { "Content-Type": "application/json" });
                    res.end(JSON.stringify(isTelegram ? { ok: true, result: {} } : githubCommit));
                });
            },
            (baseUrl) => sendNotification({
                env: { TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN, TELEGRAM_CHAT_ID: "-100123456", ...env },
                argv: ["node", "telegram-notify-deploy", ...args],
                cwd,
                telegramApiBaseUrl: baseUrl,
                githubApiBaseUrl: baseUrl,
                now,
            })
        );
    } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
    }
    return payload;
}

function captureWarnings() {
    const warnings = [];
    const original = console.warn;
    console.warn = (...args) => warnings.push(args.join(" "));
    return { warnings, restore: () => { console.warn = original; } };
}

function assertNoSecrets(output) {
    assert.ok(!output.includes(FAKE_BOT_TOKEN), `Output leaked TELEGRAM_BOT_API_KEY: ${output}`);
    assert.ok(!output.includes(encodeURIComponent(FAKE_BOT_TOKEN)), `Output leaked encoded TELEGRAM_BOT_API_KEY: ${output}`);
    assert.ok(!output.includes(FAKE_GH_TOKEN), `Output leaked GITHUB_AUTH_TOKEN: ${output}`);
    assert.ok(!output.includes(FAKE_GH_TOKEN_B64), `Output leaked base64 GITHUB_AUTH_TOKEN: ${output}`);
}

test("redactSecrets masks exact bot token, GitHub token (raw + base64), and structural patterns without mangling unrelated paths", () => {
    const secrets = collectSecrets({
        TELEGRAM_BOT_API_KEY: `  ${FAKE_BOT_TOKEN}  `,
        GITHUB_AUTH_TOKEN: FAKE_GH_TOKEN,
    });

    const sample = [
        `url: https://api.telegram.org/bot${FAKE_BOT_TOKEN}/sendMessage`,
        `raw: ${FAKE_BOT_TOKEN}`,
        `header: Authorization: Basic ${FAKE_GH_TOKEN_B64}`,
        `gh: ${FAKE_GH_TOKEN}`,
        `unknownBot: https://api.telegram.org/bot999888:OtherToken_123/sendMessage`,
        `unknownAuth: Authorization: Bearer secret-bearer-123`,
        `stackPath1: /opt/bottles/app/index.mjs:10:5`,
        `stackPath2: /home/bot-runner/work/index.mjs:20:3`,
    ].join("\n");

    const redacted = redactSecrets(sample, secrets);
    assertNoSecrets(redacted);
    assert.ok(!redacted.includes("999888:OtherToken_123"));
    assert.ok(!redacted.includes("secret-bearer-123"));
    assert.match(redacted, /\/bot\[REDACTED\]\/sendMessage/);
    assert.match(redacted, /Authorization: Basic \[REDACTED\]/);
    assert.match(redacted, /Authorization: Bearer \[REDACTED\]/);
    assert.ok(redacted.includes("/opt/bottles/app/index.mjs:10:5"), `Unrelated path was mangled: ${redacted}`);
    assert.ok(redacted.includes("/home/bot-runner/work/index.mjs:20:3"), `Unrelated path was mangled: ${redacted}`);
});

test("formatErrorForLog does not dump fetch error internals even if an un-wrapped fetch error is passed", async (t) => {
    await withMockServer(
        (req, res) => {
            res.socket.destroy();
        },
        async (baseUrl) => {
            let rawFetchError;
            try {
                await fetch(`${baseUrl}/bot${FAKE_BOT_TOKEN}/sendMessage`, { method: "POST", body: "{}" });
            } catch (err) {
                rawFetchError = err;
            }

            assert.ok(rawFetchError instanceof TypeError && rawFetchError.cause, "Expected real fetch error with a cause");
            t.diagnostic(`raw fetch error inspect includes token: ${util.inspect(rawFetchError).includes(FAKE_BOT_TOKEN)}`);

            const secrets = collectSecrets({ TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN });
            const logged = formatErrorForLog(rawFetchError, secrets);
            assertNoSecrets(logged);
            assert.ok(!logged.includes(baseUrl));
        }
    );
});

test("sendNotification succeeds in GitHub mode and posts expected Telegram payload", async () => {
    let receivedRequest;
    await withMockServer(
        (req, res) => {
            let body = "";
            req.on("data", (chunk) => { body += chunk; });
            req.on("end", () => {
                receivedRequest = {
                    method: req.method,
                    url: req.url,
                    body: JSON.parse(body),
                };
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ ok: true, result: { message_id: 42 } }));
            });
        },
        async (baseUrl) => {
            const result = await sendNotification({
                env: {
                    TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN,
                    TELEGRAM_CHAT_ID: "-100123456",
                    GIT_COMMIT_MESSAGE: "fix: mask telegram token",
                    GIT_COMMIT_AUTHOR: "Test Author",
                    GIT_COMMIT_URL: "https://github.com/Horat1us/release-utils/commit/abc123",
                    GITHUB_REPOSITORY: "Horat1us/release-utils",
                    FAILURE: "0",
                    RELEASE_TYPE: "backend",
                    RELEASE_ENVIRONMENT: "production",
                },
                argv: ["node", "telegram-notify-deploy"],
                telegramApiBaseUrl: baseUrl,
            });

            assert.deepEqual(result, { message_id: 42 });
            assert.equal(receivedRequest.method, "POST");
            assert.equal(receivedRequest.url, `/bot${FAKE_BOT_TOKEN}/sendMessage`);
            assert.equal(receivedRequest.body.chat_id, "-100123456");
            assert.equal(receivedRequest.body.parse_mode, "HTML");
            assert.deepEqual(receivedRequest.body.link_preview_options, { is_disabled: true });
            assert.match(receivedRequest.body.text, /<b>#horat1us_release_utils<\/b>/);
        }
    );
});

test("sendNotification accepts --release-type=package", async () => {
    let receivedText;
    await withMockServer(
        (req, res) => {
            let body = "";
            req.on("data", (chunk) => { body += chunk; });
            req.on("end", () => {
                receivedText = JSON.parse(body).text;
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ ok: true, result: {} }));
            });
        },
        async (baseUrl) => {
            await sendNotification({
                env: { ...GITHUB_ENV },
                argv: ["node", "telegram-notify-deploy", "--release-type=package"],
                telegramApiBaseUrl: baseUrl,
            });

            assert.match(receivedText, /📦 #package/);
        }
    );
});

test("sendNotification prefers TELEGRAM_* variables and falls back to the deprecated names with a warning", async () => {
    const LEGACY_BOT_TOKEN = "987654321:Legacy+Secret_Token";
    const { TELEGRAM_BOT_API_KEY, TELEGRAM_CHAT_ID, ...commitEnv } = GITHUB_ENV;
    const deprecated = [/^Warning: BOT_API_KEY is deprecated .* use TELEGRAM_BOT_API_KEY/, /^Warning: CHAT_ID is deprecated .* use TELEGRAM_CHAT_ID/];
    const cases = [
        { env: { TELEGRAM_BOT_API_KEY, TELEGRAM_CHAT_ID }, warnings: [] },
        { env: { BOT_API_KEY: TELEGRAM_BOT_API_KEY, CHAT_ID: TELEGRAM_CHAT_ID }, warnings: deprecated },
        {
            env: { TELEGRAM_BOT_API_KEY: ` ${TELEGRAM_BOT_API_KEY} `, BOT_API_KEY: ` ${LEGACY_BOT_TOKEN} `, TELEGRAM_CHAT_ID, CHAT_ID: "-100999" },
            warnings: [/^Warning: both TELEGRAM_BOT_API_KEY and deprecated BOT_API_KEY are set; using TELEGRAM_BOT_API_KEY\./, /^Warning: both TELEGRAM_CHAT_ID and deprecated CHAT_ID are set/],
        },
        { env: { TELEGRAM_BOT_API_KEY: "  ", BOT_API_KEY: TELEGRAM_BOT_API_KEY, TELEGRAM_CHAT_ID: "", CHAT_ID: TELEGRAM_CHAT_ID }, warnings: deprecated },
        { env: { TELEGRAM_CHAT_ID }, warnings: [], error: /^Missing required environment variable TELEGRAM_BOT_API_KEY$/ },
        { env: { TELEGRAM_BOT_API_KEY }, warnings: [], error: /^Missing required environment variable TELEGRAM_CHAT_ID$/ },
    ];
    let received;
    await withMockServer(
        (req, res) => {
            let body = "";
            req.on("data", (chunk) => { body += chunk; });
            req.on("end", () => {
                received = { url: req.url, chatId: JSON.parse(body).chat_id };
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ ok: true, result: {} }));
            });
        },
        async (baseUrl) => {
            for (const { env, warnings: expected, error } of cases) {
                received = undefined;
                const { warnings, restore } = captureWarnings();
                const run = sendNotification({ env: { ...commitEnv, ...env }, argv: ["node", "telegram-notify-deploy"], telegramApiBaseUrl: baseUrl }).finally(restore);
                if (error) {
                    await assert.rejects(run, (err) => error.test(err.message) && err.transient !== true);
                } else {
                    await run;
                }
                assert.deepEqual(received, error ? undefined : { url: `/bot${TELEGRAM_BOT_API_KEY}/sendMessage`, chatId: TELEGRAM_CHAT_ID });
                assert.equal(warnings.length, expected.length, warnings.join("\n"));
                expected.forEach((pattern, i) => assert.match(warnings[i], pattern));
                for (const value of Object.values(env).map((v) => v.trim()).filter(Boolean)) {
                    assert.ok(!warnings.join("\n").includes(value), "A warning printed a value");
                }
                const secrets = collectSecrets(env);
                for (const key of [env.TELEGRAM_BOT_API_KEY, env.BOT_API_KEY].filter((v) => v && v.trim())) {
                    for (const form of [key, key.trim(), encodeURIComponent(key.trim())]) {
                        assert.ok(secrets.includes(form), "A bot key is not redacted");
                    }
                }
            }
        }
    );
});

test("sendNotification does not leak TELEGRAM_BOT_API_KEY when Telegram drops connection", async () => {
    let requests = 0;
    const { warnings, restore } = captureWarnings();
    await withMockServer(
        (req) => {
            requests++;
            req.socket.destroy();
        },
        async (baseUrl) => {
            let caught;
            try {
                await sendNotification({
                    env: { ...GITHUB_ENV },
                    argv: ["node", "telegram-notify-deploy"],
                    telegramApiBaseUrl: baseUrl,
                    sleep: async () => {},
                });
            } catch (err) {
                caught = err;
            } finally {
                restore();
            }

            assert.equal(requests, 3, "Expected all 3 attempts");
            assert.equal(caught.transient, true);
            assertNoSecrets(warnings.join("\n"));
            assert.ok(caught instanceof Error, "Expected rejection");
            assert.equal(caught.cause, undefined);
            assert.equal(caught.response, undefined);
            assert.match(caught.message, new RegExp(`^Telegram sendMessage failed \\(${SOCKET_DROP}\\):`));
            assertNoSecrets(util.inspect(caught, { depth: null }));
            assertNoSecrets(formatErrorForLog(caught, collectSecrets({ TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN })));
        }
    );
});

test("sendNotification preserves Telegram HTTP 400 description without leaking TELEGRAM_BOT_API_KEY or retrying", async () => {
    let requests = 0;
    const delays = [];
    await withMockServer(
        (req, res) => {
            requests++;
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
                ok: false,
                error_code: 400,
                description: "Bad Request: chat not found",
            }));
        },
        async (baseUrl) => {
            let caught;
            try {
                await sendNotification({
                    env: {
                        TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN,
                        TELEGRAM_CHAT_ID: "-100123456",
                        GIT_COMMIT_MESSAGE: "test commit",
                        GIT_COMMIT_AUTHOR: "Author",
                        GIT_COMMIT_URL: "https://github.com/org/repo/commit/123",
                        GITHUB_REPOSITORY: "org/repo",
                        FAILURE: "0",
                        RELEASE_TYPE: "web",
                    },
                    argv: ["node", "telegram-notify-deploy"],
                    telegramApiBaseUrl: baseUrl,
                    sleep: async (ms) => { delays.push(ms); },
                });
            } catch (err) {
                caught = err;
            }

            assert.ok(caught instanceof Error);
            assert.equal(requests, 1);
            assert.notEqual(caught.transient, true);
            assert.deepEqual(delays, []);
            assert.match(caught.message, /Telegram sendMessage failed \(HTTP 400/);
            assert.match(caught.message, /Bad Request: chat not found/);
            assertNoSecrets(util.inspect(caught, { depth: null }));
        }
    );
});

test("sendNotification does not leak TELEGRAM_BOT_API_KEY when Telegram returns HTTP 200 with ok=false", async () => {
    const loggedErrors = [];
    const originalConsoleError = console.error;
    console.error = (...args) => loggedErrors.push(args.join(" "));

    try {
        await withMockServer(
            (req, res) => {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({
                    ok: false,
                    description: `Echoed url https://api.telegram.org/bot${FAKE_BOT_TOKEN}/sendMessage`,
                }));
            },
            async (baseUrl) => {
                let caught;
                try {
                    await sendNotification({
                        env: {
                            TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN,
                            TELEGRAM_CHAT_ID: "-100123456",
                            GIT_COMMIT_MESSAGE: "test commit",
                            GIT_COMMIT_AUTHOR: "Author",
                            GIT_COMMIT_URL: "https://github.com/org/repo/commit/123",
                            GITHUB_REPOSITORY: "org/repo",
                            FAILURE: "0",
                            RELEASE_TYPE: "web",
                        },
                        argv: ["node", "telegram-notify-deploy"],
                        telegramApiBaseUrl: baseUrl,
                    });
                } catch (err) {
                    caught = err;
                }

                assert.ok(caught instanceof Error);
                assert.match(caught.message, /^Telegram sendMessage failed:/);
                assertNoSecrets(caught.message);
                assertNoSecrets(util.inspect(caught, { depth: null }));
                assertNoSecrets(loggedErrors.join("\n"));
            }
        );
    } finally {
        console.error = originalConsoleError;
    }
});

test("sendNotification does not leak GITHUB_AUTH_TOKEN when GitHub getCommitInfo fails with HTTP 401", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-test-"));
    try {
        fs.writeFileSync(
            path.join(tmpDir, "env.json"),
            JSON.stringify({
                CODEBUILD_BUILD_SUCCEEDING: "1",
                CODEBUILD_PROJECT: "example-prod-service:1234",
                CODEBUILD_RESOLVED_SOURCE_VERSION: "deadbeef1234",
                CODEBUILD_BUILD_NUMBER: "42",
                CODEBUILD_BUILD_URL: "https://console.aws.amazon.com/codebuild/42",
                RELEASE_TYPE: "backend",
            })
        );

        await withMockServer(
            (req, res) => {
                res.writeHead(401, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ message: "Bad credentials" }));
            },
            async (baseUrl) => {
                let caught;
                const { warnings, restore } = captureWarnings();
                try {
                    await sendNotification({
                        env: {
                            TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN,
                            TELEGRAM_CHAT_ID: "-100123456",
                            GITHUB_AUTH_TOKEN: FAKE_GH_TOKEN,
                            REPO_OWNER: "example-org",
                            REPO_NAME: "example-repo",
                        },
                        argv: ["node", "telegram-notify-deploy"],
                        cwd: tmpDir,
                        telegramApiBaseUrl: baseUrl,
                        githubApiBaseUrl: baseUrl,
                    });
                } catch (err) {
                    caught = err;
                } finally {
                    restore();
                }

                // The GitHub lookup is optional: its failure is only a warning, the mock then rejects Telegram too.
                assert.match(warnings.join("\n"), /GitHub getCommitInfo failed \(HTTP 401.*Bad credentials/);
                assertNoSecrets(warnings.join("\n"));
                assert.ok(caught instanceof Error);
                assert.equal(caught.cause, undefined);
                assert.match(caught.message, /Telegram sendMessage failed \(HTTP 401/);
                assertNoSecrets(util.inspect(caught, { depth: null }));
                assertNoSecrets(
                    formatErrorForLog(
                        caught,
                        collectSecrets({ TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN, GITHUB_AUTH_TOKEN: FAKE_GH_TOKEN })
                    )
                );
            }
        );
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("sendNotification does not leak GITHUB_AUTH_TOKEN when GitHub getCommitInfo drops connection", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-test-"));
    let requestSeen = false;
    try {
        fs.writeFileSync(
            path.join(tmpDir, "env.json"),
            JSON.stringify({
                CODEBUILD_BUILD_SUCCEEDING: "1",
                CODEBUILD_PROJECT: "example-prod-service:1234",
                CODEBUILD_RESOLVED_SOURCE_VERSION: "deadbeef1234",
                RELEASE_TYPE: "backend",
            })
        );

        await withMockServer(
            (req) => {
                requestSeen = true;
                req.socket.destroy();
            },
            async (baseUrl) => {
                let caught;
                const { warnings, restore } = captureWarnings();
                try {
                    await sendNotification({
                        env: {
                            TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN,
                            TELEGRAM_CHAT_ID: "-100123456",
                            GITHUB_AUTH_TOKEN: FAKE_GH_TOKEN,
                            REPO_OWNER: "example-org",
                            REPO_NAME: "example-repo",
                        },
                        argv: ["node", "telegram-notify-deploy"],
                        cwd: tmpDir,
                        telegramApiBaseUrl: baseUrl,
                        githubApiBaseUrl: baseUrl,
                        sleep: async () => {},
                    });
                } catch (err) {
                    caught = err;
                } finally {
                    restore();
                }

                // The GitHub lookup is optional: its failure is a warning, then the mock drops the Telegram request too.
                assert.equal(requestSeen, true, "Expected mock server to receive the request");
                assert.match(warnings.join("\n"), new RegExp(`GitHub getCommitInfo failed \\(${SOCKET_DROP}\\):`));
                assertNoSecrets(warnings.join("\n"));
                assert.ok(caught instanceof Error);
                assert.match(caught.message, new RegExp(`^Telegram sendMessage failed \\(${SOCKET_DROP}\\):`));
                assertNoSecrets(util.inspect(caught, { depth: null }));
            }
        );
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("CLI entrypoint (including via symlink) exits 0 with a warning and zero token leakage on transient network failure", async () => {
    const deadPort = await getUnusedLocalPort();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-bin-"));
    const symlinkPath = path.join(tmpDir, "telegram-notify-deploy");
    // fetch ignores HTTP(S)_PROXY, so the child process sends Telegram requests to a closed local port instead.
    const preloadPath = path.join(tmpDir, "dead-telegram.mjs");

    try {
        fs.symlinkSync(SCRIPT_PATH, symlinkPath);
        fs.writeFileSync(preloadPath, `const realFetch = globalThis.fetch;
globalThis.fetch = (url, init) => realFetch(String(url).replace("https://api.telegram.org", "http://127.0.0.1:${deadPort}"), init);
`);

        const result = spawnSync(
            process.execPath,
            ["--import", pathToFileURL(preloadPath).href, symlinkPath, "--release-type=backend"],
            {
                encoding: "utf8",
                env: {
                    PATH: process.env.PATH,
                    TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN,
                    TELEGRAM_CHAT_ID: "-100123456",
                    GIT_COMMIT_MESSAGE: "test commit",
                    GIT_COMMIT_AUTHOR: "Author",
                    GIT_COMMIT_URL: "https://github.com/org/repo/commit/123",
                    GITHUB_REPOSITORY: "org/repo",
                    FAILURE: "0",
                },
            }
        );

        assert.equal(result.status, 0);
        assert.match(result.stderr, /Warning: notification not sent after retries: Telegram sendMessage failed/);
        assertNoSecrets(result.stdout);
        assertNoSecrets(result.stderr);

        // A configuration error is not transient and still fails the build.
        const invalid = spawnSync(
            process.execPath,
            [symlinkPath, "--release-type=bogus"],
            { encoding: "utf8", env: { PATH: process.env.PATH, ...GITHUB_ENV } }
        );
        assert.equal(invalid.status, 255);
        assert.match(invalid.stderr, /Invalid release type "bogus"/);
        assertNoSecrets(invalid.stderr);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("sendNotification retries once after Telegram resets the connection", async () => {
    let requests = 0;
    const delays = [];
    await withMockServer(
        (req, res) => {
            requests++;
            if (requests === 1) {
                req.socket.destroy();
                return;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, result: {} }));
        },
        async (baseUrl) => {
            const { warnings, restore } = captureWarnings();
            try {
                await sendNotification({
                    env: { ...GITHUB_ENV },
                    argv: ["node", "telegram-notify-deploy"],
                    telegramApiBaseUrl: baseUrl,
                    sleep: async (ms) => { delays.push(ms); },
                });
            } finally {
                restore();
            }

            assert.equal(requests, 2);
            assert.deepEqual(delays, [1000]);
            assert.equal(warnings.length, 1);
            assert.match(warnings[0], new RegExp(`^Telegram sendMessage: attempt 1/3 failed \\(${SOCKET_DROP}\\), retrying in 1s$`));
        }
    );
});

test("sendNotification waits for Telegram retry_after on HTTP 429", async () => {
    let requests = 0;
    const delays = [];
    await withMockServer(
        (req, res) => {
            requests++;
            res.writeHead(requests === 1 ? 429 : 200, { "Content-Type": "application/json" });
            res.end(JSON.stringify(requests === 1
                ? { ok: false, error_code: 429, description: "Too Many Requests: retry after 2", parameters: { retry_after: 2 } }
                : { ok: true, result: {} }));
        },
        async (baseUrl) => {
            const { restore } = captureWarnings();
            try {
                await sendNotification({
                    env: { ...GITHUB_ENV },
                    argv: ["node", "telegram-notify-deploy"],
                    telegramApiBaseUrl: baseUrl,
                    sleep: async (ms) => { delays.push(ms); },
                });
            } finally {
                restore();
            }

            assert.equal(requests, 2);
            assert.deepEqual(delays, [2000]);
        }
    );
});

test("sendNotification stops retrying when Retry-After asks for more than 30 s", async () => {
    let requests = 0;
    const delays = [];
    await withMockServer(
        (req, res) => {
            requests++;
            res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "60" });
            res.end(JSON.stringify({ ok: false, error_code: 429, description: "Too Many Requests" }));
        },
        async (baseUrl) => {
            let caught;
            try {
                await sendNotification({
                    env: { ...GITHUB_ENV },
                    argv: ["node", "telegram-notify-deploy"],
                    telegramApiBaseUrl: baseUrl,
                    sleep: async (ms) => { delays.push(ms); },
                });
            } catch (err) {
                caught = err;
            }

            assert.equal(requests, 1);
            assert.deepEqual(delays, []);
            assert.equal(caught.transient, true);
        }
    );
});

test("sendNotification falls back to CodeBuild git variables when the GitHub lookup keeps failing", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-test-"));
    const hits = { github: 0, telegram: [] };
    try {
        fs.writeFileSync(
            path.join(tmpDir, "env.json"),
            JSON.stringify({
                CODEBUILD_BUILD_SUCCEEDING: "1",
                CODEBUILD_PROJECT: "example-prod-service:1234",
                CODEBUILD_RESOLVED_SOURCE_VERSION: "deadbeef1234",
                CODEBUILD_GIT_MESSAGE: "fallback commit message",
                CODEBUILD_GIT_AUTHOR: "Fallback Author",
                RELEASE_TYPE: "backend",
            })
        );

        await withMockServer(
            (req, res) => {
                let body = "";
                req.on("data", (chunk) => { body += chunk; });
                req.on("end", () => {
                    if (req.url.startsWith("/bot")) {
                        hits.telegram.push(JSON.parse(body).text);
                        res.writeHead(200, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ ok: true, result: {} }));
                    } else {
                        hits.github++;
                        res.writeHead(500, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ message: "Server Error" }));
                    }
                });
            },
            async (baseUrl) => {
                const { warnings, restore } = captureWarnings();
                try {
                    await sendNotification({
                        env: {
                            TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN,
                            TELEGRAM_CHAT_ID: "-100123456",
                            GITHUB_AUTH_TOKEN: FAKE_GH_TOKEN,
                            REPO_OWNER: "example-org",
                            REPO_NAME: "example-repo",
                        },
                        argv: ["node", "telegram-notify-deploy"],
                        cwd: tmpDir,
                        telegramApiBaseUrl: baseUrl,
                        githubApiBaseUrl: baseUrl,
                        sleep: async () => {},
                    });
                } finally {
                    restore();
                }

                assert.equal(hits.github, 3);
                assert.equal(hits.telegram.length, 1);
                assert.match(hits.telegram[0], /👤 #fallback_author/);
                assert.match(hits.telegram[0], /fallback commit message/);
                assert.match(warnings.join("\n"), /falling back to CODEBUILD_GIT_MESSAGE/);
                assertNoSecrets(warnings.join("\n"));
            }
        );
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("createSafeHttpError redacts secrets embedded in non-response error messages", () => {
    const err = new Error(`connect failed to https://api.telegram.org/bot${FAKE_BOT_TOKEN}/sendMessage`);
    err.code = "ECONNRESET";
    const safe = createSafeHttpError(
        "Telegram sendMessage",
        err,
        collectSecrets({ TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN })
    );
    assert.match(safe.message, /^Telegram sendMessage failed \(ECONNRESET\):/);
    assertNoSecrets(safe.message);
});

test("toHashtag turns a name into one hashtag, or null when it cannot be one", () => {
    const cases = [
        ["example-org/personal-area", "#example_org_personal_area"],
        ["#Hotfix", "#hotfix"],
        ["  Jane   Doe ", "#jane_doe"],
        ["Олена Петренко", "#олена_петренко"],
        ["Йосип".normalize("NFD"), "#йосип"],
        ["--a__b..", "#a_b"],
        ["1.4.2", "#1_4_2"],
        ["2024", null],
        ["-/-", null],
        ["", null],
    ];
    for (const [input, expected] of cases) {
        assert.equal(toHashtag(input), expected, input);
    }
});

test("sendNotification renders a single-line commit in GitHub mode", async () => {
    const text = await sendAndCapture({
        env: {
            GIT_COMMIT_MESSAGE: "fix: handle <empty> callback\r\n",
            GIT_COMMIT_AUTHOR: "Jane Doe",
            GIT_COMMIT_URL: "https://github.com/example-org/personal-area/commit/a1b2c3d4e5f6",
            GITHUB_REPOSITORY: "example-org/personal-area",
            FAILURE: "1",
            RELEASE_TYPE: "android",
            RELEASE_ENVIRONMENT: "test",
        },
    });

    assert.equal(text, [
        "🛑 #failed · <b>#example_org_personal_area</b>",
        "🤖 #android · 🧪 #test",
        `<a href="https://github.com/example-org/personal-area/commit/a1b2c3d4e5f6">a1b2c3d</a> · 👤 #jane_doe`,
        "fix: handle &lt;empty&gt; callback",
    ].join("\n"));
});

test("sendNotification renders a multi-line commit with a version in AWS mode", async () => {
    const text = await sendAndCapture({
        env: { GITHUB_AUTH_TOKEN: FAKE_GH_TOKEN, REPO_OWNER: "example-org", REPO_NAME: "site" },
        files: {
            "env.json": {
                CODEBUILD_BUILD_SUCCEEDING: "1",
                CODEBUILD_PROJECT: "org-site-release:1234",
                CODEBUILD_RESOLVED_SOURCE_VERSION: "f00dbabe12345678",
                CODEBUILD_BUILD_NUMBER: "42",
                CODEBUILD_BUILD_URL: "https://console.aws.amazon.com/codebuild/42",
                RELEASE_TYPE: "web",
                RELEASE_ENVIRONMENT: "production",
            },
            "meta.json": { version: "1.4.2" },
        },
        githubCommit: {
            html_url: "https://github.com/example-org/site/commit/f00dbabe12345678",
            author: { name: "Jane Doe" },
            message: "fix(payments): guard callback\r\n\r\nEmpty body & no signature.\r\n",
        },
    });

    assert.equal(text, [
        "✅ #success · <b>#org_site_release</b> <code>1.4.2</code>",
        "🌐 #web · 🚀 #production",
        `<a href="https://github.com/example-org/site/commit/f00dbabe12345678">f00dbab</a> · 👤 #jane_doe`,
        "fix(payments): guard callback",
        "<blockquote expandable>Empty body &amp; no signature.</blockquote>",
        `AWS <a href="https://console.aws.amazon.com/codebuild/42">CodeBuild #42</a>`,
    ].join("\n"));
});

test("sendNotification omits the commit link when the hash or the URL is missing", async () => {
    const cases = [
        // No GITHUB_SHA, and the URL has no commit hash in it.
        { env: { ...GITHUB_ENV } },
        // A short hash, but no URL without the GitHub lookup.
        {
            env: {},
            files: {
                "env.json": {
                    CODEBUILD_BUILD_SUCCEEDING: "1",
                    CODEBUILD_PROJECT: "example-service:1",
                    CODEBUILD_GIT_SHORT_COMMIT: "a1b2c3d",
                    CODEBUILD_GIT_MESSAGE: "test commit",
                    CODEBUILD_GIT_AUTHOR: "Author",
                },
            },
        },
    ];
    for (const options of cases) {
        const text = await sendAndCapture(options);
        assert.match(text, /\n👤 #author\ntest commit$/);
        assert.doesNotMatch(text, /<a /);
    }
});

test("sendNotification shows the author as plain text when it cannot be a hashtag", async () => {
    for (const [author, expected] of [["42", "👤 42"], ["<>", "👤 &lt;&gt;"]]) {
        const text = await sendAndCapture({ env: { ...GITHUB_ENV, GIT_COMMIT_AUTHOR: author } });
        assert.match(text, new RegExp(`\n${expected}\n`));
    }
});

test("sendNotification adds custom tags without duplicates", async () => {
    const text = await sendAndCapture({
        env: { ...GITHUB_ENV, RELEASE_TYPE: "web", RELEASE_ENVIRONMENT: "production", RELEASE_TAGS: "ignored" },
        args: ["--tags=Hotfix,#hotfix web, production 2024 Release-Candidate"],
    });

    assert.equal(text.split("\n")[1], "🌐 #web · 🚀 #production · #hotfix · #release_candidate");
});

test("sendNotification takes the project from env.json, then --project, then RELEASE_PROJECT", async () => {
    const awsFiles = {
        "env.json": { CODEBUILD_BUILD_SUCCEEDING: "1", CODEBUILD_PROJECT: "codebuild-project:1", RELEASE_PROJECT: "from-json" },
    };
    const cases = [
        { env: {}, files: awsFiles, args: ["--project=from-cli"], header: "<b>#from_json</b>" },
        { env: { ...GITHUB_ENV, RELEASE_PROJECT: "from-env" }, args: ["--project=org-site-release"], header: "<b>#org_site_release</b>" },
        { env: { ...GITHUB_ENV, RELEASE_PROJECT: "2024" }, header: "<b>2024</b>" },
    ];
    for (const { header, ...options } of cases) {
        const text = await sendAndCapture(options);
        assert.equal(text.split("\n")[0], `✅ #success · ${header}`);
    }
});

const AWS_ENV_JSON = { CODEBUILD_BUILD_SUCCEEDING: "1", CODEBUILD_PROJECT: "example-service:1", RELEASE_TYPE: "backend" };

test("sendNotification shows the branch on line 3, and none on a tag", async () => {
    const cases = [
        { env: { ...GITHUB_ENV, GITHUB_REF_TYPE: "branch", GITHUB_REF_NAME: "feat/<x>" }, line: "<code>feat/&lt;x&gt;</code> · 👤 #author" },
        { env: { ...GITHUB_ENV, GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "v1.4.2" }, line: "👤 #author" },
        { env: {}, files: { "env.json": { ...AWS_ENV_JSON, CODEBUILD_GIT_BRANCH: "master", CODEBUILD_GIT_AUTHOR: "Author", CODEBUILD_GIT_MESSAGE: "m" } }, line: "<code>master</code> · 👤 #author" },
        { env: {}, files: { "env.json": { ...AWS_ENV_JSON, CODEBUILD_GIT_BRANCH: "HEAD", CODEBUILD_GIT_AUTHOR: "Author", CODEBUILD_GIT_MESSAGE: "m" } }, line: "👤 #author" },
    ];
    for (const { line, ...options } of cases) {
        const text = await sendAndCapture(options);
        assert.equal(text.split("\n")[2], line);
    }
});

test("sendNotification falls back to the git tag when there is no META_VERSION", async () => {
    const cases = [
        { env: { ...GITHUB_ENV, GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "v1.4.2" }, version: " <code>v1.4.2</code>" },
        { env: { ...GITHUB_ENV, GITHUB_REF_TYPE: "branch", GITHUB_REF_NAME: "v1.4.2" }, version: "" },
        { env: {}, files: { "env.json": { ...AWS_ENV_JSON, CODEBUILD_GIT_TAG: "v1.4.2" } }, version: " <code>v1.4.2</code>" },
        { env: {}, files: { "env.json": { ...AWS_ENV_JSON, CODEBUILD_GIT_TAG: "v1.4.2" }, "meta.json": { version: "1.5.0" } }, version: " <code>1.5.0</code>" },
    ];
    for (const { version, ...options } of cases) {
        const text = await sendAndCapture(options);
        assert.match(text.split("\n")[0], new RegExp(`</b>${version}$`));
    }
});

test("sendNotification takes the AWS-mode version from env.json, then meta.json, then the git tag", async () => {
    const envJson = { ...AWS_ENV_JSON, CODEBUILD_GIT_TAG: "v1.4.2" };
    const cases = [
        [{ "env.json": { ...envJson, META_VERSION: "2.0.0" }, "meta.json": { version: "3" } }, "2.0.0"],
        [{ "env.json": { ...envJson, META_VERSION: "" }, "meta.json": { version: "1.5.0" } }, "1.5.0"],
        [{ "env.json": { ...envJson, META_VERSION: "2.0.0" }, "meta.json": {} }, "2.0.0"],
        [{ "env.json": envJson, "meta.json": { version: 3 } }, "v1.4.2"],
        [{ "env.json": { ...envJson, META_VERSION: "2.0.0" } }, "2.0.0"],
    ];
    for (const [files, version] of cases) {
        const text = await sendAndCapture({ env: {}, files });
        assert.match(text.split("\n")[0], new RegExp(`</b> <code>${version}</code>$`));
    }
});

test("sendNotification adds the build duration to the CodeBuild link and ignores invalid start times", async () => {
    const now = () => 1_700_000_000_000;
    const cases = [
        [now() - 42_000, " (42s)"],
        [now() - 134_000, " (2m 14s)"],
        [now() - 3_900_000, " (1h 5m)"],
        [now() + 1000, ""],
        [now() - 24 * 60 * 60 * 1000, ""],
        ["not-a-number", ""],
    ];
    for (const [startTime, duration] of cases) {
        const text = await sendAndCapture({
            env: {},
            files: { "env.json": { ...AWS_ENV_JSON, CODEBUILD_BUILD_NUMBER: "42", CODEBUILD_BUILD_URL: "https://example.com/?a=1&b=2", CODEBUILD_START_TIME: String(startTime) } },
            now,
        });
        assert.equal(text.split("\n").at(-1), `AWS <a href="https://example.com/?a=1&amp;b=2">CodeBuild #42</a>${duration}`);
    }
});

test("sendNotification links the GitHub Actions run", async () => {
    const env = { ...GITHUB_ENV, GITHUB_SERVER_URL: "https://github.example.com", GITHUB_RUN_ID: "1234567890" };
    const link = `<a href="https://github.example.com/org/repo/actions/runs/1234567890">GitHub Actions`;
    for (const [runNumber, label] of [["128", " #128"], [undefined, ""]]) {
        const text = await sendAndCapture({ env: { ...env, GITHUB_RUN_NUMBER: runNumber } });
        assert.equal(text.split("\n").at(-1), `${link}${label}</a>`);
    }
});

test("sendNotification adds a Diff link when the previous commit is known and differs", async () => {
    const prev = "1111111111111111111111111111111111111111";
    const curr = "2222222222222222222222222222222222222222";
    const githubDiff = `<a href="https://github.com/org/repo/compare/${prev}...${curr}">Diff</a>`;
    const cases = [
        { env: { ...GITHUB_ENV, GITHUB_SHA: curr, GITHUB_EVENT_BEFORE: prev }, line: githubDiff },
        { env: { ...GITHUB_ENV, GITHUB_SHA: curr, GITHUB_EVENT_BEFORE: "0".repeat(40) }, line: "test commit" },
        { env: { ...GITHUB_ENV, GITHUB_SHA: curr, GITHUB_EVENT_BEFORE: curr }, line: "test commit" },
        {
            env: { REPO_OWNER: "example-org", REPO_NAME: "site" },
            files: { "env.json": { ...AWS_ENV_JSON, CODEBUILD_BUILD_NUMBER: "42", CODEBUILD_BUILD_URL: "https://example.com/42", CODEBUILD_GIT_COMMIT: curr, CODEBUILD_WEBHOOK_PREV_COMMIT: prev } },
            line: `AWS <a href="https://example.com/42">CodeBuild #42</a> · <a href="https://github.com/example-org/site/compare/${prev}...${curr}">Diff</a>`,
        },
    ];
    for (const { line, ...options } of cases) {
        const text = await sendAndCapture(options);
        assert.equal(text.split("\n").at(-1), line);
    }
});

test("sendNotification sends silently by mode, outcome and environment", async () => {
    // Columns: success on production, dev, test, staging, no environment; failure on dev. "S" = silent, "-" = loud.
    const outcomes = [["0", "production"], ["0", "dev"], ["0", "test"], ["0", "staging"], ["0", undefined], ["1", "dev"]];
    const cases = [
        [[], "-SSS--"],
        [["--silent=non-prod"], "-SSS--"],
        [["--silent=never"], "------"], [["--silent=false"], "------"], [["--silent=0"], "------"],
        [["--silent=on-success"], "SSSSS-"],
        [["--silent"], "SSSSSS"], [["--silent=always"], "SSSSSS"], [["--silent=true"], "SSSSSS"], [["--silent=1"], "SSSSSS"],
    ];
    for (const [args, expected] of cases) {
        for (const [i, [FAILURE, RELEASE_ENVIRONMENT]] of outcomes.entries()) {
            const payload = await sendAndCapturePayload({ env: { ...GITHUB_ENV, FAILURE, RELEASE_ENVIRONMENT }, args });
            assert.equal(payload.disable_notification, expected[i] === "S" ? true : undefined, `${args} ${FAILURE} ${RELEASE_ENVIRONMENT}`);
        }
    }
});

test("sendNotification takes the silent mode from --silent, then TELEGRAM_SILENT, never from env.json", async () => {
    const env = { ...GITHUB_ENV, RELEASE_ENVIRONMENT: "production" };
    const cases = [
        { env: { ...env, TELEGRAM_SILENT: "always" }, silent: true },
        { env: { ...env, TELEGRAM_SILENT: "always" }, args: ["--silent=never"], silent: undefined },
        { env: {}, files: { "env.json": { ...AWS_ENV_JSON, RELEASE_ENVIRONMENT: "production", TELEGRAM_SILENT: "always" } }, silent: undefined },
        { env: {}, files: { "env.json": { ...AWS_ENV_JSON, RELEASE_ENVIRONMENT: "staging" } }, silent: true },
    ];
    for (const { silent, ...options } of cases) {
        assert.equal((await sendAndCapturePayload(options)).disable_notification, silent);
    }
});

test("sendNotification rejects an invalid silent mode as a non-transient error", async () => {
    await assert.rejects(
        sendNotification({ env: { ...GITHUB_ENV, TELEGRAM_SILENT: "sometimes" }, argv: ["node", "telegram-notify-deploy"] }),
        (error) => /Invalid silent mode "sometimes"/.test(error.message) && error.transient !== true
    );
});

test("sendNotification adds an Open link to the CI line, from env.json, then --url, then RELEASE_URL", async () => {
    const open = `<a href="https://example.com/?a=1&amp;b=2">Open</a>`;
    const cases = [
        { env: { ...GITHUB_ENV, RELEASE_URL: "https://example.com/?a=1&b=2" }, line: open },
        { env: { ...GITHUB_ENV, RELEASE_URL: "https://ignored.example.com", GITHUB_RUN_ID: "7" }, args: ["--url=https://example.com/?a=1&b=2", "--url-style=link"], line: `<a href="https://github.com/org/repo/actions/runs/7">GitHub Actions</a> · ${open}` },
        { env: { RELEASE_URL: "https://ignored.example.com" }, args: ["--url=https://ignored.example.com"], files: { "env.json": { ...AWS_ENV_JSON, RELEASE_URL: "https://example.com/?a=1&b=2" } }, line: open },
    ];
    for (const { line, ...options } of cases) {
        const payload = await sendAndCapturePayload(options);
        assert.equal(payload.text.split("\n").at(-1), line);
        assert.equal(payload.reply_markup, undefined);
    }
});

test("sendNotification puts the release URL on an Open button instead of the text", async () => {
    const cases = [
        { env: { ...GITHUB_ENV, RELEASE_URL: "https://example.com/release", RELEASE_URL_STYLE: "button", RELEASE_ENVIRONMENT: "staging" } },
        { env: { ...GITHUB_ENV, RELEASE_URL_STYLE: "link", RELEASE_ENVIRONMENT: "staging" }, args: ["--url=https://example.com/release", "--url-style=button"] },
        { env: { RELEASE_URL_STYLE: "link" }, files: { "env.json": { ...AWS_ENV_JSON, RELEASE_ENVIRONMENT: "staging", RELEASE_URL: "https://example.com/release", RELEASE_URL_STYLE: "button" } } },
    ];
    for (const options of cases) {
        const payload = await sendAndCapturePayload(options);
        assert.deepEqual(payload.reply_markup, { inline_keyboard: [[{ text: "Open ↗", url: "https://example.com/release" }]] });
        assert.ok(!payload.text.includes("example.com/release"));
        assert.equal(payload.disable_notification, true);
        assert.deepEqual(payload.link_preview_options, { is_disabled: true });
    }
});

test("sendNotification adds no link and no button without a release URL", async () => {
    for (const style of ["link", "button"]) {
        const payload = await sendAndCapturePayload({ env: { ...GITHUB_ENV, RELEASE_URL_STYLE: style } });
        assert.ok(!payload.text.includes(">Open<"));
        assert.equal(payload.reply_markup, undefined);
    }
});

test("sendNotification rejects an invalid release URL or style as a non-transient error", async () => {
    const cases = [
        [{ RELEASE_URL: "ftp://example.com/release" }, /Invalid release URL: use an http/],
        [{ RELEASE_URL: "javascript:alert(1)" }, /Invalid release URL: use an http/],
        [{ RELEASE_URL: "not a url" }, /Invalid release URL: use an http/],
        [{ RELEASE_URL: "https://example.com", RELEASE_URL_STYLE: "banner" }, /Invalid release URL style "banner"/],
    ];
    for (const [env, message] of cases) {
        await assert.rejects(
            sendNotification({ env: { ...GITHUB_ENV, ...env }, argv: ["node", "telegram-notify-deploy"] }),
            (error) => message.test(error.message) && error.transient !== true
        );
    }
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

test("sendNotification --dry-run prints the payload normal mode sends, sends nothing and needs no bot key", async () => {
    const cases = [
        { env: { ...GITHUB_ENV, RELEASE_URL: "https://example.com/release", RELEASE_URL_STYLE: "button" } },
        {
            env: { GITHUB_AUTH_TOKEN: FAKE_GH_TOKEN, REPO_OWNER: "example-org", REPO_NAME: "site" },
            files: { "env.json": { ...AWS_ENV_JSON, CODEBUILD_RESOLVED_SOURCE_VERSION: "f00dbabe12345678" } },
            githubCommit: { html_url: "https://github.com/example-org/site/commit/f00dbabe12345678", author: { name: "Jane Doe" }, message: "fix: guard callback" },
        },
    ];
    for (const options of cases) {
        const sent = await sendAndCapturePayload(options);
        const { result, output } = await captureLog(() => sendAndCapturePayload({
            ...options,
            env: { ...options.env, TELEGRAM_BOT_API_KEY: "" },
            args: ["--dry-run"],
        }));
        assert.equal(result, undefined, "Telegram received a request");
        assert.deepEqual(JSON.parse(output), sent);
    }
});

test("sendNotification --dry-run still rejects an invalid configuration", async () => {
    const cases = [
        [["--dry-run", "--release-type=mobile"], /Invalid release type "mobile"/],
        [["--dry-run=true"], /--dry-run does not take a value/],
    ];
    for (const [args, message] of cases) {
        await assert.rejects(
            sendNotification({ env: { ...GITHUB_ENV, TELEGRAM_BOT_API_KEY: "" }, argv: ["node", "telegram-notify-deploy", ...args] }),
            (error) => message.test(error.message) && error.transient !== true
        );
    }
});

test("sendNotification --dry-run does not print secrets", async () => {
    const { result, output } = await captureLog(() => sendNotification({
        env: { ...GITHUB_ENV, GITHUB_AUTH_TOKEN: FAKE_GH_TOKEN, GIT_COMMIT_MESSAGE: `leak ${FAKE_BOT_TOKEN} ${FAKE_GH_TOKEN}` },
        argv: ["node", "telegram-notify-deploy", "--dry-run"],
    }));
    assert.equal(result.dryRun, true);
    assertNoSecrets(output);
    assert.match(output, /leak \[REDACTED\] \[REDACTED\]/);
});

// Runs sendNotification with --dry-run and returns the text after the header and the tags.
async function dryRunCommitText(options) {
    const { result } = await captureLog(() => sendNotification({
        argv: ["node", "telegram-notify-deploy", "--dry-run", "--release-type=package"], ...options,
    }));
    return result.payload.text.split("\n").slice(2).join("\n");
}

test("sendNotification fills unset commit details from git in GitHub Actions, explicit values first", async () => {
    const sha = "a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0";
    const fromGit = { sha, author: "Jane Doe", message: "feat: from git\n\nLine one\nLine two\n" };
    const env = { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "org/repo" };
    const link = `<a href="https://github.com/org/repo/commit/${sha}">a1b2c3d</a>`;
    const cases = [
        { env, refs: ["HEAD"], lines: [`${link} · 👤 #jane_doe`, "feat: from git", "<blockquote expandable>Line one\nLine two</blockquote>"] },
        {
            env: { ...env, GITHUB_SHA: sha, GITHUB_SERVER_URL: "https://github.example.com", GIT_COMMIT_MESSAGE: "fix: from env" },
            refs: [sha],
            lines: [`<a href="https://github.example.com/org/repo/commit/${sha}">a1b2c3d</a> · 👤 #jane_doe`, "fix: from env"],
        },
        { env: { ...env, GITHUB_SHA: sha }, refs: [sha], fails: true, lines: [link] },
        // Everything set in GitHub Actions: no lookup, explicit values (URL included) win. Then outside Actions.
        { env: { ...GITHUB_ENV, ...env, GITHUB_SHA: sha }, refs: [], lines: [`<a href="https://github.com/org/repo/commit/123">a1b2c3d</a> · 👤 #author`, "test commit"] },
        { env: { ...GITHUB_ENV, GITHUB_SHA: sha }, refs: [], lines: [`<a href="https://github.com/org/repo/commit/123">a1b2c3d</a> · 👤 #author`, "test commit"] },
    ];
    for (const { env, refs, fails, lines } of cases) {
        const looked = [];
        const readCommit = (ref) => {
            looked.push(ref);
            if (fails) {
                throw new Error("fatal: not a git repository");
            }
            return fromGit;
        };
        assert.equal(await dryRunCommitText({ env, readCommit }), lines.join("\n"));
        assert.deepEqual(looked, refs);
    }
});

test("sendNotification reads the commit from a real git checkout in GitHub Actions", async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-git-"));
    const git = (...args) => execFileSync("git", ["-c", "user.name=Jane Doe", "-c", "user.email=jane@example.com", ...args], {
        cwd: repo, encoding: "utf8", stdio: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1" },
    }).trim();
    try {
        git("init", "-q");
        git("commit", "-q", "--allow-empty", "-m", "feat: from git", "-m", "Line one\nLine two");
        const sha = git("rev-parse", "HEAD");
        const text = await dryRunCommitText({ env: { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "org/repo" }, cwd: repo });
        assert.equal(text, [
            `<a href="https://github.com/org/repo/commit/${sha}">${sha.slice(0, 7)}</a> · 👤 #jane_doe`,
            "feat: from git",
            "<blockquote expandable>Line one\nLine two</blockquote>",
        ].join("\n"));
    } finally {
        fs.rmSync(repo, { recursive: true, force: true });
    }
});
