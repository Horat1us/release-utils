import test from "node:test";
import assert from "node:assert/strict";
import { createHandler } from "../aws/ecr/protect-images.mjs";

const registry = "123456789012.dkr.ecr.eu-central-1.amazonaws.com/";
const arn = name => "arn:aws:ecs:eu-central-1:123456789012:service/example/" + name;
const event = {
    source: "aws.ecs", "detail-type": "ECS Deployment State Change", resources: [arn("api")],
    region: "us-east-1", account: "999999999999",
};
const container = (imageDigest, repo = "app") => ({ image: registry + repo + ":stable", imageDigest });
const active = (taskDefinition, createdAt = 1, status = "ACTIVE") => ({ taskDefinition, status, createdAt });
const release = (id, digest, time, options = {}) => ({
    targetServiceRevisionArn: id, createdAt: time, finishedAt: time, status: "SUCCESSFUL",
    revision: { serviceRevisionArn: id, taskDefinition: id, containerImages: [container(digest)] },
    ...options,
});

function setup(t, count = 3) {
    const calls = [], writes = [], logs = [], warnings = [];
    t.mock.method(console, "log", (...args) => logs.push(args));
    t.mock.method(console, "warn", (...args) => warnings.push(args));
    const env = { PROTECTED_IMAGES: String(count) };
    const tags = new Map();
    const key = i => "app/" + (env.PROTECTED_IMAGE_TAG ?? "ProtectedImage") + "-api-" + (i + 1);
    const values = () => Array.from({ length: count }, (_, i) => tags.get(key(i)));
    const s = {
        calls, writes, logs, warnings, env, tags, values,
        seed: digests => digests.forEach((digest, i) => tags.set(key(i), digest)),
        active: [active("current", 1, "PRIMARY")],
        history: [release("current", "A", 10)],
        definitions: [], failures: [], pages: [[arn("api")]],
    };
    async function ecs(op, input, region) {
        calls.push({ op, input, region });
        const i = Number(input.nextToken ?? 0);
        switch (op) {
            case "ListServices":
                return { serviceArns: s.pages[i], nextToken: s.pages[i + 1] && String(i + 1) };
            case "DescribeServices":
                return {
                    failures: s.failures,
                    services: input.services.filter(a => !s.failures.some(f => f.arn === a))
                        .map(serviceArn => ({ serviceArn, deployments: s.active, status: s.status })),
                };
            case "ListServiceDeployments":
                return {
                    serviceDeployments: s.history.slice(i, i + input.maxResults).map(({ revision, ...rest }) => rest),
                    nextToken: s.history.length > i + input.maxResults ? String(i + input.maxResults) : undefined,
                };
            case "DescribeServiceRevisions":
                return { serviceRevisions: s.history.filter(r => input.serviceRevisionArns.includes(r.targetServiceRevisionArn))
                    .map(r => r.revision).reverse() };
            case "DescribeTaskDefinition":
                return { taskDefinition: { containerDefinitions: s.definitions, family: "private-value" } };
            default: throw new Error(op);
        }
    }
    async function ecr(op, input, region) {
        calls.push({ op, input, region });
        const { repositoryName, imageDigest, imageTag } = input;
        if (op === "PutImage") {
            assert.equal(input.imageManifest, "manifest-" + imageDigest);
            assert.equal(input.imageManifestMediaType, "application/example");
            s.beforeWrite?.(input);
            tags.set(repositoryName + "/" + imageTag, imageDigest);
            writes.push({ ...input, after: values() });
            return {};
        }
        assert.equal(op, "BatchGetImage");
        const images = [], failures = [];
        for (const id of input.imageIds) {
            const digest = id.imageDigest ?? (id.imageTag === "stable" ? "moved" : tags.get(repositoryName + "/" + id.imageTag));
            const failureCode = s.failure?.(id);
            if (!digest || failureCode) {
                failures.push({ imageId: id, failureCode: failureCode || "ImageNotFound" });
            } else {
                images.push({
                    imageId: { ...id, imageDigest: digest }, imageManifest: "manifest-" + digest,
                    imageManifestMediaType: "application/example",
                });
            }
        }
        return { images, failures };
    }
    s.run = (input = event) => createHandler({ ecs, ecr, env })(input);
    return s;
}

test("primary, active by creation time, then successful by finish time, using recorded digests", async t => {
    const s = setup(t, 5);
    s.active.unshift(active("old", 4), active("recent", 5));
    s.history = [
        release("first", "D", 1, { finishedAt: 8 }), release("old", "C", 4),
        release("failed", "F", 9, { status: "STOPPED" }), release("second", "E", 2),
        release("recent", "B", 5), release("current", "A", 10, { status: "IN_PROGRESS" }),
    ];
    await s.run();
    assert.deepEqual(s.values(), ["A", "B", "C", "D", "E"]);
    assert.ok(s.calls.every(call => call.region === "eu-central-1"));
    assert.ok(s.writes.every(write => write.registryId === "123456789012"));
    assert.equal(s.logs.length, 6);
});

test("newest matching revision wins, repeated digests count once, spare slots repeat primary", async t => {
    const s = setup(t, 4);
    s.history.unshift(release("older", "B", 1), release("restart", "A", 2));
    s.history[0].revision.taskDefinition = "current";
    await s.run();
    assert.deepEqual(s.values(), ["A", "B", "A", "A"]);
    await s.run();
    assert.equal(s.writes.length, 4);
});

test("fallback reads only local image references and keeps task definition details out of logs", async t => {
    const s = setup(t, 2);
    s.history = [];
    s.definitions = [
        { image: registry + "app:v1@sha256:abc", environment: [{ value: "private-value" }] },
        { image: registry + "app:stable", secrets: ["private-value"] },
        { image: registry.replace("123", "456") + "other:stable" },
        { image: registry.replace("eu-central-1", "us-east-1") + "other:stable" },
        { image: "example.org/other:stable" },
    ];
    assert.equal(await s.run(), undefined);
    assert.deepEqual(s.values(), ["sha256:abc", "moved"]);
    assert.equal(s.writes.length, 2);
    assert.doesNotMatch(JSON.stringify([s.logs, s.warnings]), /private-value/);
});

test("scheduled pages and batches give each service separate tags in a shared repository", async t => {
    const s = setup(t, 2);
    s.env.PROTECTED_IMAGE_TAG = "Keep";
    s.pages = [Array.from({ length: 11 }, (_, i) => arn("worker" + i)), [arn("api")]];
    await s.run({ clusters: ["example"] });
    assert.deepEqual(s.calls.filter(c => c.op === "DescribeServices").map(c => c.input.services.length), [10, 1, 1]);
    assert.equal(s.tags.size, 24);
    assert.equal(s.tags.get("app/Keep-worker10-2"), "A");
    assert.equal(s.tags.get("app/Keep-api-1"), "A");
});

test("reads three deployment pages and describes at most twenty revisions per call", async t => {
    const s = setup(t);
    s.history.push(...Array.from({ length: 65 }, (_, i) => release("r" + i, "B" + i, i + 20)));
    await s.run();
    assert.deepEqual(s.values(), ["A", "B58", "B57"]);
    assert.deepEqual(s.calls.filter(c => c.op === "DescribeServiceRevisions").map(c => c.input.serviceRevisionArns.length), [20, 20, 20]);
});

for (const code of ["ImageNotFound", "KmsError"]) {
    test("active " + code + " blocks that repository and aggregates errors across services", async t => {
        const s = setup(t);
        s.pages = [[arn("api"), arn("worker")]];
        s.history[0].revision.containerImages.push(container("B", "sidecar"));
        s.failure = id => id.imageDigest === "A" && code;
        await assert.rejects(s.run({ clusters: ["example"] }), /api\/app.*\nworker\/app/);
        assert.equal(s.writes.length, 6);
        assert.ok(s.writes.every(w => w.repositoryName === "sidecar"));
    });
}

test("missing history warns and backfills, other errors block writes", async t => {
    const s = setup(t, 2);
    s.history.push(release("previous", "B", 2), release("old", "C", 1));
    s.failure = id => id.imageDigest === "B" && "ImageNotFound";
    await s.run();
    assert.deepEqual(s.values(), ["A", "C"]);
    assert.equal(s.warnings.length, 1);
    s.tags.clear();
    s.failure = id => id.imageDigest === "B" && "KmsError";
    await assert.rejects(s.run(), /KmsError/);
    assert.equal(s.tags.size, 0);
});

test("a tag lookup failure stops writes", async t => {
    const s = setup(t);
    s.failure = id => id.imageTag && "KmsError";
    await assert.rejects(s.run(), /KmsError/);
    assert.equal(s.writes.length, 0);
});

test("never truncate active images", async t => {
    const s = setup(t, 2);
    s.history[0].revision.containerImages.push(container("B"), container("C"));
    await assert.rejects(s.run(), /More than 2/);
    assert.equal(s.writes.length, 0);
});

test("each step of an interrupted shift protects both retained digests and retry converges", async t => {
    const s = setup(t);
    s.seed(["A", "B", "C"]);
    s.history = [release("current", "D", 3), release("prev", "A", 2), release("older", "B", 1)];
    s.beforeWrite = () => { if (s.writes.length === 1) throw new Error("interrupted"); };
    await assert.rejects(s.run(), /interrupted/);
    assert.deepEqual(s.values(), ["A", "B", "B"]);
    delete s.beforeWrite;
    await s.run();
    assert.deepEqual(s.writes.map(w => w.after), [["A", "B", "B"], ["A", "A", "B"], ["D", "A", "B"]]);
});

test("a swap stays protected in its existing order", async t => {
    const s = setup(t, 2);
    s.seed(["B", "A"]);
    s.history.push(release("previous", "B", 1));
    await s.run();
    assert.equal(s.writes.length, 0);
});

test("immutable tags identify the repository, idempotent writes succeed", async t => {
    const s = setup(t);
    s.beforeWrite = () => { throw Object.assign(new Error(), { name: "ImageTagAlreadyExistsException" }); };
    await assert.rejects(s.run(), /app: .*does not allow moving/);
    s.beforeWrite = () => { throw Object.assign(new Error(), { name: "ImageAlreadyExistsException" }); };
    await s.run();
});

test("missing and inactive services are skipped, other failures surface", async t => {
    const s = setup(t);
    s.status = "INACTIVE";
    await s.run();
    s.failures = [{ arn: arn("api"), reason: "MISSING" }];
    await s.run();
    s.failures[0].reason = "DENIED";
    await assert.rejects(s.run(), /DENIED/);
    assert.equal(s.logs.length, 2);
    assert.equal(s.calls.length, 3);
});

test("events and settings fail before any AWS call", async t => {
    const s = setup(t);
    for (const input of [{}, { clusters: [] }, { clusters: [null] }]) {
        await assert.rejects(s.run(input), /Unsupported event/);
    }
    await assert.rejects(s.run({ ...event, resources: [arn("api").replace("example/", "")] }), /long ECS/);
    for (const value of [undefined, "", "1", "21", "2.5", "2x"]) {
        s.env.PROTECTED_IMAGES = value;
        await assert.rejects(s.run(), /PROTECTED_IMAGES/);
    }
    s.env.PROTECTED_IMAGES = "20";
    for (const value of ["", "-bad", "bad/tag", "x".repeat(128)]) {
        s.env.PROTECTED_IMAGE_TAG = value;
        await assert.rejects(s.run(), /PROTECTED_IMAGE_TAG/);
    }
    assert.equal(s.calls.length, 0);
});

test("oversized service tags fail without writes", async t => {
    const s = setup(t);
    await assert.rejects(s.run({ ...event, resources: [arn("x".repeat(120))] }), /128/);
    assert.equal(s.writes.length, 0);
});

test("schedule validates every cluster before scanning and honors cluster ARN regions", async t => {
    const s = setup(t);
    await assert.rejects(s.run({ clusters: ["example", "bad/name"] }), /Unsupported event/);
    assert.equal(s.calls.length, 0);
    await s.run({ clusters: ["arn:aws:ecs:eu-central-1:123456789012:cluster/example"] });
    assert.ok(s.calls.every(call => call.region === "eu-central-1"));
});
