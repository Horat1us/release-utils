import { sleep as defaultSleep } from "../utils/http.mjs";
import {
    collectSecrets, checkReleaseType, checkEnvironment, checkReleaseUrl, parseSilentMode, parseThreadId, parseThreadMap,
} from "./config.mjs";
import { buildPayload } from "./format.mjs";
import { sendMessage } from "./telegram.mjs";

const STATUSES = ["success", "failed", "cancelled", "superseded"];

// The one send path: the command and the API both render with `buildPayload` and send with `sendMessage`.
export const deliver = (context, config, { apiKey, secrets, telegramApiBaseUrl = "https://api.telegram.org", sleep = defaultSleep }) =>
    sendMessage(buildPayload(context, config), { apiKey, dryRun: config.dryRun, telegramApiBaseUrl, sleep, secrets });

const text = (value) => (typeof value === "string" ? value.trim() : "");

// `sendDeployNotice` with the Telegram base URL and the sleep injectable; tests use it, the public API does not.
export const sendDeployNoticeWith = async (deployment, options, internals = {}) => {
    const { status, commit = {}, releaseUrl, tags = [], ...rest } = deployment || {};
    const { telegram = {}, dryRun = false } = options || {};
    if (!STATUSES.includes(status)) {
        throw new Error(`Error: Invalid release status "${status}". Valid statuses: ${STATUSES.join(', ')}`);
    }
    if (rest.releaseType) {
        checkReleaseType(rest.releaseType);
    }
    if (rest.environment) {
        checkEnvironment(rest.environment);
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
        releaseType: rest.releaseType,
        environment: rest.environment,
        releaseUrl: releaseUrl && checkReleaseUrl(releaseUrl.url, releaseUrl.style ?? "link"),
        tags: tags.join(" "),
        actor: rest.actor,
    };
    if (telegram.threadId !== undefined) {
        config.threadId = parseThreadId(String(telegram.threadId), "telegram.threadId");
    }
    if (telegram.threadMap) {
        config.threadMap = parseThreadMap(Object.entries(telegram.threadMap).map(([key, id]) => `${key}:${id}`).join(" "));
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
        commitMessage: commit.message,
        shortCommit: commit.sha,
        headCommit: commit.sha,
        prevCommit: rest.previousCommit,
        repoUrl: rest.repositoryUrl,
        run: rest.run,
        failedStep: rest.failedStep,
    };
    // The key is redacted raw, trimmed, URL-encoded and base64-encoded.
    const secrets = apiKey
        ? [...collectSecrets({ TELEGRAM_BOT_API_KEY: telegram.botApiKey }), Buffer.from(apiKey, "utf-8").toString("base64")]
            .sort((a, b) => b.length - a.length)
        : [];
    return deliver(context, config, { apiKey, secrets, ...internals });
};
