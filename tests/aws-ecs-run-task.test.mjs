import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../aws/ecs/run-task.mjs");
const IMAGE = "123456789012.dkr.ecr.eu-central-1.amazonaws.com/example:99";
const SECRET = "SUPER_SECRET_ECS_DB_PASSWORD";
const TASK_ARN = "arn:aws:ecs:eu-central-1:123456789012:task/example-cluster/0123abcd";
const ENV = { AWS_DEFAULT_REGION: "eu-central-1", ECS_TASK_FAMILY: "example-migrate", ECS_CLUSTER: "example-cluster" };
const CONTAINERS = [
    {
        name: "app", image: "app:1", environment: [{ name: "DB_PASSWORD", value: SECRET }],
        logConfiguration: { logDriver: "awslogs", options: { "awslogs-group": "/ecs/example", "awslogs-region": "eu-central-1", "awslogs-stream-prefix": "ecs" } },
    },
    { name: "log-router", image: "router:1", essential: false },
];
const NETWORK = { awsvpcConfiguration: { subnets: ["subnet-1"], securityGroups: ["sg-1"], assignPublicIp: "DISABLED" } };
const SERVICES = { services: [{ serviceName: "example-svc", networkConfiguration: NETWORK, launchType: "FARGATE", platformVersion: "LATEST", capacityProviderStrategy: [] }], failures: [] };
const MIGRATE = ["php", "yii", "migrate", "--interactive=0"];

// Runs run-task.mjs with a stub `aws` that logs its argv, keeps the --cli-input-json files and answers from fixtures.
function runTask({
    args = [], env = ENV, containers = CONTAINERS, services = SERVICES,
    run = { tasks: [{ taskArn: TASK_ARN }], failures: [] },
    task = { taskArn: TASK_ARN, lastStatus: "STOPPED", containers: [{ name: "app", exitCode: 0 }] },
} = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-run-task-"));
    const file = (name) => path.join(dir, name);
    try {
        fs.mkdirSync(file("bin"));
        fs.mkdirSync(file("tmp"));
        fs.writeFileSync(file("imagedefinitions.json"), JSON.stringify([{ name: "app", imageUri: IMAGE }]));
        fs.writeFileSync(file("task-definition.json"), JSON.stringify({ taskDefinition: {
            taskDefinitionArn: "arn:aws:ecs:eu-central-1:123456789012:task-definition/example-migrate:1",
            family: "example-migrate", revision: 1, status: "ACTIVE", containerDefinitions: containers,
        } }));
        fs.writeFileSync(file("services.json"), JSON.stringify(services));
        fs.writeFileSync(file("run.json"), JSON.stringify(run));
        fs.writeFileSync(file("tasks.json"), JSON.stringify(task ? { tasks: [task], failures: [] } : { tasks: [], failures: [{ arn: TASK_ARN, reason: "MISSING" }] }));
        fs.writeFileSync(file("bin/aws"), `#!/bin/sh
printf '%s\\n' "$*" >> "${file("calls.log")}"
for arg; do case "$arg" in file://*) input="\${arg#file://}" ;; esac; done
case "$2" in
describe-task-definition) cat "${file("task-definition.json")}" ;;
register-task-definition) cp "$input" "${file("registered.json")}"; echo '{"taskDefinition":{"revision":2}}' ;;
describe-services) cat "${file("services.json")}" ;;
run-task) cp "$input" "${file("run-input.json")}"; cat "${file("run.json")}" ;;
describe-tasks) cat "${file("tasks.json")}" ;;
get-log-events)
  case "$*" in
  *"--next-token f/2"*) echo '{"events":[],"nextForwardToken":"f/2"}' ;;
  *"--next-token f/1"*) echo '{"events":[{"message":"Migrated"}],"nextForwardToken":"f/2"}' ;;
  *) echo '{"events":[{"message":"Applying migration"}],"nextForwardToken":"f/1"}' ;;
  esac ;;
esac
`, { mode: 0o755 });

        const result = spawnSync(SCRIPT, args, {
            cwd: dir,
            encoding: "utf8",
            env: { PATH: `${file("bin")}:${process.env.PATH}`, TMPDIR: file("tmp"), ...env },
        });
        const read = (name) => (fs.existsSync(file(name)) ? JSON.parse(fs.readFileSync(file(name), "utf8")) : undefined);
        return {
            result,
            calls: fs.existsSync(file("calls.log")) ? fs.readFileSync(file("calls.log"), "utf8").split("\n").filter(Boolean) : [],
            registered: read("registered.json"),
            runInput: read("run-input.json"),
            tmpLeft: fs.readdirSync(file("tmp")),
        };
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

test("aws-ecs-run-task runs the new image with the command and the service's network, and exits 0", () => {
    const { result, calls, registered, runInput, tmpLeft } = runTask({ args: ["--network-from-service", "example-svc", "--", ...MIGRATE] });

    assert.equal(result.status, 0, `stderr: ${result.stderr}`);
    assert.equal(calls.length, 5);
    assert.equal(calls[0], "ecs describe-task-definition --task-definition example-migrate --region eu-central-1");
    assert.equal(calls[1], "ecs describe-services --cluster example-cluster --services example-svc --region eu-central-1");
    assert.match(calls[2], /^ecs register-task-definition --cli-input-json file:\/\/\S+ --region eu-central-1$/);
    assert.match(calls[3], /^ecs run-task --cli-input-json file:\/\/\S+ --region eu-central-1$/);
    assert.equal(calls[4], `ecs describe-tasks --cluster example-cluster --tasks ${TASK_ARN} --region eu-central-1`);
    assert.deepEqual(registered.containerDefinitions.map((c) => c.image), [IMAGE, "router:1"]);
    assert.deepEqual(runInput, {
        cluster: "example-cluster",
        taskDefinition: "example-migrate:2",
        count: 1,
        startedBy: "release-utils",
        networkConfiguration: NETWORK,
        launchType: "FARGATE",
        platformVersion: "LATEST",
        overrides: { containerOverrides: [{ name: "app", command: MIGRATE }] },
    });
    assert.equal(result.stdout, "Started ECS task 0123abcd of example-migrate:2 in cluster example-cluster\n"
        + "Logs: https://eu-central-1.console.aws.amazon.com/cloudwatch/home?region=eu-central-1"
        + "#logsV2:log-groups/log-group/$252Fecs$252Fexample/log-events/ecs$252Fapp$252F0123abcd\n"
        + "Task 0123abcd stopped: app exited with 0\n");
    assert.deepEqual(tmpLeft, []);
    for (const output of [result.stdout, result.stderr, calls.join("\n")]) {
        assert.ok(!output.includes(SECRET), `Secret leaked: ${output}`);
    }
});

test("aws-ecs-run-task exits with the container's exit code, or 1 with the stopped reason when there is none", () => {
    const failed = runTask({ task: { lastStatus: "STOPPED", containers: [{ name: "app", exitCode: 3 }] } });
    assert.equal(failed.result.status, 3, `stderr: ${failed.result.stderr}`);
    assert.match(failed.result.stdout, /Task 0123abcd stopped: app exited with 3\n$/);

    const noExitCode = runTask({ task: {
        lastStatus: "STOPPED", stoppedReason: "Task failed to start",
        containers: [{ name: "app", reason: "CannotPullContainerError: pull access denied" }],
    } });
    assert.equal(noExitCode.result.status, 1);
    assert.match(noExitCode.result.stderr, /task 0123abcd stopped without an exit code: Task failed to start \(CannotPullContainerError: pull access denied\)/i);
});

test("aws-ecs-run-task fails with the reason when the task or the service is not found", () => {
    const notStarted = runTask({ run: { tasks: [], failures: [{ arn: "arn:aws:ecs:eu-central-1:123456789012:container-instance/x", reason: "RESOURCE:MEMORY" }] } });
    assert.equal(notStarted.result.status, 1);
    assert.match(notStarted.result.stderr, /Task did not start: arn:aws:ecs:\S+: RESOURCE:MEMORY/);
    assert.ok(!notStarted.calls.some((call) => call.includes("describe-tasks")), notStarted.calls.join("\n"));
    assert.ok(!notStarted.result.stderr.includes(SECRET));

    const noService = runTask({ args: ["--network-from-service", "example-svc"], services: { services: [], failures: [{ arn: "example-svc", reason: "MISSING" }] } });
    assert.equal(noService.result.status, 1);
    assert.match(noService.result.stderr, /Service example-svc not found in cluster example-cluster: example-svc: MISSING/);
    assert.equal(noService.registered, undefined);
});

test("aws-ecs-run-task refuses a task definition without exactly one essential container before registering", () => {
    for (const containers of [[CONTAINERS[0], { name: "web", image: "web:1" }], [{ ...CONTAINERS[0], essential: false }]]) {
        const { result, calls } = runTask({ containers });

        assert.equal(result.status, 1);
        assert.match(result.stderr, /Task definition example-migrate needs exactly one essential container; essential: (app, web|none)/);
        assert.equal(calls.length, 1, "only describe-task-definition");
    }
});

test("aws-ecs-run-task --timeout exits 124 and leaves the task running, also while describe-tasks does not see it yet", () => {
    for (const [task, status] of [[{ lastStatus: "RUNNING", containers: [{ name: "app" }] }, "RUNNING"], [null, "MISSING"]]) {
        const { result, calls } = runTask({ args: ["--timeout", "0.001"], task });

        assert.equal(result.status, 124, `stderr: ${result.stderr}`);
        assert.match(result.stderr, new RegExp(`task 0123abcd is still ${status} after 0\\.001 minutes; it was not stopped`));
        assert.ok(calls.at(-1).startsWith("ecs describe-tasks"), calls.join("\n"));
        assert.ok(!calls.some((call) => call.includes("stop-task")));
    }
});

test("aws-ecs-run-task --logs prints the container's log events", () => {
    const { result, calls } = runTask({ args: ["--logs"] });

    assert.equal(result.status, 0, `stderr: ${result.stderr}`);
    assert.match(result.stdout, /\nApplying migration\nMigrated\nTask 0123abcd stopped/);
    const read = "logs get-log-events --log-group-name /ecs/example --log-stream-name ecs/app/0123abcd --start-from-head";
    assert.deepEqual(calls.slice(4), [
        `${read} --region eu-central-1`,
        `${read} --next-token f/1 --region eu-central-1`,
        `${read} --next-token f/2 --region eu-central-1`,
    ]);
});

test("aws-ecs-run-task --dry-run prints the image changes, network and command, and runs nothing", () => {
    const { result, calls } = runTask({ args: ["--dry-run", "--network-from-service=example-svc", "--", ...MIGRATE] });

    assert.equal(result.status, 0, `stderr: ${result.stderr}`);
    assert.equal(result.stdout, `app: app:1 -> ${IMAGE}\n`
        + `Network: ${JSON.stringify({ networkConfiguration: NETWORK, launchType: "FARGATE", platformVersion: "LATEST" })}\n`
        + `Command for app: ${JSON.stringify(MIGRATE)}\n`);
    assert.deepEqual(calls.map((call) => call.split(" ")[1]), ["describe-task-definition", "describe-services"]);
});

test("aws-ecs-run-task validates its input before calling aws", () => {
    const { ECS_CLUSTER, ...noCluster } = ENV;
    const cases = [
        { env: noCluster, status: 1, stderr: /Missing required option: --cluster \(ECS_CLUSTER\)/ },
        { args: ["--timeout", "0"], status: 1, stderr: /--timeout needs a number of minutes above 0/ },
        { args: ["--timeout=soon"], status: 1, stderr: /--timeout needs a number of minutes above 0/ },
        { args: ["migrate"], status: 1, stderr: /Unexpected argument 'migrate'/ },
        { args: ["--bogus"], status: 1, stderr: /Unknown option '--bogus'/ },
        { args: ["--help"], status: 0, stdout: /^Usage: aws-ecs-run-task/ },
    ];
    for (const { args, env, status, stdout, stderr } of cases) {
        const { result, calls } = runTask({ args, env });

        assert.equal(result.status, status, `stderr: ${result.stderr}`);
        assert.match(stdout ? result.stdout : result.stderr, stdout ?? stderr);
        assert.deepEqual(calls, []);
    }
});
