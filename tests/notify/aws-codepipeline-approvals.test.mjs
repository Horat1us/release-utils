import test from "node:test";
import assert from "node:assert/strict";
import { createHandler } from "../../notify/aws-codepipeline.mjs";
import { sendDeployNotice } from "../../notify/api.mjs";
import { FAKE_BOT_TOKEN } from "./helpers.mjs";

const event = {
    "detail-type": "CodePipeline Action Execution State Change",
    region: "us-west-2", account: "123456789012",
    detail: {
        pipeline: "example-api", "execution-id": "run", "action-execution-id": "approval",
        stage: "Deploy", action: "Approve", state: "STARTED", type: { category: "Approval", provider: "Manual" },
    },
};

test("other action events are ignored before AWS calls", async () => {
    const unexpected = () => assert.fail("unexpected call");
    const handler = createHandler({ codepipeline: unexpected, ssm: unexpected, send: unexpected, env: {} });
    for (const change of [{ state: "SUCCEEDED" }, { type: { category: "Build" } }, { type: { category: "Approval", provider: "Other" } }]) {
        await handler({ ...event, detail: { ...event.detail, ...change } });
    }
});

async function preview(actions, settings = {}) {
    let payload;
    const handler = createHandler({
        env: {
            TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN, TELEGRAM_CHAT_ID: "123",
            TELEGRAM_THREAD_MAP: "status.waiting:55", ...settings,
        },
        codepipeline: async () => ({ actionExecutionDetails: actions }),
        ssm: async (_, { Name }) => ({ Parameter: { Value: { "/chat": "456", "/topic": "11" }[Name] } }),
        send: async (notice, options) => {
            payload = (await sendDeployNotice(notice, { ...options, dryRun: true })).payload;
        },
    });
    await handler(event);
    return payload;
}

const approval = { actionExecutionId: "approval", status: "InProgress" };

test("manual approval shows the resolved instructions, review link and execution button", async () => {
    const payload = await preview([
        { actionExecutionId: "previous", status: "Succeeded" },
        { ...approval, input: {
            configuration: { CustomData: "Unresolved" },
            resolvedConfiguration: { CustomData: "Review", ExternalEntityLink: "https://example.org/review" },
        } },
    ]);
    assert.match(payload.text, /Waiting at <b>Deploy \/ Approve<\/b>/);
    assert.ok(payload.text.includes("<blockquote>Review\nhttps://example.org/review</blockquote>"));
    assert.equal(payload.reply_markup.inline_keyboard[0][0].url,
        "https://us-west-2.console.aws.amazon.com/codesuite/codepipeline/pipelines/example-api/executions/run/timeline?region=us-west-2");
    assert.equal(payload.message_thread_id, 55);
});

test("an unlisted approval has no note and a finished approval sends nothing", async () => {
    assert.doesNotMatch((await preview([])).text, /blockquote/);
    assert.equal(await preview([{ ...approval, status: "Succeeded" }]), undefined);
});

test("a separate waiting chat ignores the normal topic and map", async () => {
    const settings = { TELEGRAM_THREAD_ID: "7", TELEGRAM_WAITING_CHAT_ID: "456" };
    const payload = await preview([], settings);
    assert.equal(payload.chat_id, "456");
    assert.equal(payload.message_thread_id, undefined);
    const topic = await preview([], { TELEGRAM_WAITING_CHAT_ID_PARAMETER: "/chat", TELEGRAM_WAITING_THREAD_ID_PARAMETER: "/topic" });
    assert.equal(topic.chat_id, "456");
    assert.equal(topic.message_thread_id, 11);
});
