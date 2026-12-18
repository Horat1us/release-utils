import { createTelegramOptions, lazyClient, sendNotice, trim } from "./aws-settings.mjs";
import { sendDeployNotice } from "./api.mjs";
import { checkEnvironment, checkReleaseType } from "./config.mjs";

const STATUSES = { SUCCEEDED: "success", FAILED: "failed", CANCELED: "cancelled", STOPPED: "cancelled", SUPERSEDED: "superseded" };
const time = (value) => new Date(value).getTime();

// `createHandler` is internal: tests inject `codepipeline` and `ssm` (as `(operation, input) => output`),
// `send` and `env`. The exported `handler` creates the real clients on first use and reads `process.env`.
export const createHandler = ({
    codepipeline = lazyClient(() => import("@aws-sdk/client-codepipeline"), "CodePipelineClient"),
    ssm,
    send = sendDeployNotice,
    env,
} = {}) => {
    const telegramOptions = createTelegramOptions(ssm);

    // Every action execution of one pipeline execution, following `nextToken`.
    const actionExecutions = async (pipelineName, pipelineExecutionId) => {
        const actions = [];
        let nextToken;
        do {
            const page = await codepipeline("ListActionExecutions", { pipelineName, filter: { pipelineExecutionId }, nextToken });
            actions.push(...(page.actionExecutionDetails ?? []));
            nextToken = page.nextToken;
        } while (nextToken);
        return actions;
    };

    // A pipeline tag as a validated release value: unset when the tag is missing, an error naming the tag when invalid.
    const tagValue = (tags, tagName, check = () => {}) => {
        const value = trim(tags.find(({ key }) => key === tagName)?.value);
        try {
            value && check(value);
        } catch (error) {
            throw new Error(`Pipeline tag "${tagName}": ${error.message.replace(/^Error: /, "")}`);
        }
        return value || undefined;
    };

    return async (event) => {
        const vars = env ?? process.env;
        const detail = event?.detail ?? {};
        const { pipeline, "execution-id": executionId, state, type } = detail;
        const eventType = event?.["detail-type"] ?? "CodePipeline Pipeline Execution State Change";
        const waiting = eventType === "CodePipeline Action Execution State Change";
        if (!waiting && eventType !== "CodePipeline Pipeline Execution State Change") {
            return;
        }
        if (waiting && (type?.category !== "Approval" || type.provider !== "Manual" || state !== "STARTED")) {
            return;
        }
        const status = waiting ? "waiting" : STATUSES[state];
        if (!status) {
            console.log(`Ignoring CodePipeline execution state ${state}`);
            return;
        }
        const { region, account } = event;
        const telegram = await telegramOptions(vars, waiting);

        const [actions, executions, { tags = [] }] = await Promise.all([
            actionExecutions(pipeline, executionId),
            codepipeline("ListPipelineExecutions", { pipelineName: pipeline }),
            codepipeline("ListTagsForResource", { resourceArn: `arn:aws:codepipeline:${region}:${account}:${pipeline}` }),
        ]);
        let approval;
        if (waiting) {
            const action = actions.find((item) => item.actionExecutionId === detail["action-execution-id"]);
            if (action && action.status !== "InProgress") {
                return;
            }
            const config = { ...action?.input?.configuration, ...action?.input?.resolvedConfiguration };
            approval = {
                step: `${detail.stage} / ${detail.action}`,
                note: [config?.CustomData, config?.ExternalEntityLink].filter(Boolean).join("\n") || undefined,
            };
        }
        const environment = tagValue(tags, trim(vars.RELEASE_ENVIRONMENT_TAG) || "Environment", checkEnvironment);
        const releaseType = tagValue(tags, trim(vars.RELEASE_TYPE_TAG) || "ReleaseType", checkReleaseType);
        const projectTag = tagValue(tags, trim(vars.RELEASE_PROJECT_TAG) || "ReleaseProject");
        const organizationTag = tagValue(tags, trim(vars.RELEASE_ORGANIZATION_TAG) || "ReleaseOrganization");

        const source = actions.find((action) => action.input?.actionTypeId?.category === "Source");
        const sourceVars = source?.output?.outputVariables ?? {};
        const repository = sourceVars.FullRepositoryName;
        const github = sourceVars.ProviderType === "GitHub" && repository;
        const repositoryUrl = github ? `${trim(vars.GITHUB_SERVER_URL).replace(/\/+$/, "") || "https://github.com"}/${repository}` : undefined;

        const summaries = executions.pipelineExecutionSummaries ?? [];
        const current = summaries.find((summary) => summary.pipelineExecutionId === executionId);
        const previous = current && summaries
            .filter((summary) => summary.status === "Succeeded" && time(summary.startTime) < time(current.startTime))
            .sort((a, b) => time(b.startTime) - time(a.startTime))[0];
        const failed = status === "failed"
            ? actions.filter((action) => action.status === "Failed").sort((a, b) => time(b.lastUpdateTime) - time(a.lastUpdateTime))[0]
            : undefined;

        const [organization, repositoryName] = (repository ?? "").split("/");
        const consoleUrl = `https://${region}.console.aws.amazon.com/codesuite/codepipeline/pipelines/${encodeURIComponent(pipeline)}`
            + `/executions/${encodeURIComponent(executionId)}/timeline?region=${encodeURIComponent(region)}`;
        const sha = sourceVars.CommitId;
        await sendNotice(send, {
            status, organization: trim(vars.RELEASE_ORGANIZATION) || organizationTag || organization, project: projectTag || repositoryName, environment, releaseType,
            tags: tagValue(tags, trim(vars.NOTIFICATION_TAGS_TAG) || "NotificationTags")?.split(/\s+/),
            version: actions.map((action) => action.output?.outputVariables?.META_VERSION).find(Boolean),
            changes: actions.map((action) => action.output?.outputVariables?.RELEASE_CHANGES).find(Boolean),
            branch: sourceVars.BranchName,
            commit: { sha, message: sourceVars.CommitMessage, author: sourceVars.AuthorDisplayName, url: github && sha ? `${repositoryUrl}/commit/${sha}` : undefined },
            previousCommit: github ? previous?.sourceRevisions?.find((revision) => revision.actionName === source.actionName)?.revisionId : undefined,
            repositoryUrl,
            run: { provider: "AWS", label: "CodePipeline", url: consoleUrl, durationMs: current ? time(current.lastUpdateTime) - time(current.startTime) : undefined },
            ...approval,
            releaseUrl: waiting ? { url: consoleUrl, style: "button" } : undefined,
            failedStep: failed && `${failed.stageName} / ${failed.actionName}`,
        }, { telegram });
    };
};

/** AWS Lambda handler for CodePipeline outcomes and manual approvals (Node.js 22+). */
export const handler = createHandler();
