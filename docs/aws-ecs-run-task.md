# AWS ECS Run Task (`aws-ecs-run-task`)

Registers a new AWS ECS task definition revision with a new container image, runs it once as a standalone task, waits for it to stop and exits with the container's exit code. Use it for a one-off step between build and deploy, such as database migrations.

## Usage

```bash
aws-ecs-run-task [--cluster <name>] [--task-family <name>] [--region <region>]
                 [--image <uri>] [--container <name>=<uri>]... [--replace-image <repo>=<uri>]...
                 [--image-definitions <path>] [--network-from-service <name>]
                 [--timeout <minutes>] [--logs] [--dry-run]
                 [-- <command> [args...]]

# Direct script path
./aws/ecs/run-task.mjs [options] [-- <command> [args...]]
```

**Requirements:** Node.js 22 or later, and the `aws` CLI configured with credentials granting `ecs:DescribeTaskDefinition`, `ecs:RegisterTaskDefinition`, `ecs:RunTask`, `ecs:DescribeTasks`, `ecs:DescribeServices` (for `--network-from-service`), `logs:GetLogEvents` (for `--logs`), and `iam:PassRole` on the task definition's `taskRoleArn` and `executionRoleArn` (when configured).

## Options

Each option accepts `--flag value` and `--flag=value`. A flag overrides its environment variable. The cluster, task family, region and image options work as in [`aws-ecs-deploy`](aws-ecs-deploy.md#options), including the [`imagedefinitions.json` input](aws-ecs-deploy.md#input) read when no other image option is given.

| Flag | Environment variable | Required | Description |
| --- | --- | --- | --- |
| `--cluster <name>` | `ECS_CLUSTER` | Yes | ECS cluster name or ARN to run the task in |
| `--task-family <name>` | `ECS_TASK_FAMILY` | Yes | Task definition family to fetch and register a new revision for |
| `--region <region>` | `AWS_DEFAULT_REGION`, then `AWS_REGION` | No | AWS region passed to every `aws ecs` call. When none is set, `--region` is omitted and the AWS CLI's own configuration applies |
| `--image <uri>` | | No | Image for the first container definition |
| `--container <name>=<uri>` | | No | Image for the container definition named `<name>`. Repeatable |
| `--replace-image <repo>=<uri>` | | No | Image for every container definition whose current image is from repository `<repo>`. Repeatable |
| `--image-definitions <path>` | | No | `imagedefinitions.json` file to apply (default `./imagedefinitions.json`) |
| `--network-from-service <name>` | | No | Run the task with the service's network configuration (subnets, security groups, public IP), its capacity provider strategy or launch type, and its platform version, so the task reaches what the service reaches. Without it, the task gets no network configuration and runs with the cluster's default capacity provider strategy, or the EC2 launch type when the cluster has none |
| `--timeout <minutes>` | | No | How long to wait for the task to stop (default `15`). Fractions are allowed |
| `--logs` | | No | Print the container's log events to `stdout` while the task runs. See [Logs](#logs) |
| `--dry-run` | | No | Print the image changes as `<container>: <old image> -> <new image>`, the network settings and the command, and exit `0` without `register-task-definition` or `run-task` |
| `-h`, `--help` | | | Print usage and exit `0` |

Everything after the first `--` is the command. It replaces the command of the task's essential container, as one argument per word with no shell. Without `--`, the container runs its own command.

A missing required value, an unknown flag, a flag given an empty value, a `--timeout` that is not a number above `0`, or a positional argument before `--` prints an error to `stderr` and exits `1` before any `aws` call.

## Behavior & Notes

- Fetches the latest `ACTIVE` revision of the task family and applies the image options, as `aws-ecs-deploy` does.
- The task definition needs exactly one essential container (`essential` is `true` unless set to `false`): it receives the command, and its exit code is the result. Other containers must be non-essential; they stop when the essential one exits. Otherwise the script prints the essential containers to `stderr` and exits `1` before registering anything.
- Registers the new revision and runs it with `aws ecs run-task`, `count` `1` and `startedBy` `release-utils`. The task definition and the `run-task` input go through `--cli-input-json` in `0600` files in a new temporary directory, removed afterwards, also on failure. Container `environment` values never appear in process arguments or output.
- When `run-task` starts no task, prints its `failures` and exits `1`.
- Prints `Started ECS task <id> of <family>:<revision> in cluster <cluster>`, and a CloudWatch Logs console link when the container has a [log stream](#logs).
- Checks the task with `aws ecs describe-tasks` every 6 seconds until it stops. A task that `describe-tasks` does not return yet (`MISSING`, as the ECS API is eventually consistent) counts as not stopped. Then:
  - The container exited: prints `Task <id> stopped: <container> exited with <code>` and exits with that code.
  - The container has no exit code, such as when the image cannot be pulled or the task runs out of memory: prints the task's `stoppedReason` and the container's `reason` to `stderr` and exits `1`.
- When `--timeout` passes first, prints the task ID to `stderr` and exits `124`. The task keeps running: stopping a migration halfway can leave it partly applied. Stop it with `aws ecs stop-task` if needed.
- The `aws` CLI is run without a shell. When an `aws` call fails, its error goes to `stderr` and the script exits with its exit code.

## Logs

The container has a log stream when it uses the `awslogs` log driver with `awslogs-group` and `awslogs-stream-prefix`: the stream is `<prefix>/<container>/<task-id>`, in `awslogs-region` or else the task's region. With `--logs`, each check also reads the new events from that stream with `aws logs get-log-events` and prints their messages. Before the container starts the stream does not exist yet, and reading it is skipped silently. When the task stops and no events could be read at all, the script prints a warning to `stderr`; the exit code is still the container's.

## Example

Migrations before a deploy, in an AWS CodeBuild `buildspec.yml`:

```yaml
phases:
  build:
    commands:
      - docker-build
  post_build:
    commands:
      - aws-ecs-run-task --task-family api-migrate --network-from-service api-service --logs -- php yii migrate --interactive=0
      - aws-ecs-deploy --task-family api-task --service api-service --wait
```

Shell, checking first:

```bash
export AWS_DEFAULT_REGION=eu-central-1
export ECS_CLUSTER=prod-cluster

aws-ecs-run-task --task-family api-migrate --network-from-service api-service --dry-run -- php yii migrate --interactive=0
```
