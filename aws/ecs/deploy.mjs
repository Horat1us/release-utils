#!/usr/bin/env node
// Registers a new ECS task definition revision with a new image and points the service at it.
import {
    IMAGE_USAGE, aws, fail, imageUpdates, parseFlags, registerTaskDefinition, requireOptions, updateTaskDefinition,
} from "./task-definition.mjs";

const USAGE = `Usage: aws-ecs-deploy [options]

  --cluster <name>              ECS cluster (default: ECS_CLUSTER)
  --task-family <name>          Task definition family (default: ECS_TASK_FAMILY)
  --service <name>              ECS service (default: ECS_SERVICE_NAME)
  --region <region>             AWS region (default: AWS_DEFAULT_REGION, then AWS_REGION; omitted when unset)
${IMAGE_USAGE}
  --dry-run                     Print the image changes; register and update nothing
  --force-new-deployment        Pass --force-new-deployment to update-service
  --wait                        Wait until the service is stable after the update
  -h, --help                    Show this help
`;

function parseOptions(args, env) {
    const { values, images } = parseFlags(args, {
        cluster: { type: "string" },
        "task-family": { type: "string" },
        service: { type: "string" },
        region: { type: "string" },
        "dry-run": { type: "boolean" },
        "force-new-deployment": { type: "boolean" },
        wait: { type: "boolean" },
        help: { type: "boolean", short: "h" },
    });
    return {
        help: values.help,
        cluster: values.cluster || env.ECS_CLUSTER,
        taskFamily: values["task-family"] || env.ECS_TASK_FAMILY,
        service: values.service || env.ECS_SERVICE_NAME,
        region: values.region || env.AWS_DEFAULT_REGION || env.AWS_REGION,
        images,
        dryRun: values["dry-run"],
        forceNewDeployment: values["force-new-deployment"],
        wait: values.wait,
    };
}

function main() {
    const options = parseOptions(process.argv.slice(2), process.env);
    if (options.help) {
        process.stdout.write(USAGE);
        return;
    }
    requireOptions(options, [
        ["cluster", "--cluster (ECS_CLUSTER)"],
        ["taskFamily", "--task-family (ECS_TASK_FAMILY)"],
        ["service", "--service (ECS_SERVICE_NAME)"],
    ]);
    const updates = imageUpdates(options.images);
    const { cluster, taskFamily, service, region } = options;

    const { taskDefinition, changes } = updateTaskDefinition(taskFamily, updates, region);
    if (options.dryRun) {
        changes.forEach((change) => console.log(change));
        return;
    }
    const revision = registerTaskDefinition(taskDefinition, region);

    console.log(`Updating ECS service ${service} in cluster ${cluster} to ${taskFamily}:${revision}`);
    aws([
        "ecs", "update-service", "--cluster", cluster, "--service", service, "--task-definition", `${taskFamily}:${revision}`,
        ...(options.forceNewDeployment ? ["--force-new-deployment"] : []),
    ], region, "inherit");
    if (options.wait) {
        aws(["ecs", "wait", "services-stable", "--cluster", cluster, "--services", service], region, "inherit");
    }
}

try {
    main();
} catch (error) {
    fail("aws-ecs-deploy", error);
}
