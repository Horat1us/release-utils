import test from "node:test";
import assert from "node:assert/strict";
import { sendAlarmNotice } from "@horat1us/release-utils/notify";
import { sendAlarmNoticeWith } from "../../notify/deliver.mjs";
import { assertNoSecrets, FAKE_BOT_TOKEN, withMockServer } from "./helpers.mjs";

const alarm = { name: "High latency", state: "alarm" };
const preview = async (values = {}, telegram = {}) =>
    (await sendAlarmNotice({ ...alarm, ...values }, { telegram, dryRun: true })).payload;
const url = "https://example.org/alarm";

const cases = {
    async "latency alarm"() {
        const values = {
            project: "example-api", organization: "example", region: "us-west-2",
            environment: "production", tags: ["latency"], alarmUrl: { url, style: "button" },
        };
        const payload = await preview(values);
        assert.equal(payload.text, "🔴 <b>example-api</b> · High latency\n\n#example · #example_api\n#alarm · #production · #us_west_2 · #latency");
        assert.deepEqual(payload.reply_markup, { inline_keyboard: [[{ text: "Open ↗", url }]] });
        const loud = await preview({ ...values, environment: "test" });
        assert.match(loud.text, /^🔴🧪 /);
        assert.equal(loud.disable_notification, undefined);
    },
    async recovered() {
        const payload = await preview({ state: "ok", previousState: "alarm" }, { silent: "on-success" });
        assert.equal(payload.text, "🟢 High latency\n\n#resolved");
        assert.equal(payload.disable_notification, true);
    },
    async "initial OK"() {
        for (const previousState of [undefined, "insufficient_data", "ok"]) {
            assert.equal((await preview({ state: "ok", previousState })).text, "🟢 High latency\n\n#ok");
        }
    },
    async "unknown health"() {
        const payload = await preview({ state: "insufficient_data", environment: "test" });
        assert.equal(payload.text, "⚪🧪 High latency\n\n#insufficient_data · #test");
        assert.equal(payload.disable_notification, true);
    },
    async routing() {
        const threadMap = { "type.backend": 1, production: 2, default: 3 };
        const values = { environment: "production", releaseType: "backend" };
        assert.equal((await preview(values, { threadId: 4, threadMap })).message_thread_id, 4);
        assert.equal((await preview(values, { threadMap })).message_thread_id, 2);
        assert.equal((await preview({}, { threadMap })).message_thread_id, 3);
    },
    async "HTML escaping"() {
        const payload = await preview({ name: "<X>", project: "A&B", alarmUrl: { url } });
        assert.equal(payload.text, '🔴 <b>A&amp;B</b> · &lt;X&gt;\n\n#a_b\n#alarm\n\n<a href="https://example.org/alarm">Open ↗</a>');
    },
    async "invalid URL"() {
        for (const url of ["", "file:///test"]) {
            await assert.rejects(preview({ alarmUrl: { url, style: "button" } }), /URL/);
        }
    },
    async "dry run"() {
        const result = await sendAlarmNotice(alarm, { dryRun: true });
        assert.equal(result.dryRun, true);
        assert.equal(result.payload.text, "🔴 High latency\n\n#alarm");
        assert.equal(result.payload.chat_id, undefined);
    },
    async "invalid metadata"() {
        for (const key of ["project", "organization", "region", "environment", "tags"]) {
            await assert.rejects(preview({ [key]: 123 }), new RegExp("Invalid alarm " + key));
        }
        await assert.rejects(preview({ tags: [null] }), /Invalid alarm tags/);
    },
    async "bad state"() {
        await assert.rejects(preview({ state: "bad" }), /state/);
        await assert.rejects(preview({ previousState: "bad" }), /state/);
        await assert.rejects(preview({ name: " " }), /name/);
    },
    async "exhausted retries"(t) {
        const warn = t.mock.method(console, "warn", () => {});
        let requests = 0;
        await withMockServer((req, res) => {
            requests++;
            res.writeHead(503).end(JSON.stringify({ description: FAKE_BOT_TOKEN }));
        }, async (telegramApiBaseUrl) => {
            const telegram = { chatId: "123", botApiKey: FAKE_BOT_TOKEN };
            await assert.rejects(sendAlarmNoticeWith(alarm, { telegram }, { telegramApiBaseUrl, sleep: async () => {} }), error => {
                assertNoSecrets(error.message);
                return error.transient === true;
            });
        });
        assert.equal(requests, 3);
        assertNoSecrets(JSON.stringify(warn.mock.calls.map(call => call.arguments)));
    },
};

for (const [name, run] of Object.entries(cases)) {
    test("sendAlarmNotice: " + name, run);
}
