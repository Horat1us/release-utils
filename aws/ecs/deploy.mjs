#!/usr/bin/env node
// Registers a new ECS task definition revision with a new image and points the service at it.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseArgs } from "node:util";

const USAGE = `Usage: aws-ecs-deploy [options]

  --cluster <name>      ECS cluster (default: ECS_CLUSTER)
  --task-family <name>  Task definition family (default: ECS_TASK_FAMILY)
  --service <name>      ECS service (default: ECS_SERVICE_NAME)
  --region <region>     AWS region (default: AWS_DEFAULT_REGION, then AWS_REGION; omitted when unset)
  --image <uri>         Image for the first container, instead of ./imagedefinitions.json
  -h, --help            Show this help
`;

// Fields describe-task-definition returns that register-task-definition does not accept.
const READ_ONLY_FIELDS = [
    "taskDefinitionArn", "revision", "status", "requiresAttributes", "compatibilities",
    "registeredAt", "registeredBy", "deregisteredAt", "deleteRequestedAt",
];

function parseOptions(args, env) {
    const { values } = parseArgs({
        args,
        options: {
            cluster: { type: "string" },
            "task-family": { type: "string" },
            service: { type: "string" },
            region: { type: "string" },
            image: { type: "string" },
            help: { type: "boolean", short: "h" },
        },
    });
    // An explicit flag always wins: an empty one is an error, never a fallback to env or imagedefinitions.json.
    const empty = Object.keys(values).find((name) => values[name] === "");
    if (empty) {
        throw new Error(`--${empty} needs a non-empty value`);
    }
    return {
        help: values.help,
        cluster: values.cluster || env.ECS_CLUSTER,
        taskFamily: values["task-family"] || env.ECS_TASK_FAMILY,
        service: values.service || env.ECS_SERVICE_NAME,
        region: values.region || env.AWS_DEFAULT_REGION || env.AWS_REGION,
        image: values.image,
    };
}

function validateTarget(options) {
    const required = [
        ["cluster", "--cluster (ECS_CLUSTER)"],
        ["taskFamily", "--task-family (ECS_TASK_FAMILY)"],
        ["service", "--service (ECS_SERVICE_NAME)"],
    ];
    const missing = required.filter(([key]) => !options[key]).map(([, label]) => label);
    if (missing.length) {
        throw new Error(`Missing required option: ${missing.join(", ")}`);
    }
}

// Each update sets one container's image: the one named `name`, or the first container.
function imageUpdates(options) {
    if (options.image) {
        return [{ image: options.image }];
    }
    let entry;
    try {
        [entry] = JSON.parse(fs.readFileSync("imagedefinitions.json", "utf8"));
    } catch {
        // Fall through to the error below.
    }
    if (typeof entry?.imageUri !== "string" || !entry.imageUri) {
        throw new Error("imagedefinitions.json missing or has no imageUri");
    }
    return [{ name: entry.name, image: entry.imageUri }];
}

function applyImageUpdates(containers, updates) {
    for (const { name, image } of updates) {
        const container = (name !== undefined && containers.find((c) => c.name === name)) || containers[0];
        container.image = image;
    }
}

// Runs `aws ecs <args>` and returns its parsed output, or passes the output through with stdout "inherit".
function aws(args, region, stdout = "pipe") {
    const output = execFileSync("aws", ["ecs", ...args, ...(region ? ["--region", region] : [])], {
        encoding: "utf8",
        stdio: ["inherit", stdout, "inherit"],
    });
    if (stdout !== "pipe") {
        return undefined;
    }
    try {
        return JSON.parse(output);
    } catch {
        // The output can hold the task definition: never echo it.
        throw new Error(`aws ecs ${args[0]} returned invalid JSON`);
    }
}

function registerTaskDefinition(taskDefinition, region) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aws-ecs-deploy-"));
    try {
        const file = path.join(dir, "task-definition.json");
        fs.writeFileSync(file, JSON.stringify(taskDefinition), { mode: 0o600 });
        return aws(["register-task-definition", "--cli-input-json", `file://${file}`], region);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

function main() {
    const options = parseOptions(process.argv.slice(2), process.env);
    if (options.help) {
        process.stdout.write(USAGE);
        return;
    }
    validateTarget(options);
    const updates = imageUpdates(options);
    const { cluster, taskFamily, service, region } = options;

    const taskDefinition = aws(["describe-task-definition", "--task-definition", taskFamily], region)?.taskDefinition;
    if (!Array.isArray(taskDefinition?.containerDefinitions) || !taskDefinition.containerDefinitions.length) {
        throw new Error(`Task definition ${taskFamily} has no containerDefinitions`);
    }
    applyImageUpdates(taskDefinition.containerDefinitions, updates);
    for (const field of READ_ONLY_FIELDS) {
        delete taskDefinition[field];
    }

    const revision = registerTaskDefinition(taskDefinition, region)?.taskDefinition?.revision;
    if (!revision) {
        throw new Error("aws ecs register-task-definition returned no revision");
    }

    console.log(`Updating ECS service ${service} in cluster ${cluster} to ${taskFamily}:${revision}`);
    aws(["update-service", "--cluster", cluster, "--service", service, "--task-definition", `${taskFamily}:${revision}`], region, "inherit");
}

try {
    main();
} catch (error) {
    // A failed aws call has printed its own error: exit with its status.
    if (typeof error.status !== "number") {
        console.error(`aws-ecs-deploy: ${error.message}`);
    }
    process.exitCode = error.status ?? 1;
}
