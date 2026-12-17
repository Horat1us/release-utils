import assert from "node:assert/strict";
import test from "node:test";
import { createHandler } from "../../notify/aws-cloudwatch.mjs";
import { sendAlarmNotice } from "../../notify/api.mjs";
import { FAKE_BOT_TOKEN, assertNoSecrets } from "./helpers.mjs";

const arn = "arn:aws:cloudwatch:us-west-2:123456789012:alarm:Latency / API";
const event = {
    source: "aws.cloudwatch", "detail-type": "CloudWatch Alarm State Change",
    region: "us-west-2", resources: [arn],
    detail: { alarmName: "Latency / API", state: { value: "ALARM", reason: "private" }, previousState: { value: "OK" } },
};
const env = { TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN, TELEGRAM_CHAT_ID: "123" };
const fixture = { ReleaseProject: "api", ReleaseOrganization: "example", Environment: "production", NotificationTags: "slow  latency" };

function setup(tags = fixture, overrides = {}) {
    const calls = [], notices = [];
    const handler = createHandler({
        env,
        cloudwatch: async (operation, input) => {
            calls.push([operation, input]);
            return { Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })) };
        },
        send: async (alarm, options) => {
            const { payload } = await sendAlarmNotice(alarm, { ...options, dryRun: true });
            notices.push(payload);
        },
        ...overrides,
    });
    return { handler, calls, notices };
}

const cases = {
    async "latency alarm"() {
        const { handler, calls, notices } = setup();
        await handler(event);
        assert.deepEqual(calls, [["ListTagsForResource", { ResourceARN: arn }]]);
        assert.equal(notices.length, 1);
        assert.equal(notices[0].text, "🔴 <b>api</b> · Latency / API\n\n#example · #api\n#alarm · #production · #us_west_2 · #slow · #latency");
        assert.deepEqual(notices[0].reply_markup.inline_keyboard, [[{
            text: "Open ↗", url: "https://us-west-2.console.aws.amazon.com/cloudwatch/home?region=us-west-2#alarmsV2:alarm/Latency%20%2F%20API",
        }]]);
    },
    async "unrelated event or unknown state"() {
        const { handler, calls, notices } = setup({}, { env: {} });
        await handler({ Records: [] });
        await handler({ ...event, source: "other" });
        await handler({ ...event, detail: { state: { value: "UNKNOWN" } } });
        assert.deepEqual([calls, notices], [[], []]);
    },
    async "missing name or ARN"() {
        const { handler, calls } = setup();
        await assert.rejects(handler({ ...event, resources: [] }), /ARN/);
        await assert.rejects(handler({ ...event, resources: [arn.replace(":alarm:", ":alarm:other:alarm:")] }), /ARN/);
        await assert.rejects(handler({ ...event, detail: { ...event.detail, alarmName: "" } }), /name/);
        await assert.rejects(handler({ ...event, region: "us-east-1" }), /ARN/);
        await assert.rejects(handler({ ...event, detail: {} }), /state/);
        assert.deepEqual(calls, []);
    },
    async "renamed and absent tags"() {
        const { handler, notices } = setup({ App: "web", Team: "ignored", Names: " a   b " }, {
            env: { ...env, RELEASE_PROJECT_TAG: "App", RELEASE_ORGANIZATION: "org", RELEASE_ORGANIZATION_TAG: "Team", NOTIFICATION_TAGS_TAG: "Names" },
        });
        await handler(event);
        assert.equal(notices[0].text, "🔴 <b>web</b> · Latency / API\n\n#org · #web\n#alarm · #us_west_2 · #a · #b");
    },
    async "invalid environment"() {
        await assert.rejects(setup({ Environment: "constructor" }).handler(event), /Invalid environment/);
    },
    async "parameter reuse"() {
        const reads = [];
        const { handler, calls, notices } = setup({}, {
            env: { TELEGRAM_CHAT_ID_PARAMETER: "chat", TELEGRAM_BOT_API_KEY_PARAMETER: "bot" },
            ssm: async (op, input) => {
                assert.equal(op, "GetParameter");
                assert.equal(input.WithDecryption, true);
                reads.push(input.Name);
                return { Parameter: { Value: input.Name === "bot" ? FAKE_BOT_TOKEN : "123" } };
            },
        });
        await handler(event);
        await handler(event);
        assert.deepEqual(reads.sort(), ["bot", "chat"]);
        assert.equal(calls.length, 2);
        assert.equal(notices.length, 2);
    },
    async "other partition"() {
        const { handler, notices } = setup({});
        const resource = arn.replace("arn:aws:", "arn:aws-us-gov:").replace("us-west-2", "us-gov-west-1");
        await handler({ ...event, region: "us-gov-west-1", resources: [resource] });
        assert.equal(notices.length, 1);
        assert.equal(notices[0].reply_markup, undefined);
    },
    async "invalid parameter values stay private"(t) {
        const warn = t.mock.method(console, "warn", () => {});
        for (const [setting, value] of [["TELEGRAM_SILENT", "private"], ["TELEGRAM_THREAD_MAP", "private:1 private:2"]]) {
            const { handler } = setup({}, {
                env: { ...env, [setting + "_PARAMETER"]: "name" },
                ssm: async () => ({ Parameter: { Value: value } }),
            });
            await assert.rejects(handler(event), error => error.message.includes(setting) && !error.message.includes("private"));
        }
        assert.doesNotMatch(JSON.stringify(warn.mock.calls.map(call => call.arguments)), /private/);
    },
    async "delivery errors"(t) {
        const warn = t.mock.method(console, "warn", () => {});
        const send = async () => { throw Object.assign(new Error(FAKE_BOT_TOKEN), { transient: true }); };
        await setup({}, { send }).handler(event);
        assert.equal(warn.mock.callCount(), 1);
        assertNoSecrets(warn.mock.calls[0].arguments.join(" "));
        const fail = async () => { throw new Error("failure"); };
        await assert.rejects(setup({}, { send: fail }).handler(event), /failure/);
        await assert.rejects(setup({}, { cloudwatch: fail }).handler(event), /failure/);
    },
};

for (const [name, current, previous, expected] of [
    ["recovery", "OK", "ALARM", "🟢 Latency / API\n\n#resolved · #us_west_2"],
    ["initial OK", "OK", undefined, "🟢 Latency / API\n\n#ok · #us_west_2"],
    ["insufficient data", "INSUFFICIENT_DATA", "OK", "⚪ Latency / API\n\n#insufficient_data · #us_west_2"],
]) {
    cases[name] = async () => {
        const { handler, notices } = setup({});
        await handler({ ...event, detail: { ...event.detail, state: { value: current }, previousState: previous && { value: previous } } });
        assert.equal(notices[0].text, expected);
    };
}
for (const [name, run] of Object.entries(cases)) {
    test("CloudWatch: " + name, run);
}
