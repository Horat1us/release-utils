import test from "node:test";
import assert from "node:assert/strict";

import { createHandler } from "../../notify/aws-codepipeline.mjs";
import { sendDeployNoticeWith } from "../../notify/deliver.mjs";
import { FAKE_BOT_TOKEN, assertNoSecrets, captureWarnings, withMockServer } from "./helpers.mjs";

const PIPELINE = "example-api-pipeline";
const EXECUTION = "11111111-aaaa-bbbb-cccc-000000000001";
const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const PREVIOUS_SHA = "0f1e2d3c4b5a69788796a5b4c3d2e1f001234567";
const REPO = "https://github.com/example-org/example-api";
const RUN_URL = `https://eu-central-1.console.aws.amazon.com/codesuite/codepipeline/pipelines/${PIPELINE}/executions/${EXECUTION}/timeline?region=eu-central-1`;
const ENV = { TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN, TELEGRAM_CHAT_ID: "-100123456" };

const event = (state, detail = {}) => ({
    "detail-type": "CodePipeline Pipeline Execution State Change",
    source: "aws.codepipeline", account: "111111111111", region: "eu-central-1",
    detail: { pipeline: PIPELINE, "execution-id": EXECUTION, state, ...detail },
});

const at = (minute, second = 0) => new Date(Date.UTC(2026, 11, 16, 10, minute, second));
const sourceVariables = (extra = {}) => ({
    AuthorDate: "2026-12-16T09:55:00Z", AuthorDisplayName: "Example Developer", AuthorEmail: "dev@example.com", AuthorId: "1",
    BranchName: "main", CommitId: SHA, CommitMessage: "fix: guard callback", ConnectionArn: "arn:aws:codeconnections:eu-central-1:111111111111:connection/x",
    FullRepositoryName: "example-org/example-api", ProviderType: "GitHub", ...extra,
});
const action = (stageName, actionName, category, status, lastUpdate, outputVariables = {}) => ({
    stageName, actionName, status, startTime: at(0), lastUpdateTime: lastUpdate,
    input: { actionTypeId: { category, owner: "AWS", provider: "x", version: "1" } },
    output: { outputVariables },
});
// Newest first, like the real API.
const actions = ({ version, source = sourceVariables() } = {}) => [
    action("Deploy", "Deploy", "Deploy", "Succeeded", at(5)),
    action("Build", "Build", "Build", "Succeeded", at(4), version ? { META_VERSION: version } : {}),
    action("Source", "Source", "Source", "Succeeded", at(1), source),
];
const summaries = () => [
    { pipelineExecutionId: EXECUTION, status: "Succeeded", startTime: at(0), lastUpdateTime: at(5, 2), sourceRevisions: [{ actionName: "Source", revisionId: SHA }] },
    { pipelineExecutionId: "older-failed", status: "Failed", startTime: at(-20), lastUpdateTime: at(-15), sourceRevisions: [{ actionName: "Source", revisionId: "f".repeat(40) }] },
    { pipelineExecutionId: "older-ok", status: "Succeeded", startTime: at(-40), lastUpdateTime: at(-35), sourceRevisions: [{ actionName: "Source", revisionId: PREVIOUS_SHA }] },
];
const TAGS = [{ key: "Environment", value: "production" }, { key: "ReleaseType", value: "backend" }];

// Fake `(operation, input)` AWS clients over recorded-shape fixtures.
const fakes = ({ actionPages = [actions({ version: "2026.12.16" })], executions = summaries(), tags = TAGS, parameters = {} } = {}) => {
    const calls = [];
    const codepipeline = async (operation, input) => {
        calls.push([operation, input]);
        if (operation === "ListActionExecutions") {
            const page = Number(input.nextToken ?? 0);
            return { actionExecutionDetails: actionPages[page], nextToken: page + 1 < actionPages.length ? String(page + 1) : undefined };
        }
        if (operation === "ListPipelineExecutions") {
            return { pipelineExecutionSummaries: executions };
        }
        return { tags };
    };
    const ssm = async (operation, input) => {
        calls.push([operation, input]);
        return { Parameter: { Value: parameters[input.Name] } };
    };
    return { codepipeline, ssm, calls };
};

// Runs events through the handler and the real renderer against a mock Telegram; records every request.
const run = async ({ events, env = ENV, aws = fakes(), reply } = {}) => {
    const requests = [];
    const { warnings, restore } = captureWarnings();
    let caught;
    try {
        await withMockServer((req, res) => {
            let body = "";
            req.on("data", (chunk) => { body += chunk; });
            req.on("end", () => {
                requests.push({ url: req.url, body: JSON.parse(body) });
                const answer = reply?.();
                if (answer?.drop) {
                    req.socket.destroy();
                    return;
                }
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ ok: true, result: { message_id: 42 } }));
            });
        }, async (baseUrl) => {
            const handler = createHandler({
                ...aws, env,
                send: (deployment, options) => sendDeployNoticeWith(deployment, options, { telegramApiBaseUrl: baseUrl, sleep: async () => {} }),
            });
            try {
                for (const e of events) {
                    await handler(e);
                }
            } catch (error) {
                caught = error;
            }
        });
    } finally {
        restore();
    }
    return { requests, warnings, caught, calls: aws.calls, texts: requests.map((r) => r.body.text) };
};

const SUCCESS_TEXT = [
    "✅ <b>example-api</b> <code>2026.12.16</code>",
    "<blockquote expandable>fix: guard callback</blockquote>",
    `<code>main</code> · <a href="${REPO}/commit/${SHA}">a1b2c3d</a> · 👤 #example_developer`,
    "#example_org · #example_api\n#success · #backend · #production",
    `AWS <a href="${RUN_URL}">CodePipeline</a> (5m 2s) · <a href="${REPO}/compare/${PREVIOUS_SHA}...${SHA}">Diff</a>`,
].join("\n\n");

const retriedBuild = [
    action("Deploy", "Deploy", "Deploy", "Abandoned", at(9)),
    action("Build", "Build", "Build", "Failed", at(8)),
    action("Build", "Build", "Build", "Failed", at(4)),
    action("Source", "Source", "Source", "Succeeded", at(1), sourceVariables()),
];

// A run that fails at the source action has no source output variables.
const sourceFailed = [action("Source", "Source", "Source", "Failed", at(1))];

const FAILED_TEXT = [
    "🛑 <b>example-api</b> <code>main</code>",
    "Failed at <b>Build / Build</b>",
    "<blockquote expandable>fix: guard callback</blockquote>",
    `<code>main</code> · <a href="${REPO}/commit/${SHA}">a1b2c3d</a> · 👤 #example_developer`,
    "#example_org · #example_api\n#failed · #backend · #production",
    `AWS <a href="${RUN_URL}">CodePipeline</a> (5m 2s) · <a href="${REPO}/compare/${PREVIOUS_SHA}...${SHA}">Diff</a>`,
].join("\n\n");

const textCases = [
    { name: "success with a previous commit and a duration", events: [event("SUCCEEDED")], expected: SUCCESS_TEXT },
    {
        name: "failed with a retried action names the latest failed step once",
        events: [event("FAILED")], aws: fakes({ actionPages: [retriedBuild] }), expected: FAILED_TEXT,
    },
    {
        name: "cancelled from CANCELED",
        events: [event("CANCELED")], expected: SUCCESS_TEXT.replace("✅", "⏹️").replace("#success", "#cancelled"),
    },
    {
        name: "cancelled from STOPPED",
        events: [event("STOPPED")], expected: SUCCESS_TEXT.replace("✅", "⏹️").replace("#success", "#cancelled"),
    },
    {
        name: "superseded", events: [event("SUPERSEDED")], expected: SUCCESS_TEXT.replace("✅", "⏭️").replace("#success", "#superseded"),
    },
    {
        name: "no META_VERSION falls back to the branch in the header",
        events: [event("SUCCEEDED")], aws: fakes({ actionPages: [actions()] }), expected: SUCCESS_TEXT.replace("<code>2026.12.16</code>", "<code>main</code>"),
    },
    {
        name: "missing tags leave the environment and release type unset",
        events: [event("SUCCEEDED")], aws: fakes({ tags: [] }),
        expected: SUCCESS_TEXT.replace("#success · #backend · #production", "#success"),
    },
    {
        name: "custom tag names",
        events: [event("SUCCEEDED")], env: { ...ENV, RELEASE_ENVIRONMENT_TAG: "Stage", RELEASE_TYPE_TAG: "Kind" },
        aws: fakes({ tags: [{ key: "Stage", value: "test" }, { key: "Kind", value: "web" }, ...TAGS] }),
        expected: SUCCESS_TEXT.replace("✅", "✅🧪").replace("#success · #backend · #production", "#success · #web · #test"),
    },
    {
        name: "a ReleaseProject tag names the project; links and the organization keep the repository",
        events: [event("SUCCEEDED")], aws: fakes({ tags: [...TAGS, { key: "ReleaseProject", value: "example-api-worker" }] }),
        expected: SUCCESS_TEXT.replace("<b>example-api</b>", "<b>example-api-worker</b>").replace("#example_api\n", "#example_api_worker\n"),
    },
    {
        name: "RELEASE_PROJECT_TAG sets the project tag name",
        events: [event("SUCCEEDED")], env: { ...ENV, RELEASE_PROJECT_TAG: "Name" },
        aws: fakes({ tags: [...TAGS, { key: "ReleaseProject", value: "ignored" }, { key: "Name", value: "example-api-worker" }] }),
        expected: SUCCESS_TEXT.replace("<b>example-api</b>", "<b>example-api-worker</b>").replace("#example_api\n", "#example_api_worker\n"),
    },
    {
        name: "a whitespace-only ReleaseProject tag falls back to the repository name",
        events: [event("SUCCEEDED")], aws: fakes({ tags: [...TAGS, { key: "ReleaseProject", value: "  " }] }), expected: SUCCESS_TEXT,
    },
    {
        name: "RELEASE_ORGANIZATION overrides the organization hashtag",
        events: [event("SUCCEEDED")], env: { ...ENV, RELEASE_ORGANIZATION: "example-group" },
        expected: SUCCESS_TEXT.replace("#example_org ·", "#example_group ·"),
    },
    {
        name: "a ReleaseOrganization tag names the organization when the source action has no output",
        events: [event("FAILED")], aws: fakes({ actionPages: [sourceFailed], tags: [...TAGS, { key: "ReleaseOrganization", value: "example-group" }, { key: "ReleaseProject", value: "example-api" }] }),
        expected: [
            "🛑 <b>example-api</b>",
            "Failed at <b>Source / Source</b>",
            "#example_group · #example_api\n#failed · #backend · #production",
            `AWS <a href="${RUN_URL}">CodePipeline</a> (5m 2s)`,
        ].join("\n\n"),
    },
    {
        name: "a whitespace-only ReleaseOrganization tag falls back to the repository owner",
        events: [event("SUCCEEDED")], aws: fakes({ tags: [...TAGS, { key: "ReleaseOrganization", value: " " }] }), expected: SUCCESS_TEXT,
    },
    {
        name: "a ReleaseOrganization tag names the organization; links keep the repository",
        events: [event("SUCCEEDED")], aws: fakes({ tags: [...TAGS, { key: "ReleaseOrganization", value: "example-group" }] }),
        expected: SUCCESS_TEXT.replace("#example_org ·", "#example_group ·"),
    },
    {
        name: "RELEASE_ORGANIZATION_TAG sets the organization tag name",
        events: [event("SUCCEEDED")], env: { ...ENV, RELEASE_ORGANIZATION_TAG: "Team" },
        aws: fakes({ tags: [...TAGS, { key: "ReleaseOrganization", value: "ignored" }, { key: "Team", value: "example-group" }] }),
        expected: SUCCESS_TEXT.replace("#example_org ·", "#example_group ·"),
    },
    {
        name: "RELEASE_ORGANIZATION wins over the ReleaseOrganization tag",
        events: [event("SUCCEEDED")], env: { ...ENV, RELEASE_ORGANIZATION: "example-group" },
        aws: fakes({ tags: [...TAGS, { key: "ReleaseOrganization", value: "ignored" }] }),
        expected: SUCCESS_TEXT.replace("#example_org ·", "#example_group ·"),
    },
    {
        name: "a non-GitHub provider has no commit link and no Diff",
        events: [event("SUCCEEDED")], aws: fakes({ actionPages: [actions({ version: "2026.12.16", source: sourceVariables({ ProviderType: "Bitbucket" }) })] }),
        expected: SUCCESS_TEXT.replace(`<a href="${REPO}/commit/${SHA}">a1b2c3d</a> · `, "").replace(` · <a href="${REPO}/compare/${PREVIOUS_SHA}...${SHA}">Diff</a>`, ""),
    },
    {
        name: "no earlier successful execution has no Diff",
        events: [event("SUCCEEDED")], aws: fakes({ executions: summaries().slice(0, 2) }),
        expected: SUCCESS_TEXT.replace(` · <a href="${REPO}/compare/${PREVIOUS_SHA}...${SHA}">Diff</a>`, ""),
    },
    {
        name: "GITHUB_SERVER_URL sets the base of the links",
        events: [event("SUCCEEDED")], env: { ...ENV, GITHUB_SERVER_URL: "https://github.example.com/" },
        expected: SUCCESS_TEXT.replaceAll(REPO, "https://github.example.com/example-org/example-api"),
    },
    {
        name: "action executions are read across pages",
        events: [event("SUCCEEDED")], aws: fakes({ actionPages: [actions({ version: "2026.12.16" }).slice(0, 1), actions().slice(1)] }),
        expected: SUCCESS_TEXT.replace("<code>2026.12.16</code>", "<code>main</code>"),
    },
];
for (const { name, events, env, aws, expected } of textCases) {
    test(`handler renders: ${name}`, async () => {
        const { texts, caught, requests } = await run({ events, env, aws });
        assert.equal(caught, undefined);
        assert.equal(texts.length, 1);
        assert.equal(texts[0], expected);
        assert.equal(requests[0].url, `/bot${FAKE_BOT_TOKEN}/sendMessage`);
        assert.equal(requests[0].body.chat_id, "-100123456");
    });
}

for (const state of ["STARTED", "STOPPING", "RESUMED", "CANCELLING", undefined]) {
    test(`the ${state} state makes no AWS or Telegram call`, async () => {
        const aws = fakes();
        const { requests, calls, caught } = await run({ events: [event(state)], aws });
        assert.equal(caught, undefined);
        assert.deepEqual([requests.length, calls.length], [0, 0]);
    });
}

test("the AWS calls ask for the execution, the first executions page and the pipeline tags", async () => {
    const { calls } = await run({ events: [event("SUCCEEDED")] });
    assert.deepEqual(calls, [
        ["ListActionExecutions", { pipelineName: PIPELINE, filter: { pipelineExecutionId: EXECUTION }, nextToken: undefined }],
        ["ListPipelineExecutions", { pipelineName: PIPELINE }],
        ["ListTagsForResource", { resourceArn: `arn:aws:codepipeline:eu-central-1:111111111111:${PIPELINE}` }],
    ]);
});

test("an invalid Environment tag throws, names the tag and sends nothing", async () => {
    const { caught, requests } = await run({ events: [event("SUCCEEDED")], aws: fakes({ tags: [{ key: "Environment", value: "prod" }] }) });
    assert.match(caught?.message, /^Pipeline tag "Environment": Invalid environment "prod"/);
    assert.equal(requests.length, 0);
});

test("an invalid ReleaseType tag throws and names the tag", async () => {
    const { caught } = await run({ events: [event("SUCCEEDED")], aws: fakes({ tags: [{ key: "ReleaseType", value: "api" }] }) });
    assert.match(caught?.message, /^Pipeline tag "ReleaseType": /);
});

test("Parameter Store settings are read once across two events, with decryption", async () => {
    const aws = fakes({ parameters: { "/example/bot-key": FAKE_BOT_TOKEN, "/example/chat": "-100123456" } });
    const env = { TELEGRAM_BOT_API_KEY_PARAMETER: "/example/bot-key", TELEGRAM_CHAT_ID_PARAMETER: "/example/chat" };
    const { requests, calls, caught } = await run({ events: [event("SUCCEEDED"), event("SUCCEEDED")], env, aws });
    assert.equal(caught, undefined);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].url, `/bot${FAKE_BOT_TOKEN}/sendMessage`);
    assert.deepEqual(calls.filter(([operation]) => operation === "GetParameter"), [
        ["GetParameter", { Name: "/example/bot-key", WithDecryption: true }],
        ["GetParameter", { Name: "/example/chat", WithDecryption: true }],
    ]);
});

test("a setting given both ways throws before any AWS call", async () => {
    const aws = fakes();
    const { caught, calls, requests } = await run({ events: [event("SUCCEEDED")], env: { ...ENV, TELEGRAM_CHAT_ID_PARAMETER: "/example/chat" }, aws });
    assert.equal(caught?.message, "Error: Set either TELEGRAM_CHAT_ID or TELEGRAM_CHAT_ID_PARAMETER, not both");
    assert.deepEqual([calls.length, requests.length], [0, 0]);
});

test("a missing bot key throws before any CodePipeline call", async () => {
    const { caught, calls } = await run({ events: [event("SUCCEEDED")], env: { TELEGRAM_CHAT_ID: "-1" } });
    assert.equal(caught?.message, "Missing required setting TELEGRAM_BOT_API_KEY or TELEGRAM_BOT_API_KEY_PARAMETER");
    assert.equal(calls.length, 0);
});

test("the thread map, thread ID and silent mode settings route the notice", async () => {
    const { requests } = await run({ events: [event("SUCCEEDED")], env: { ...ENV, TELEGRAM_THREAD_MAP: "type.backend:12 default:3", TELEGRAM_SILENT: "always" } });
    assert.equal(requests[0].body.message_thread_id, 12);
    assert.equal(requests[0].body.disable_notification, true);
});

test("a transient Telegram failure is logged without the key and not thrown", async () => {
    const aws = fakes({ parameters: { "/example/bot-key": FAKE_BOT_TOKEN } });
    const env = { TELEGRAM_BOT_API_KEY_PARAMETER: "/example/bot-key", TELEGRAM_CHAT_ID: "-100123456" };
    const { caught, warnings, requests } = await run({ events: [event("SUCCEEDED")], env, aws, reply: () => ({ drop: true }) });
    assert.equal(caught, undefined);
    assert.equal(requests.length, 3);
    assert.ok(warnings.some((line) => line.startsWith("Telegram notice not delivered: ")));
    assertNoSecrets(warnings.join("\n"));
});

test("a non-transient Telegram error throws without the key", async () => {
    const send = async () => { throw new Error("Telegram sendMessage failed: chat not found"); };
    const handler = createHandler({ ...fakes(), env: ENV, send });
    await assert.rejects(handler(event("SUCCEEDED")), /chat not found/);
});

test("an AWS API error throws and sends nothing", async () => {
    const aws = fakes();
    aws.codepipeline = async () => { throw new Error("AccessDeniedException"); };
    const { caught, requests } = await run({ events: [event("SUCCEEDED")], aws });
    assert.equal(caught?.message, "AccessDeniedException");
    assert.equal(requests.length, 0);
});

test("the handler never requests a GitHub URL", async () => {
    const urls = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        urls.push(String(url));
        return original(url, init);
    };
    try {
        for (const state of ["SUCCEEDED", "FAILED", "CANCELED", "SUPERSEDED"]) {
            await run({ events: [event(state)] });
        }
    } finally {
        globalThis.fetch = original;
    }
    assert.ok(urls.length > 0);
    assert.ok(urls.every((url) => url.startsWith("http://127.0.0.1:")), urls.join("\n"));
});
