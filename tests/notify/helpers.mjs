import assert from "node:assert/strict";
import * as http from "node:http";

export const FAKE_BOT_TOKEN = "123456789:AAFake_Secret+Token.With$RegexChars-999";
export const FAKE_GH_TOKEN = "example-bot:ghp_FakeSecretGitHubToken1234567890";
export const FAKE_GH_TOKEN_B64 = Buffer.from(FAKE_GH_TOKEN, "utf-8").toString("base64");
// A dropped socket surfaces as ECONNRESET or as undici's UND_ERR_SOCKET, depending on timing and platform.
export const SOCKET_DROP = "(?:ECONNRESET|UND_ERR_SOCKET)";

export async function withMockServer(handler, fn) {
    const server = http.createServer(handler);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    try {
        return await fn(baseUrl, server);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
}

export function captureWarnings() {
    const warnings = [];
    const original = console.warn;
    console.warn = (...args) => warnings.push(args.join(" "));
    return { warnings, restore: () => { console.warn = original; } };
}

export function assertNoSecrets(output) {
    assert.ok(!output.includes(FAKE_BOT_TOKEN), `Output leaked TELEGRAM_BOT_API_KEY: ${output}`);
    assert.ok(!output.includes(encodeURIComponent(FAKE_BOT_TOKEN)), `Output leaked encoded TELEGRAM_BOT_API_KEY: ${output}`);
    assert.ok(!output.includes(FAKE_GH_TOKEN), `Output leaked GITHUB_AUTH_TOKEN: ${output}`);
    assert.ok(!output.includes(FAKE_GH_TOKEN_B64), `Output leaked base64 GITHUB_AUTH_TOKEN: ${output}`);
}
