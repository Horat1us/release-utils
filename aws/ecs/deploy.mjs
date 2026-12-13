#!/usr/bin/env node
// Registers a new ECS task definition revision with a new image and points the service at it.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseArgs } from "node:util";

const USAGE = `Usage: aws-ecs-deploy [options]

  --cluster <name>              ECS cluster (default: ECS_CLUSTER)
  --task-family <name>          Task definition family (default: ECS_TASK_FAMILY)
  --service <name>              ECS service (default: ECS_SERVICE_NAME)
  --region <region>             AWS region (default: AWS_DEFAULT_REGION, then AWS_REGION; omitted when unset)
  --image <uri>                 Image for the first container
  --container <name>=<uri>      Image for the container of that name (repeatable)
  --replace-image <repo>=<uri>  Image for every container running that repository (repeatable)
  --image-definitions <path>    imagedefinitions.json to apply (default: ./imagedefinitions.json,
                                read only when no other image option is given)
  --dry-run                     Print the image changes; register and update nothing
  --force-new-deployment        Pass --force-new-deployment to update-service
  --wait                        Wait until the service is stable after the update
  -h, --help                    Show this help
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
            container: { type: "string", multiple: true },
            "replace-image": { type: "string", multiple: true },
            "image-definitions": { type: "string" },
            "dry-run": { type: "boolean" },
            "force-new-deployment": { type: "boolean" },
            wait: { type: "boolean" },
            help: { type: "boolean", short: "h" },
        },
    });
    // An explicit flag always wins: an empty one is an error, never a fallback to env or imagedefinitions.json.
    const empty = Object.keys(values).find((name) => values[name] === "");
    if (empty) {
        throw new Error(`--${empty} needs a non-empty value`);
    }
    // Splits each `<key>=<uri>` on the first "=".
    const pairs = (flag, key) => (values[flag] ?? []).map((value) => {
        const at = value.indexOf("=");
        if (at < 1 || at === value.length - 1) {
            throw new Error(`--${flag} needs a <${key}>=<uri> value`);
        }
        return [value.slice(0, at), value.slice(at + 1)];
    });
    return {
        help: values.help,
        cluster: values.cluster || env.ECS_CLUSTER,
        taskFamily: values["task-family"] || env.ECS_TASK_FAMILY,
        service: values.service || env.ECS_SERVICE_NAME,
        region: values.region || env.AWS_DEFAULT_REGION || env.AWS_REGION,
        image: values.image,
        containers: pairs("container", "name"),
        replaceImages: pairs("replace-image", "repo"),
        imageDefinitions: values["image-definitions"],
        dryRun: values["dry-run"],
        forceNewDeployment: values["force-new-deployment"],
        wait: values.wait,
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

// Updates in the order they apply: imagedefinitions.json, --image, --container, --replace-image.
function imageUpdates(options) {
    const updates = [];
    const imageFlags = options.image || options.containers.length || options.replaceImages.length;
    if (options.imageDefinitions || !imageFlags) {
        updates.push(...definitionUpdates(options.imageDefinitions ?? "imagedefinitions.json"));
    }
    if (options.image) {
        updates.push({ first: true, image: options.image });
    }
    updates.push(...options.containers.map(([name, image]) => ({ name, image })));
    updates.push(...options.replaceImages.map(([repo, image]) => ({ repo, image })));
    return updates;
}

function definitionUpdates(file) {
    let entries;
    try {
        entries = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
        // Fall through to the error below.
    }
    if (!Array.isArray(entries) || !entries.length || entries.some((entry) => typeof entry?.imageUri !== "string" || !entry.imageUri)) {
        throw new Error(`${file} missing or has no imageUri`);
    }
    // A single entry falls back to the first container when no name matches; several entries must each match one.
    return entries.map(({ name, imageUri }) => ({ name, image: imageUri, fallback: entries.length === 1 }));
}

function applyImageUpdates(containers, updates) {
    for (const { first, name, repo, image, fallback } of updates) {
        if (repo !== undefined) {
            // The repository name, after a registry or path, before a tag or digest; no match is a no-op.
            const escaped = repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const pattern = new RegExp(`(^|/)${escaped}(:|@|$)`);
            containers.filter((c) => pattern.test(c.image)).forEach((c) => { c.image = image; });
            continue;
        }
        const container = first ? containers[0] : containers.find((c) => c.name === name) ?? (fallback ? containers[0] : undefined);
        if (!container) {
            throw new Error(`No container named "${name}"; containers: ${containers.map((c) => c.name).join(", ")}`);
        }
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
    const images = taskDefinition.containerDefinitions.map((c) => c.image);
    applyImageUpdates(taskDefinition.containerDefinitions, updates);
    if (options.dryRun) {
        taskDefinition.containerDefinitions.forEach(({ name, image }, i) => {
            if (image !== images[i]) {
                console.log(`${name}: ${images[i]} -> ${image}`);
            }
        });
        return;
    }
    for (const field of READ_ONLY_FIELDS) {
        delete taskDefinition[field];
    }

    const revision = registerTaskDefinition(taskDefinition, region)?.taskDefinition?.revision;
    if (!revision) {
        throw new Error("aws ecs register-task-definition returned no revision");
    }

    console.log(`Updating ECS service ${service} in cluster ${cluster} to ${taskFamily}:${revision}`);
    aws([
        "update-service", "--cluster", cluster, "--service", service, "--task-definition", `${taskFamily}:${revision}`,
        ...(options.forceNewDeployment ? ["--force-new-deployment"] : []),
    ], region, "inherit");
    if (options.wait) {
        aws(["wait", "services-stable", "--cluster", cluster, "--services", service], region, "inherit");
    }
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
