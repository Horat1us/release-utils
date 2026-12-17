// Shared by aws-ecs-deploy and aws-ecs-run-task: image options, the task definition update and the `aws` CLI.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseArgs } from "node:util";

export const IMAGE_USAGE = `  --image <uri>                 Image for the first container
  --container <name>=<uri>      Image for the container of that name (repeatable)
  --replace-image <repo>=<uri>  Image for every container running that repository (repeatable)
  --image-definitions <path>    imagedefinitions.json to apply (default: ./imagedefinitions.json,
                                read only when no other image option is given)`;

// Fields describe-task-definition returns that register-task-definition does not accept.
const READ_ONLY_FIELDS = [
    "taskDefinitionArn", "revision", "status", "requiresAttributes", "compatibilities",
    "registeredAt", "registeredBy", "deregisteredAt", "deleteRequestedAt",
];

// Parses the flags with the image options added, and splits the image option values.
export function parseFlags(args, options) {
    const { values } = parseArgs({
        args,
        options: {
            ...options,
            image: { type: "string" },
            container: { type: "string", multiple: true },
            "replace-image": { type: "string", multiple: true },
            "image-definitions": { type: "string" },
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
        values,
        images: {
            image: values.image,
            containers: pairs("container", "name"),
            replaceImages: pairs("replace-image", "repo"),
            imageDefinitions: values["image-definitions"],
        },
    };
}

export function requireOptions(options, required) {
    const missing = required.filter(([key]) => !options[key]).map(([, label]) => label);
    if (missing.length) {
        throw new Error(`Missing required option: ${missing.join(", ")}`);
    }
}

// Updates in the order they apply: imagedefinitions.json, --image, --container, --replace-image.
export function imageUpdates(images) {
    const updates = [];
    const imageFlags = images.image || images.containers.length || images.replaceImages.length;
    if (images.imageDefinitions || !imageFlags) {
        updates.push(...definitionUpdates(images.imageDefinitions ?? "imagedefinitions.json"));
    }
    if (images.image) {
        updates.push({ first: true, image: images.image });
    }
    updates.push(...images.containers.map(([name, image]) => ({ name, image })));
    updates.push(...images.replaceImages.map(([repo, image]) => ({ repo, image })));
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

// Fetches the latest ACTIVE revision of the family and applies the image updates to it.
// Returns it with `<container>: <old image> -> <new image>` for each changed container.
export function updateTaskDefinition(taskFamily, updates, region) {
    const taskDefinition = aws(["ecs", "describe-task-definition", "--task-definition", taskFamily], region)?.taskDefinition;
    if (!Array.isArray(taskDefinition?.containerDefinitions) || !taskDefinition.containerDefinitions.length) {
        throw new Error(`Task definition ${taskFamily} has no containerDefinitions`);
    }
    const images = taskDefinition.containerDefinitions.map((c) => c.image);
    applyImageUpdates(taskDefinition.containerDefinitions, updates);
    const changes = taskDefinition.containerDefinitions
        .flatMap(({ name, image }, i) => (image !== images[i] ? [`${name}: ${images[i]} -> ${image}`] : []));
    return { taskDefinition, changes };
}

// Registers the task definition as a new revision of its family and returns the revision number.
export function registerTaskDefinition(taskDefinition, region) {
    for (const field of READ_ONLY_FIELDS) {
        delete taskDefinition[field];
    }
    const revision = awsWithInput(["ecs", "register-task-definition"], taskDefinition, region)?.taskDefinition?.revision;
    if (!revision) {
        throw new Error("aws ecs register-task-definition returned no revision");
    }
    return revision;
}

// Runs `aws <args>` without a shell and returns its parsed output, or passes the output through with stdout "inherit".
export function aws(args, region, stdout = "pipe", stderr = "inherit") {
    const output = execFileSync("aws", [...args, ...(region ? ["--region", region] : [])], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["inherit", stdout, stderr],
    });
    if (stdout !== "pipe") {
        return undefined;
    }
    try {
        return JSON.parse(output);
    } catch {
        // The output can hold the task definition: never echo it.
        throw new Error(`aws ${args.slice(0, 2).join(" ")} returned invalid JSON`);
    }
}

// Runs `aws <args> --cli-input-json file://...` with the input in a 0600 file that is removed afterwards,
// so its values never appear in process arguments.
export function awsWithInput(args, input, region) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-ecs-"));
    try {
        const file = path.join(dir, "input.json");
        fs.writeFileSync(file, JSON.stringify(input), { mode: 0o600 });
        return aws([...args, "--cli-input-json", `file://${file}`], region);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

// Prints the error unless a failed aws call printed its own, and exits with the aws call's status or 1.
export function fail(bin, error) {
    if (typeof error.status !== "number") {
        console.error(`${bin}: ${error.message}`);
    }
    process.exitCode = error.status ?? 1;
}
