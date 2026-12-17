import test from "node:test";
import assert from "node:assert/strict";
import { sendAlarmNotice, sendDeployNotice } from "@horat1us/release-utils/notify";
import { sendNotification } from "../../notify/index.mjs";

const threadMap = { "tag.database": 1, "status.waiting": 55, "status.failed": 77, "type.backend": 2, default: 3 };
const deploy = async (notice, telegram = {}) => (await sendDeployNotice({
    status: "waiting", environment: "test", releaseType: "backend", ...notice,
}, { dryRun: true, telegram: { threadMap, ...telegram } })).payload;

test("waiting notices quote instructions and stay loud unless always silent", async () => {
    const payload = await deploy({ step: "Deploy / <Approve>", note: "Check A & B" });
    assert.equal(payload.text, "✋🧪\n\nWaiting at <b>Deploy / &lt;Approve&gt;</b>\n\n<blockquote>Check A &amp; B</blockquote>\n\n#waiting · #backend · #test");
    assert.equal(payload.disable_notification, undefined);
    assert.equal((await deploy({}, { silent: "on-success" })).disable_notification, undefined);
    assert.equal((await deploy({}, { silent: "always" })).disable_notification, true);
});

test("status topics follow tags and precede release types for deployments only", async () => {
    assert.equal((await deploy({ tags: ["database"] })).message_thread_id, 1);
    assert.equal((await deploy({})).message_thread_id, 55);
    assert.equal((await deploy({ status: "failed" })).message_thread_id, 77);
    const { payload } = await sendAlarmNotice({ name: "Latency", state: "alarm" }, { dryRun: true, telegram: { threadMap } });
    assert.equal(payload.message_thread_id, 3);
});

test("CLI flags and release variables supply the status, step and note", async () => {
    const cli = async (args, env = {}) => (await sendNotification({
        argv: ["node", "notify", "--dry-run", ...args],
        env: { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "example-org/example-api", ...env },
    })).payload;
    const waiting = await cli([], { RELEASE_STATUS: "waiting", RELEASE_STEP: "Approve", RELEASE_NOTE: "Review" });
    assert.match(waiting.text, /Waiting at <b>Approve<\/b>\n\n<blockquote>Review<\/blockquote>/);
    const failed = await cli(["--status=failed", "--step=Build", "--note=Check logs"]);
    assert.match(failed.text, /Failed at <b>Build<\/b>\n\n<blockquote>Check logs<\/blockquote>/);
});
