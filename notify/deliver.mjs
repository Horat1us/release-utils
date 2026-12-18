import { sleep as defaultSleep } from "../utils/http.mjs";
import {
    STATUSES, collectSecrets, checkReleaseType, checkEnvironment, checkReleaseUrl, parseSilentMode, parseThreadId, parseThreadMap,
} from "./config.mjs";
import { buildAlarmPayload, buildPayload } from "./format.mjs";
import { sendMessage } from "./telegram.mjs";

// The one send path: the command and the API both send with `sendMessage`.
export const deliver = (context, config, { apiKey, secrets, telegramApiBaseUrl = "https://api.telegram.org", sleep = defaultSleep }, render = buildPayload) =>
    sendMessage(render(context, config), { apiKey, dryRun: config.dryRun, telegramApiBaseUrl, sleep, secrets });

const text = (value) => (typeof value === "string" ? value.trim() : "");

// `sendDeployNotice` with the Telegram base URL and the sleep injectable; tests use it, the public API does not.
export const sendDeployNoticeWith = async (deployment, options, internals = {}) => {
    const { status, commit = {}, releaseUrl, tags = [], ...rest } = deployment || {};
    if (!STATUSES.includes(status)) {
        throw new Error(`Error: Invalid release status "${status}". Valid statuses: ${STATUSES.join(', ')}`);
    }
    if (rest.releaseType) {
        checkReleaseType(rest.releaseType);
    }
    const context = {
        status,
        organization: rest.organization,
        project: rest.project,
        version: rest.version,
        tag: rest.tag,
        branch: rest.branch,
        commitUrl: commit.url,
        author: commit.author,
        changes: rest.changes,
        commitMessage: commit.message,
        shortCommit: commit.sha,
        headCommit: commit.sha,
        prevCommit: rest.previousCommit,
        repoUrl: rest.repositoryUrl,
        run: rest.run,
        failedStep: rest.failedStep,
    };
    return sendWith(context, { ...rest, tags, releaseUrl }, options, internals, buildPayload);
};

const STATES = ["alarm", "ok", "insufficient_data"];

export const sendAlarmNoticeWith = async (alarm, options, internals = {}) => {
    const { name, state, previousState, alarmUrl, environment, tags = [] } = alarm || {};
    if (!text(name)) {
        throw new Error("Error: Missing alarm name");
    }
    for (const [field, value] of [["state", state], ["previousState", previousState]]) {
        if (field === "previousState" && value === undefined) {
            continue;
        }
        if (!STATES.includes(value)) {
            throw new Error(`Error: Invalid alarm ${field} "${value}". Valid states: ${STATES.join(", ")}`);
        }
    }
    if (alarmUrl !== undefined && !text(alarmUrl?.url)) {
        throw new Error("Error: Missing alarm URL");
    }
    return sendWith({ ...alarm, replyTo: options?.replyTo }, { environment, tags, releaseUrl: alarmUrl }, options, internals, buildAlarmPayload);
};

const sendWith = (context, { environment, tags, releaseUrl, releaseType, actor, step, note }, options, internals, render) => {
    const { telegram = {}, dryRun = false } = options || {};
    if (environment) {
        checkEnvironment(environment);
    }
    if (!Array.isArray(tags)) {
        throw new Error("Error: Invalid tags: expected an array of names");
    }
    const apiKey = text(telegram.botApiKey) || undefined;
    const chatId = text(String(telegram.chatId ?? "")) || undefined;
    if (!dryRun && !apiKey) {
        throw new Error("Missing required option telegram.botApiKey");
    }
    if (!dryRun && !chatId) {
        throw new Error("Missing required option telegram.chatId");
    }

    const config = {
        chatId,
        dryRun,
        silentMode: parseSilentMode(text(telegram.silent) || "non-prod"),
        releaseType,
        environment,
        releaseUrl: releaseUrl && checkReleaseUrl(releaseUrl.url, releaseUrl.style ?? "link"),
        tags: tags.join(" "),
        actor,
        step,
        note,
    };
    if (telegram.threadId !== undefined) {
        config.threadId = parseThreadId(String(telegram.threadId), "telegram.threadId");
    }
    if (telegram.threadMap) {
        config.threadMap = parseThreadMap(Object.entries(telegram.threadMap).map(([key, id]) => `${key}:${id}`).join(" "));
    }

    // The key is redacted raw, trimmed, URL-encoded and base64-encoded.
    const secrets = apiKey
        ? [...collectSecrets({ TELEGRAM_BOT_API_KEY: telegram.botApiKey }), Buffer.from(apiKey, "utf-8").toString("base64")]
            .sort((a, b) => b.length - a.length)
        : [];
    return deliver(context, config, { apiKey, secrets, ...internals }, render);
};
