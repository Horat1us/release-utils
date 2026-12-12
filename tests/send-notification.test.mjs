import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import * as util from "node:util";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import axios from "axios";

import {
    collectSecrets,
    redactSecrets,
    createSafeHttpError,
    formatErrorForLog,
    sendNotification,
} from "../utils/send-notification.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.resolve(__dirname, "../utils/send-notification.mjs");

const FAKE_BOT_TOKEN = "123456789:AAFake_Secret+Token.With$RegexChars-999";
const FAKE_GH_TOKEN = "example-bot:ghp_FakeSecretGitHubToken1234567890";
const FAKE_GH_TOKEN_B64 = Buffer.from(FAKE_GH_TOKEN, "utf-8").toString("base64");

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

function assertNoSecrets(output) {
    assert.ok(!output.includes(FAKE_BOT_TOKEN), `Output leaked BOT_API_KEY: ${output}`);
    assert.ok(!output.includes(encodeURIComponent(FAKE_BOT_TOKEN)), `Output leaked encoded BOT_API_KEY: ${output}`);
    assert.ok(!output.includes(FAKE_GH_TOKEN), `Output leaked GITHUB_AUTH_TOKEN: ${output}`);
    assert.ok(!output.includes(FAKE_GH_TOKEN_B64), `Output leaked base64 GITHUB_AUTH_TOKEN: ${output}`);
}

test("redactSecrets masks exact bot token, GitHub token (raw + base64), and structural patterns without mangling unrelated paths", () => {
    const secrets = collectSecrets({
        BOT_API_KEY: `  ${FAKE_BOT_TOKEN}  `,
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

test("formatErrorForLog does not dump AxiosError internals even if an un-wrapped AxiosError is passed", async (t) => {
    await withMockServer(
        (req, res) => {
            res.socket.destroy();
        },
        async (baseUrl) => {
            let rawAxiosError;
            try {
                await axios.post(`${baseUrl}/bot${FAKE_BOT_TOKEN}/sendMessage`, { text: "hi" });
            } catch (err) {
                rawAxiosError = err;
            }

            assert.ok(rawAxiosError && rawAxiosError.isAxiosError, "Expected real AxiosError");
            t.diagnostic(`raw AxiosError inspect includes token: ${util.inspect(rawAxiosError).includes(FAKE_BOT_TOKEN)}`);

            const secrets = collectSecrets({ BOT_API_KEY: FAKE_BOT_TOKEN });
            const logged = formatErrorForLog(rawAxiosError, secrets);
            assertNoSecrets(logged);
            assert.ok(!logged.includes("_currentRequest"));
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
                    BOT_API_KEY: FAKE_BOT_TOKEN,
                    CHAT_ID: "-100123456",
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
            assert.match(receivedRequest.body.text, /Project Horat1us\/release-utils/);
        }
    );
});

test("sendNotification does not leak BOT_API_KEY when Telegram drops connection (ECONNRESET / socket hang up)", async () => {
    let requestSeen = false;
    await withMockServer(
        (req) => {
            requestSeen = true;
            req.socket.destroy();
        },
        async (baseUrl) => {
            let caught;
            try {
                await sendNotification({
                    env: {
                        BOT_API_KEY: FAKE_BOT_TOKEN,
                        CHAT_ID: "-100123456",
                        GIT_COMMIT_MESSAGE: "test commit",
                        GIT_COMMIT_AUTHOR: "Author",
                        GIT_COMMIT_URL: "https://github.com/org/repo/commit/123",
                        GITHUB_REPOSITORY: "org/repo",
                        FAILURE: "0",
                        RELEASE_TYPE: "backend",
                    },
                    argv: ["node", "telegram-notify-deploy"],
                    telegramApiBaseUrl: baseUrl,
                });
            } catch (err) {
                caught = err;
            }

            assert.equal(requestSeen, true, "Expected mock server to receive the request");
            assert.ok(caught instanceof Error, "Expected rejection");
            assert.equal(caught.isAxiosError, undefined);
            assert.equal(caught.config, undefined);
            assert.equal(caught.request, undefined);
            assert.equal(caught.response, undefined);
            assert.match(caught.message, /^Telegram sendMessage failed \(ECONNRESET\):/);
            assertNoSecrets(util.inspect(caught, { depth: null }));
            assertNoSecrets(formatErrorForLog(caught, collectSecrets({ BOT_API_KEY: FAKE_BOT_TOKEN })));
        }
    );
});

test("sendNotification preserves Telegram HTTP 400 description without leaking BOT_API_KEY", async () => {
    await withMockServer(
        (req, res) => {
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
                        BOT_API_KEY: FAKE_BOT_TOKEN,
                        CHAT_ID: "-100123456",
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
            assert.match(caught.message, /Telegram sendMessage failed \(HTTP 400/);
            assert.match(caught.message, /Bad Request: chat not found/);
            assertNoSecrets(util.inspect(caught, { depth: null }));
        }
    );
});

test("sendNotification does not leak BOT_API_KEY when Telegram returns HTTP 200 with ok=false", async () => {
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
                            BOT_API_KEY: FAKE_BOT_TOKEN,
                            CHAT_ID: "-100123456",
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
                try {
                    await sendNotification({
                        env: {
                            BOT_API_KEY: FAKE_BOT_TOKEN,
                            CHAT_ID: "-100123456",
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
                }

                assert.ok(caught instanceof Error);
                assert.equal(caught.isAxiosError, undefined);
                assert.match(caught.message, /GitHub getCommitInfo failed \(HTTP 401/);
                assert.match(caught.message, /Bad credentials/);
                assertNoSecrets(util.inspect(caught, { depth: null }));
                assertNoSecrets(
                    formatErrorForLog(
                        caught,
                        collectSecrets({ BOT_API_KEY: FAKE_BOT_TOKEN, GITHUB_AUTH_TOKEN: FAKE_GH_TOKEN })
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
                try {
                    await sendNotification({
                        env: {
                            BOT_API_KEY: FAKE_BOT_TOKEN,
                            CHAT_ID: "-100123456",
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
                }

                assert.equal(requestSeen, true, "Expected mock server to receive the request");
                assert.ok(caught instanceof Error);
                assert.match(caught.message, /^GitHub getCommitInfo failed \(ECONNRESET\):/);
                assertNoSecrets(util.inspect(caught, { depth: null }));
            }
        );
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("CLI entrypoint (including via symlink) fails cleanly with zero token leakage on network failure", async () => {
    const deadPort = await getUnusedLocalPort();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-bin-"));
    const symlinkPath = path.join(tmpDir, "telegram-notify-deploy");

    try {
        fs.symlinkSync(SCRIPT_PATH, symlinkPath);

        const result = spawnSync(
            process.execPath,
            [symlinkPath, "--release-type=backend"],
            {
                encoding: "utf8",
                env: {
                    PATH: process.env.PATH,
                    HTTPS_PROXY: `http://127.0.0.1:${deadPort}`,
                    HTTP_PROXY: `http://127.0.0.1:${deadPort}`,
                    BOT_API_KEY: FAKE_BOT_TOKEN,
                    CHAT_ID: "-100123456",
                    GIT_COMMIT_MESSAGE: "test commit",
                    GIT_COMMIT_AUTHOR: "Author",
                    GIT_COMMIT_URL: "https://github.com/org/repo/commit/123",
                    GITHUB_REPOSITORY: "org/repo",
                    FAILURE: "0",
                },
            }
        );

        assert.equal(result.status, 255);
        assert.match(result.stderr, /Telegram sendMessage failed/);
        assertNoSecrets(result.stdout);
        assertNoSecrets(result.stderr);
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
        collectSecrets({ BOT_API_KEY: FAKE_BOT_TOKEN })
    );
    assert.match(safe.message, /^Telegram sendMessage failed \(ECONNRESET\):/);
    assertNoSecrets(safe.message);
});
