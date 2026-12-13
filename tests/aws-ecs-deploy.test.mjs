import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../aws/ecs/deploy.mjs");
const IMAGE = "123456789012.dkr.ecr.eu-central-1.amazonaws.com/example:99";
const TARGET_ENV = {
    AWS_DEFAULT_REGION: "eu-central-1",
    ECS_TASK_FAMILY: "example",
    ECS_CLUSTER: "example-cluster",
    ECS_SERVICE_NAME: "example-svc",
};
const CONTAINERS = [{ name: "app", image: "app:1" }, { name: "web", image: "web:1" }];

// Runs deploy.mjs with a stub `aws` that logs its argv and keeps a copy of the --cli-input-json file.
function deploy({ args = [], env = TARGET_ENV, imageDefinitions = [{ name: "app", imageUri: IMAGE }], containers = CONTAINERS, registerFails = false } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-ecs-"));
    const file = (name) => path.join(dir, name);
    try {
        fs.mkdirSync(file("bin"));
        fs.mkdirSync(file("tmp"));
        const taskDefinitionArn = "arn:aws:ecs:eu-central-1:123456789012:task-definition/example:1";
        fs.writeFileSync(file("task-definition.json"), JSON.stringify({ taskDefinition: {
            taskDefinitionArn, family: "example", revision: 1, status: "ACTIVE", requiresAttributes: [], compatibilities: ["FARGATE"],
            registeredAt: "2026-01-01T00:00:00Z", registeredBy: "arn:aws:iam::123456789012:root", deregisteredAt: "2026-01-02T00:00:00Z",
            deleteRequestedAt: "2026-01-03T00:00:00Z", containerDefinitions: containers,
        } }));
        if (imageDefinitions) {
            fs.writeFileSync(file("imagedefinitions.json"), JSON.stringify(imageDefinitions));
        }
        fs.writeFileSync(file("bin/aws"), `#!/bin/sh
printf '%s\\n' "$*" >> "${file("calls.log")}"
case "$2" in
describe-task-definition) cat "${file("task-definition.json")}" ;;
register-task-definition)
  for arg; do case "$arg" in file://*) input="\${arg#file://}" ;; esac; done
  cp "$input" "${file("registered.json")}"
  ls -l "$input" | cut -c1-10 > "${file("input-mode")}"
  ${registerFails ? "echo 'An error occurred when calling RegisterTaskDefinition' >&2; exit 255" : "echo '{\"taskDefinition\":{\"revision\":2}}'"} ;;
update-service) echo '{"service":{"serviceName":"example-svc"}}' ;;
esac
`, { mode: 0o755 });

        const result = spawnSync(SCRIPT, args, {
            cwd: dir,
            encoding: "utf8",
            env: { PATH: `${file("bin")}:${process.env.PATH}`, TMPDIR: file("tmp"), ...env },
        });
        const read = (name) => (fs.existsSync(file(name)) ? fs.readFileSync(file(name), "utf8") : "");
        return {
            result,
            calls: read("calls.log").split("\n").filter(Boolean),
            registered: read("registered.json"),
            inputMode: read("input-mode").trim(),
            tmpLeft: fs.readdirSync(file("tmp")),
        };
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

test("aws-ecs-deploy with no flags deploys imagedefinitions.json to the container of that name, else the first", () => {
    for (const [name, expectedImages] of [["web", ["app:1", IMAGE]], ["nginx", [IMAGE, "web:1"]]]) {
        const { result, calls, registered } = deploy({ imageDefinitions: [{ name, imageUri: IMAGE }] });

        assert.equal(result.status, 0, `stderr: ${result.stderr}`);
        assert.equal(calls.length, 3);
        assert.equal(calls[0], "ecs describe-task-definition --task-definition example --region eu-central-1");
        assert.match(calls[1], /^ecs register-task-definition --cli-input-json file:\/\/\S+ --region eu-central-1$/);
        assert.equal(calls[2], "ecs update-service --cluster example-cluster --service example-svc --task-definition example:2 --region eu-central-1");
        assert.equal(result.stdout, "Updating ECS service example-svc in cluster example-cluster to example:2\n"
            + "{\"service\":{\"serviceName\":\"example-svc\"}}\n");
        assert.deepEqual(JSON.parse(registered), {
            family: "example",
            containerDefinitions: CONTAINERS.map((c, i) => ({ ...c, image: expectedImages[i] })),
        }, `entry "${name}"`);
    }
});

test("aws-ecs-deploy --image sets the first container without imagedefinitions.json", () => {
    const { result, registered } = deploy({ args: [`--image=${IMAGE}`], imageDefinitions: null });

    assert.equal(result.status, 0, `stderr: ${result.stderr}`);
    assert.deepEqual(JSON.parse(registered).containerDefinitions.map((c) => c.image), [IMAGE, "web:1"]);
});

test("aws-ecs-deploy takes flags over env and falls back from AWS_DEFAULT_REGION to AWS_REGION", () => {
    const { AWS_DEFAULT_REGION, ...noRegion } = TARGET_ENV;
    const cases = [
        {
            args: ["--cluster", "c2", "--task-family", "f2", "--service=s2", "--region", "us-east-1"],
            env: { ...TARGET_ENV, AWS_REGION: "us-west-2" },
            update: "ecs update-service --cluster c2 --service s2 --task-definition f2:2 --region us-east-1",
        },
        {
            env: { ...noRegion, AWS_REGION: "us-west-2" },
            update: "ecs update-service --cluster example-cluster --service example-svc --task-definition example:2 --region us-west-2",
        },
        {
            env: noRegion,
            update: "ecs update-service --cluster example-cluster --service example-svc --task-definition example:2",
        },
    ];
    for (const { args, env, update } of cases) {
        const { result, calls } = deploy({ args, env });

        assert.equal(result.status, 0, `stderr: ${result.stderr}`);
        assert.equal(calls[2], update);
        const region = update.match(/--region \S+$/)?.[0];
        assert.ok(calls.every((call) => (region ? call.endsWith(region) : !call.includes("--region"))), calls.join("\n"));
    }
});

test("aws-ecs-deploy validates its input before calling aws", () => {
    const { ECS_CLUSTER, ...noCluster } = TARGET_ENV;
    const cases = [
        { env: noCluster, status: 1, stderr: /Missing required option: --cluster \(ECS_CLUSTER\)/ },
        { args: ["--service", ""], status: 1, stderr: /--service needs a non-empty value/ },
        { args: ["--bogus"], status: 1, stderr: /Unknown option '--bogus'/ },
        { args: ["--help"], status: 0, stdout: /^Usage: aws-ecs-deploy/ },
    ];
    for (const { args, env, status, stdout, stderr } of cases) {
        const { result, calls } = deploy({ args, env });

        assert.equal(result.status, status, `stderr: ${result.stderr}`);
        assert.match(stdout ? result.stdout : result.stderr, stdout ?? stderr);
        assert.deepEqual(calls, []);
    }
});

test("aws-ecs-deploy passes the task definition in a 0600 temp file and removes it on success and on failure", () => {
    const secret = "SUPER_SECRET_ECS_DB_PASSWORD";
    const containers = [{ name: "app", image: "app:1", environment: [{ name: "DB_PASSWORD", value: secret }] }];
    for (const registerFails of [false, true]) {
        const { result, calls, registered, inputMode, tmpLeft } = deploy({ containers, registerFails });

        assert.equal(result.status, registerFails ? 255 : 0, `stderr: ${result.stderr}`);
        assert.ok(registered.includes(secret), "task definition not passed through the file");
        assert.equal(inputMode, "-rw-------");
        assert.deepEqual(tmpLeft, []);
        for (const output of [result.stdout, result.stderr, calls.join("\n")]) {
            assert.ok(!output.includes(secret), `Secret leaked: ${output}`);
        }
    }
});
