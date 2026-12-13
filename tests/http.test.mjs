import test from "node:test";
import assert from "node:assert/strict";

import { requestJson, withRetry } from "../utils/http.mjs";
import { captureWarnings, withMockServer } from "./notify/helpers.mjs";

const httpError = (status, { data, headers } = {}) =>
    Object.assign(new Error(`HTTP ${status}`), { response: { status, statusText: "", headers, data } });
const dropped = () => Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });

// Calls withRetry with a request that fails with each error in turn, then succeeds when none are left.
const retrying = async (errors, attempts) => {
    const delays = [];
    const queue = [...errors];
    let calls = 0;
    const { warnings, restore } = captureWarnings();
    let outcome;
    try {
        outcome = { value: await withRetry("Ctx", async () => {
            calls++;
            if (queue.length) {
                throw queue.shift();
            }
            return "ok";
        }, { attempts, sleep: async (ms) => { delays.push(ms); } }) };
    } catch (error) {
        outcome = { error };
    } finally {
        restore();
    }
    return { ...outcome, calls, delays, warnings };
};

test("withRetry retries once after a transient code and warns", async () => {
    const run = await retrying([dropped()]);
    assert.equal(run.value, "ok");
    assert.equal(run.calls, 2);
    assert.deepEqual(run.delays, [1000]);
    assert.deepEqual(run.warnings, ["Ctx: attempt 1/3 failed (ECONNRESET), retrying in 1s"]);
});

test("withRetry waits for retry_after or Retry-After, and gives up when that is more than 30 s", async () => {
    const waited = await retrying([httpError(429, { data: { parameters: { retry_after: 2 } } })]);
    assert.equal(waited.value, "ok");
    assert.deepEqual(waited.delays, [2000]);

    const tooLong = await retrying([httpError(429, { headers: { "retry-after": "60" } })]);
    assert.equal(tooLong.calls, 1);
    assert.deepEqual(tooLong.delays, []);
    assert.equal(tooLong.error.transient, true);
});

test("withRetry does not retry HTTP 4xx and flags only exhausted transient failures", async () => {
    const client = await retrying([httpError(400, { data: { description: "Bad Request: chat not found" } })]);
    assert.equal(client.calls, 1);
    assert.deepEqual(client.delays, []);
    assert.notEqual(client.error.transient, true);
    assert.match(client.error.message, /^Ctx failed \(HTTP 400\): Bad Request: chat not found$/);

    const exhausted = await retrying([dropped(), dropped(), dropped()]);
    assert.equal(exhausted.calls, 3);
    assert.deepEqual(exhausted.delays, [1000, 3000]);
    assert.equal(exhausted.error.transient, true);
});

test("requestJson rejects a non-2xx response with its status, headers and parsed body", async () => {
    await withMockServer(
        (req, res) => {
            res.writeHead(400, { "Content-Type": "application/json", "Retry-After": "5" });
            res.end(JSON.stringify({ description: "nope" }));
        },
        async (baseUrl) => {
            await assert.rejects(requestJson(`${baseUrl}/x`, { method: "POST" }), (error) => {
                assert.equal(error.message, "HTTP 400");
                assert.equal(error.response.status, 400);
                assert.equal(error.response.headers["retry-after"], "5");
                assert.deepEqual(error.response.data, { description: "nope" });
                return true;
            });
        }
    );
});
