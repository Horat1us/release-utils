#!/usr/bin/env node
// Registers a new ECS task definition revision with a new image, runs it as a one-off task and exits with its exit code.
import { setTimeout as sleep } from "node:timers/promises";
import {
    IMAGE_USAGE, aws, awsWithInput, fail, imageUpdates, parseFlags, registerTaskDefinition, requireOptions, updateTaskDefinition,
} from "./task-definition.mjs";

const USAGE = `Usage: aws-ecs-run-task [options] [-- <command> [args...]]

  --cluster <name>              ECS cluster (default: ECS_CLUSTER)
  --task-family <name>          Task definition family (default: ECS_TASK_FAMILY)
  --region <region>             AWS region (default: AWS_DEFAULT_REGION, then AWS_REGION; omitted when unset)
${IMAGE_USAGE}
  --network-from-service <name> Run with the service's network configuration and launch type
                                or capacity provider strategy
  --timeout <minutes>           Stop waiting after this many minutes and exit 124 (default: 15)
  --logs                        Print the container's log events while the task runs
  --dry-run                     Print the image changes, network and command; register and run nothing
  -h, --help                    Show this help

The command after -- replaces the command of the task's only essential container.
`;

const POLL_MS = 6_000;
const TIMEOUT_EXIT = 124;

function parseOptions(argv, env) {
    // Everything after the first "--" is the container command, passed through as is.
    const at = argv.indexOf("--");
    const { values, images } = parseFlags(at === -1 ? argv : argv.slice(0, at), {
        cluster: { type: "string" },
        "task-family": { type: "string" },
        region: { type: "string" },
        "network-from-service": { type: "string" },
        timeout: { type: "string" },
        logs: { type: "boolean" },
        "dry-run": { type: "boolean" },
        help: { type: "boolean", short: "h" },
    });
    const timeout = Number(values.timeout ?? 15);
    if (!Number.isFinite(timeout) || timeout <= 0) {
        throw new Error("--timeout needs a number of minutes above 0");
    }
    return {
        help: values.help,
        cluster: values.cluster || env.ECS_CLUSTER,
        taskFamily: values["task-family"] || env.ECS_TASK_FAMILY,
        region: values.region || env.AWS_DEFAULT_REGION || env.AWS_REGION,
        images,
        service: values["network-from-service"],
        timeout,
        logs: values.logs,
        dryRun: values["dry-run"],
        command: at === -1 ? [] : argv.slice(at + 1),
    };
}

// The container that receives the command: a second essential container could keep the task running.
function essentialContainer(taskDefinition, taskFamily) {
    const essential = taskDefinition.containerDefinitions.filter((c) => c.essential !== false);
    if (essential.length !== 1) {
        throw new Error(`Task definition ${taskFamily} needs exactly one essential container; essential: ${essential.map((c) => c.name).join(", ") || "none"}`);
    }
    return essential[0];
}

const describeFailures = (failures) => (failures ?? []).map((f) => [f.arn, f.reason, f.detail].filter(Boolean).join(": ")).join("; ");

// The run-task fields that place the task where the service runs.
function serviceNetwork(cluster, service, region) {
    const response = aws(["ecs", "describe-services", "--cluster", cluster, "--services", service], region);
    const found = response?.services?.[0];
    if (!found) {
        throw new Error(`Service ${service} not found in cluster ${cluster}: ${describeFailures(response?.failures) || "no service returned"}`);
    }
    const network = {};
    if (found.networkConfiguration) {
        network.networkConfiguration = found.networkConfiguration;
    }
    // run-task accepts a capacity provider strategy or a launch type, never both.
    if (found.capacityProviderStrategy?.length) {
        network.capacityProviderStrategy = found.capacityProviderStrategy;
    } else if (found.launchType) {
        network.launchType = found.launchType;
    }
    if (found.platformVersion) {
        network.platformVersion = found.platformVersion;
    }
    return network;
}

// The container's CloudWatch Logs stream when it uses the awslogs driver with a stream prefix.
function logStream(container, taskId, region) {
    const { logDriver, options = {} } = container.logConfiguration ?? {};
    if (logDriver !== "awslogs" || !options["awslogs-group"] || !options["awslogs-stream-prefix"]) {
        return undefined;
    }
    return {
        group: options["awslogs-group"],
        stream: `${options["awslogs-stream-prefix"]}/${container.name}/${taskId}`,
        region: options["awslogs-region"] || region,
    };
}

function consoleUrl({ group, stream, region }) {
    // The console escapes each part twice, with "$" in place of "%".
    const escape = (value) => encodeURIComponent(encodeURIComponent(value)).replace(/%/g, "$");
    return `https://${region}.console.aws.amazon.com/cloudwatch/home?region=${region}#logsV2:log-groups/log-group/${escape(group)}/log-events/${escape(stream)}`;
}

// Prints the log events after `token` and returns the token to read from next.
function printLogEvents(logs, token) {
    for (;;) {
        let response;
        try {
            response = aws([
                "logs", "get-log-events", "--log-group-name", logs.group, "--log-stream-name", logs.stream, "--start-from-head",
                ...(token ? ["--next-token", token] : []),
            ], logs.region, "pipe", "pipe");
        } catch {
            // The stream exists only once the container starts.
            return token;
        }
        for (const { message } of response?.events ?? []) {
            process.stdout.write(message.endsWith("\n") ? message : `${message}\n`);
        }
        if (!response?.nextForwardToken || response.nextForwardToken === token) {
            return token;
        }
        token = response.nextForwardToken;
    }
}

async function main() {
    const options = parseOptions(process.argv.slice(2), process.env);
    if (options.help) {
        process.stdout.write(USAGE);
        return;
    }
    requireOptions(options, [
        ["cluster", "--cluster (ECS_CLUSTER)"],
        ["taskFamily", "--task-family (ECS_TASK_FAMILY)"],
    ]);
    const updates = imageUpdates(options.images);
    const { cluster, taskFamily, region, command } = options;

    const { taskDefinition, changes } = updateTaskDefinition(taskFamily, updates, region);
    const container = essentialContainer(taskDefinition, taskFamily);
    const network = options.service ? serviceNetwork(cluster, options.service, region) : {};
    if (options.dryRun) {
        changes.forEach((change) => console.log(change));
        console.log(`Network: ${options.service ? JSON.stringify(network) : "none"}`);
        console.log(`Command for ${container.name}: ${command.length ? JSON.stringify(command) : "the task definition's own"}`);
        return;
    }
    const revision = registerTaskDefinition(taskDefinition, region);

    const response = awsWithInput(["ecs", "run-task"], {
        cluster,
        taskDefinition: `${taskFamily}:${revision}`,
        count: 1,
        startedBy: "release-utils",
        ...network,
        ...(command.length ? { overrides: { containerOverrides: [{ name: container.name, command }] } } : {}),
    }, region);
    const taskArn = response?.tasks?.[0]?.taskArn;
    if (!taskArn) {
        throw new Error(`Task did not start: ${describeFailures(response?.failures) || "no task returned"}`);
    }
    const taskId = taskArn.split("/").pop();
    console.log(`Started ECS task ${taskId} of ${taskFamily}:${revision} in cluster ${cluster}`);
    const logs = logStream(container, taskId, region);
    if (logs?.region) {
        console.log(`Logs: ${consoleUrl(logs)}`);
    }

    const deadline = Date.now() + options.timeout * 60_000;
    let token;
    for (;;) {
        const described = aws(["ecs", "describe-tasks", "--cluster", cluster, "--tasks", taskArn], region);
        const task = described?.tasks?.[0];
        if (!task) {
            throw new Error(`Task ${taskId} not found: ${describeFailures(described?.failures) || "no task returned"}`);
        }
        if (options.logs && logs) {
            token = printLogEvents(logs, token);
        }
        if (task.lastStatus === "STOPPED") {
            if (options.logs && !token) {
                console.error(`aws-ecs-run-task: no logs read from ${logs ? `${logs.group} ${logs.stream}` : "a container without the awslogs driver and a stream prefix"}`);
            }
            const { exitCode, reason } = task.containers?.find((c) => c.name === container.name) ?? {};
            if (typeof exitCode === "number") {
                console.log(`Task ${taskId} stopped: ${container.name} exited with ${exitCode}`);
                process.exitCode = exitCode;
                return;
            }
            throw new Error(`Task ${taskId} stopped without an exit code: ${task.stoppedReason ?? "no reason given"}${reason ? ` (${reason})` : ""}`);
        }
        const left = deadline - Date.now();
        if (left <= 0) {
            // Stopping a migration halfway can leave it partly applied, so the task keeps running.
            console.error(`aws-ecs-run-task: task ${taskId} is still ${task.lastStatus} after ${options.timeout} minutes; it was not stopped`);
            process.exitCode = TIMEOUT_EXIT;
            return;
        }
        await sleep(Math.min(POLL_MS, left));
    }
}

main().catch((error) => fail("aws-ecs-run-task", error));
