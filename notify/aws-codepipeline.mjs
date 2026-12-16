import { sendDeployNotice } from "./api.mjs";
import { checkEnvironment, checkReleaseType, parseThreadId, parseThreadMap } from "./config.mjs";

const STATUSES = { SUCCEEDED: "success", FAILED: "failed", CANCELED: "cancelled", STOPPED: "cancelled", SUPERSEDED: "superseded" };
const SETTINGS = ["TELEGRAM_BOT_API_KEY", "TELEGRAM_CHAT_ID", "TELEGRAM_THREAD_ID", "TELEGRAM_THREAD_MAP", "TELEGRAM_SILENT"];

const trim = (value) => (typeof value === "string" ? value.trim() : "");
const time = (value) => new Date(value).getTime();

// An AWS call as `(operation, input) => output`; the SDK is imported on the first call only.
const lazyClient = (load, clientName) => {
    let loaded;
    return async (operation, input) => {
        loaded ??= load().then((sdk) => ({ sdk, client: new sdk[clientName]() }));
        const { sdk, client } = await loaded;
        return client.send(new sdk[`${operation}Command`](input));
    };
};

// `createHandler` is internal: tests inject `codepipeline` and `ssm` (as `(operation, input) => output`),
// `send` and `env`. The exported `handler` creates the real clients on first use and reads `process.env`.
export const createHandler = ({
    codepipeline = lazyClient(() => import("@aws-sdk/client-codepipeline"), "CodePipelineClient"),
    ssm = lazyClient(() => import("@aws-sdk/client-ssm"), "SSMClient"),
    send = sendDeployNotice,
    env,
} = {}) => {
    const parameters = new Map();
    // One Parameter Store read per name and container; a failed read is not cached.
    const parameter = (name) => {
        if (!parameters.has(name)) {
            const read = ssm("GetParameter", { Name: name, WithDecryption: true }).then(({ Parameter }) => trim(Parameter?.Value));
            read.catch(() => parameters.delete(name));
            parameters.set(name, read);
        }
        return parameters.get(name);
    };

    // A setting from `<NAME>` or from the Parameter Store parameter named by `<NAME>_PARAMETER`; never both.
    const setting = async (vars, name) => {
        const [value, parameterName] = [trim(vars[name]), trim(vars[`${name}_PARAMETER`])];
        if (value && parameterName) {
            throw new Error(`Error: Set either ${name} or ${name}_PARAMETER, not both`);
        }
        return parameterName ? (await parameter(parameterName)) || undefined : value || undefined;
    };

    const telegramOptions = async (vars) => {
        const [botApiKey, chatId, threadId, threadMap, silent] = await Promise.all(SETTINGS.map((name) => setting(vars, name)));
        for (const [name, value] of [["TELEGRAM_BOT_API_KEY", botApiKey], ["TELEGRAM_CHAT_ID", chatId]]) {
            if (!value) {
                throw new Error(`Missing required setting ${name} or ${name}_PARAMETER`);
            }
        }
        return {
            botApiKey, chatId, silent,
            threadId: threadId && parseThreadId(threadId, "TELEGRAM_THREAD_ID"),
            threadMap: threadMap && Object.fromEntries(parseThreadMap(threadMap)),
        };
    };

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
        const { pipeline, "execution-id": executionId, state } = event?.detail ?? {};
        const status = STATUSES[state];
        if (!status) {
            console.log(`Ignoring CodePipeline execution state ${state}`);
            return;
        }
        const { region, account } = event;
        const telegram = await telegramOptions(vars);

        const [actions, executions, { tags = [] }] = await Promise.all([
            actionExecutions(pipeline, executionId),
            codepipeline("ListPipelineExecutions", { pipelineName: pipeline }),
            codepipeline("ListTagsForResource", { resourceArn: `arn:aws:codepipeline:${region}:${account}:${pipeline}` }),
        ]);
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
            version: actions.map((action) => action.output?.outputVariables?.META_VERSION).find(Boolean),
            branch: sourceVars.BranchName,
            commit: { sha, message: sourceVars.CommitMessage, author: sourceVars.AuthorDisplayName, url: github && sha ? `${repositoryUrl}/commit/${sha}` : undefined },
            previousCommit: github ? previous?.sourceRevisions?.find((revision) => revision.actionName === source.actionName)?.revisionId : undefined,
            repositoryUrl,
            run: { provider: "AWS", label: "CodePipeline", url: consoleUrl, durationMs: current ? time(current.lastUpdateTime) - time(current.startTime) : undefined },
            failedStep: failed && `${failed.stageName} / ${failed.actionName}`,
        }, { telegram });
    };
};

// A transient Telegram failure is logged and not thrown; the redacted message never holds the bot key.
const sendNotice = async (send, deployment, options) => {
    try {
        await send(deployment, options);
    } catch (error) {
        if (error?.transient !== true) {
            throw error;
        }
        console.warn(`Telegram notice not delivered: ${error.message}`);
    }
};

/** AWS Lambda handler for CodePipeline "Pipeline Execution State Change" events (Node.js 22+). */
export const handler = createHandler();
