import test from "node:test";
import assert from "node:assert/strict";
import * as util from "node:util";

import { redactSecrets, createSafeHttpError, formatErrorForLog } from "../utils/redact.mjs";
import { FAKE_BOT_TOKEN, FAKE_GH_TOKEN, FAKE_GH_TOKEN_B64, assertNoSecrets, withMockServer } from "./notify/helpers.mjs";

const SECRETS = [FAKE_BOT_TOKEN, FAKE_GH_TOKEN, FAKE_GH_TOKEN_B64];

test("redactSecrets masks the given secrets and structural patterns without mangling unrelated paths", () => {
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

    const redacted = redactSecrets(sample, SECRETS);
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
        (req) => { req.socket.destroy(); },
        async (baseUrl) => {
            let rawFetchError;
            try {
                await fetch(`${baseUrl}/bot${FAKE_BOT_TOKEN}/sendMessage`, { method: "POST", body: "{}" });
            } catch (err) {
                rawFetchError = err;
            }

            assert.ok(rawFetchError instanceof TypeError && rawFetchError.cause, "Expected real fetch error with a cause");
            t.diagnostic(`raw fetch error inspect includes token: ${util.inspect(rawFetchError).includes(FAKE_BOT_TOKEN)}`);

            const logged = formatErrorForLog(rawFetchError, SECRETS);
            assertNoSecrets(logged);
            assert.ok(!logged.includes(baseUrl));
        }
    );
});

test("createSafeHttpError redacts secrets embedded in non-response error messages", () => {
    const err = new Error(`connect failed to https://api.telegram.org/bot${FAKE_BOT_TOKEN}/sendMessage`);
    err.code = "ECONNRESET";
    const safe = createSafeHttpError("Telegram sendMessage", err, SECRETS);
    assert.match(safe.message, /^Telegram sendMessage failed \(ECONNRESET\):/);
    assertNoSecrets(safe.message);
});
