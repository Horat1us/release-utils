import test from "node:test";
import assert from "node:assert/strict";
import { sendAlarmNotice, sendDeployNotice } from "@horat1us/release-utils/notify";
import { createHandler } from "../../notify/aws-codepipeline.mjs";
import { sendNotification } from "../../notify/index.mjs";
import { FAKE_BOT_TOKEN } from "./helpers.mjs";

const threadMap = { production: 1, "type.backend": 2, "tag.database": 3, "tag.schema_migration": 4, default: 5 };
const deploy = async (tags, overrides = {}) => (await sendDeployNotice({
    status: "success", environment: "production", releaseType: "backend", tags,
}, { dryRun: true, telegram: { threadMap, ...overrides } })).payload;

async function pipeline(tags, overrides = {}) {
    let reads = 0;
    let payload;
    const handler = createHandler({
        env: {
            TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN, TELEGRAM_CHAT_ID: "123",
            TELEGRAM_THREAD_MAP: "tag.database:3 tag.migration:4 default:5", ...overrides,
        },
        codepipeline: async (operation) => {
            if (operation === "ListTagsForResource") {
                reads++;
                return { tags };
            }
            return {};
        },
        send: async (notice, options) => {
            payload = (await sendDeployNotice(notice, { ...options, dryRun: true })).payload;
        },
    });
    await handler({ region: "us-west-2", account: "123456789012", detail: {
        state: "SUCCEEDED", pipeline: "example", "execution-id": "123",
    } });
    assert.equal(reads, 1);
    return payload;
}

const cases = {
    async "tag and release type"() {
        const payload = await deploy(["database"]);
        assert.equal(payload.message_thread_id, 3);
        assert.equal(payload.text, "✅\n\n#success · #backend · #production · #database");
    },
    async "explicit thread"() {
        assert.equal((await deploy(["database"], { threadId: 7 })).message_thread_id, 7);
    },
    async "multiple matching tags"() {
        const tags = ["schema-migration", "database"];
        assert.equal((await deploy(tags)).message_thread_id, 3);
        const { payload } = await sendAlarmNotice({ name: "Latency", state: "alarm", tags },
            { telegram: { threadMap }, dryRun: true });
        assert.equal(payload.message_thread_id, 3);
        assert.equal(payload.text, "🔴 Latency\n\n#alarm · #schema_migration · #database");
    },
    async "normalized name"() {
        for (const tag of ["schema-migration", "#schema_migration", "Schema_Migration"]) {
            assert.equal((await deploy([tag], { threadMap: { "tag.SCHEMA.Migration": 4 } })).message_thread_id, 4);
        }
        await assert.rejects(deploy([], { threadMap: { "tag.é": 1 } }), /Invalid TELEGRAM_THREAD_MAP/);
    },
    async "duplicate normalized keys"() {
        await assert.rejects(deploy([], { threadMap: { "tag.One-Two": 1, "tag.one_two": 2 } }), /Duplicate/);
    },
    async "generated hashtag"() {
        const payload = await deploy([], { threadMap: { "tag.success": 1, "tag.production": 2, default: 5 } });
        assert.equal(payload.message_thread_id, 5);
    },
    async "unmatched tag"() {
        assert.equal((await deploy(["database2"])).message_thread_id, 2);
    },
    async "pipeline resource tags"() {
        const payload = await pipeline([{ key: "NotificationTags", value: "  migration \t database  " }]);
        assert.equal(payload.message_thread_id, 3);
        assert.match(payload.text, /#migration · #database/);
    },
    async "custom resource tag name"() {
        const payload = await pipeline([{ key: "Team", value: "migration" }], { NOTIFICATION_TAGS_TAG: "Team" });
        assert.equal(payload.message_thread_id, 4);
        assert.match(payload.text, /#migration/);
    },
    async "missing resource tag"() {
        for (const tags of [[], [{ key: "NotificationTags", value: "  " }]]) {
            const payload = await pipeline(tags);
            assert.equal(payload.message_thread_id, 5);
            assert.doesNotMatch(payload.text, /#database|#migration/);
        }
    },
    async "CLI map order"() {
        const { payload } = await sendNotification({
            argv: ["node", "notify", "--dry-run", "--release-type=backend", "--tags=migration,database"],
            env: {
                GITHUB_REPOSITORY: "example/api", GIT_COMMIT_MESSAGE: "example", GIT_COMMIT_AUTHOR: "dev",
                GIT_COMMIT_URL: "https://example.org/commit/abc1234",
                TELEGRAM_THREAD_MAP: "type.backend:2,tag.database:3,tag.migration:4",
            },
        });
        assert.equal(payload.message_thread_id, 3);
    },
};
for (const [name, run] of Object.entries(cases)) {
    test("tag routing: " + name, run);
}
