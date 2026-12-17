import test from "node:test";
import assert from "node:assert/strict";
import { sendAlarmNotice } from "@horat1us/release-utils/notify";
import { createHandler } from "../../notify/aws-cloudwatch.mjs";

const arn = "arn:aws:cloudwatch:us-west-2:123456789012:alarm:Latency";
const start = "2026-01-15T09:30:12.345+0000";
const key = "TelegramMessage";
const record = "1 " + start + " @channel:42:5678";
const reply = { message_id: 5678, allow_sending_without_reply: true };
const event = (value, previous = "ALARM", timestamp = start) => ({
    source: "aws.cloudwatch", "detail-type": "CloudWatch Alarm State Change",
    resources: [arn], region: "us-west-2",
    detail: { alarmName: "Latency", state: { value, timestamp: start }, previousState: { value: previous, timestamp } },
});

function setup({ value, env, fail, topic = true } = {}) {
    const calls = [], payloads = [];
    const handler = createHandler({
        env: {
            TELEGRAM_BOT_API_KEY: "example", TELEGRAM_CHAT_ID: "@channel",
            TELEGRAM_MESSAGE_TAG: key, TELEGRAM_THREAD_MAP: "tag.latency:42", ...env,
        },
        cloudwatch: async (operation, input) => {
            calls.push([operation, input]);
            if (operation === fail) {
                throw Object.assign(new Error("Missing tag permission"), { name: "AccessDeniedException" });
            }
            if (operation === "ListTagsForResource") {
                const Tags = [{ Key: "NotificationTags", Value: "latency" }];
                if (value !== undefined) {
                    Tags.push({ Key: key, Value: value });
                }
                return { Tags };
            }
            value = input.Tags?.[0].Value;
        },
        send: async (alarm, options) => {
            if (fail === "send") {
                throw Object.assign(new Error("timeout"), { transient: true });
            }
            const { payload } = await sendAlarmNotice(alarm, { ...options, dryRun: true });
            payloads.push(payload);
            return { chat: { id: -100 }, message_id: 5678, is_topic_message: topic, message_thread_id: 42 };
        },
    });
    return { handler, calls, payloads };
}

test("replyTo compares numeric IDs as strings after routing", async () => {
    const { payload } = await sendAlarmNotice({ name: "Latency", state: "ok" }, {
        dryRun: true, telegram: { chatId: "-100", threadId: 42 },
        replyTo: [
            { chatId: -101, threadId: 42, messageId: 1 },
            { chatId: -100, messageId: 2 },
            { chatId: -100, threadId: "42", messageId: 5678 },
        ],
    });
    assert.deepEqual(payload.reply_parameters, reply);
});

test("store the configured chat and returned topic, reply once and remove the record", async () => {
    const { handler, calls, payloads } = setup();
    await handler(event("ALARM", "OK"));
    await handler(event("OK"));
    assert.deepEqual(calls, [
        ["ListTagsForResource", { ResourceARN: arn }],
        ["TagResource", { ResourceARN: arn, Tags: [{ Key: key, Value: record }] }],
        ["ListTagsForResource", { ResourceARN: arn }],
        ["UntagResource", { ResourceARN: arn, TagKeys: [key] }],
    ]);
    assert.equal(payloads[0].reply_parameters, undefined);
    assert.deepEqual(payloads[1].reply_parameters, reply);
});

test("a fresh ALARM replaces a newer record after rollback", async () => {
    const { handler, calls, payloads } = setup({ value: "2 previous @channel:42:1" });
    await handler(event("ALARM", "OK"));
    assert.equal(calls[1][1].Tags[0].Value, record);
    await handler(event("OK"));
    assert.deepEqual(payloads[1].reply_parameters, reply);
});

test("a non-topic message ignores the returned thread ID", async () => {
    const { handler, calls, payloads } = setup({ topic: false, env: { TELEGRAM_THREAD_MAP: "" } });
    await handler(event("ALARM", "OK"));
    await handler(event("OK"));
    assert.equal(calls[1][1].Tags[0].Value, "1 " + start + " @channel::5678");
    assert.deepEqual(payloads[1].reply_parameters, reply);
});

test("skip malformed entries and other destinations, tolerate appended fields", async () => {
    const { handler, payloads } = setup({ value: "1 " + start + " bad @channel:42:-1 @other:42:3 @channel:4:5 @channel:42:5678:extra" });
    await handler(event("OK"));
    assert.deepEqual(payloads[0].reply_parameters, reply);
});

for (const [name, value, transition, env] of [
    ["disabled", record, event("OK"), { TELEGRAM_MESSAGE_TAG: "" }],
    ["unknown version", "2 " + start + " @channel:42:5678", event("OK")],
    ["malformed entry", "1 " + start + " @channel:42:abc", event("OK")],
    ["stale record", record, event("OK", "ALARM", "earlier")],
    ["initial OK", record, event("OK", "INSUFFICIENT_DATA")],
    ["insufficient data", record, event("INSUFFICIENT_DATA")],
]) {
    test(name + " sends normally and leaves the tag alone", async () => {
        const { handler, calls, payloads } = setup({ value, env });
        await handler(transition);
        assert.equal(payloads[0].reply_parameters, undefined);
        assert.equal(calls.length, 1);
    });
}

test("a changed topic sends a plain recovery", async () => {
    const { handler, payloads } = setup({ value: record, env: { TELEGRAM_THREAD_ID: "43" } });
    await handler(event("OK"));
    assert.equal(payloads[0].reply_parameters, undefined);
});

for (const [fail, state] of [["send", "ALARM"], ["send", "OK"], ["TagResource", "ALARM"], ["UntagResource", "OK"]]) {
    test(fail + " failure on " + state + " warns once without retrying delivery", async t => {
        const warn = t.mock.method(console, "warn", () => {});
        const { handler, calls, payloads } = setup({ value: record, fail });
        await handler(event(state));
        assert.equal(warn.mock.callCount(), 1);
        if (fail !== "send") {
            assert.equal(warn.mock.calls[0].arguments[0],
                `CloudWatch ${fail} failed after Telegram delivery: AccessDeniedException: Missing tag permission`);
        }
        assert.equal(calls.length, fail === "send" ? 1 : 2);
        assert.equal(payloads.length, fail === "send" ? 0 : 1);
    });
}

test("an oversized record warns and skips the write", async t => {
    const warn = t.mock.method(console, "warn", () => {});
    const { handler, calls } = setup({ env: { TELEGRAM_CHAT_ID: "x".repeat(256) } });
    await handler(event("ALARM"));
    assert.equal(calls.length, 1);
    assert.equal(warn.mock.callCount(), 1);
});
