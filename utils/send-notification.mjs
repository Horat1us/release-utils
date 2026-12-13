#!/usr/bin/env node

import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

const TELEGRAM_BOT_PATH_PATTERN = /(\/bot)(\d+:[A-Za-z0-9_-]+)/g;
const AUTH_HEADER_PATTERN = /((?:proxy-)?authorization\s*[:=]\s*(?:basic|bearer|token)\s+)([^\s'"\\,;]+)/gi;

export const collectSecrets = (env = process.env) => {
    const candidates = new Set();

    const add = (value) => {
        if (typeof value === "string" && value.length > 0) {
            candidates.add(value);
        }
    };

    for (const botApiKey of [env.TELEGRAM_BOT_API_KEY, env.BOT_API_KEY]) {
        if (typeof botApiKey === "string" && botApiKey.trim().length > 0) {
            const trimmed = botApiKey.trim();
            add(botApiKey);
            add(trimmed);
            add(encodeURIComponent(trimmed));
        }
    }

    const githubToken = env.GITHUB_AUTH_TOKEN;
    if (typeof githubToken === "string" && githubToken.trim().length > 0) {
        const trimmed = githubToken.trim();
        add(githubToken);
        add(trimmed);
        add(Buffer.from(githubToken, "utf-8").toString("base64"));
        add(Buffer.from(trimmed, "utf-8").toString("base64"));
    }

    return Array.from(candidates).sort((a, b) => b.length - a.length);
};

export const redactSecrets = (input, secrets = collectSecrets()) => {
    let text = typeof input === "string" ? input : String(input);

    for (const secret of secrets) {
        if (secret) {
            text = text.split(secret).join("[REDACTED]");
        }
    }

    return text
        .replace(TELEGRAM_BOT_PATH_PATTERN, "$1[REDACTED]")
        .replace(AUTH_HEADER_PATTERN, "$1[REDACTED]");
};

export const createSafeHttpError = (context, error, secrets = collectSecrets()) => {
    let message;

    if (error && error.response) {
        const { status, statusText, data } = error.response;
        const detail = data && typeof data === "object"
            ? (typeof data.description === "string" ? data.description
                : (typeof data.message === "string" ? data.message : ""))
            : "";
        const statusPart = `HTTP ${status}${statusText ? ` ${statusText}` : ""}`;
        message = `${context} failed (${statusPart})${detail ? `: ${detail}` : ""}`;
    } else {
        const code = error && typeof error.code === "string" ? error.code : "";
        const detail = error && typeof error.message === "string" && error.message.length > 0
            ? error.message
            : "Unknown error";
        message = `${context} failed${code ? ` (${code})` : ""}: ${detail}`;
    }

    return new Error(redactSecrets(message, secrets));
};

export const formatErrorForLog = (error, secrets = collectSecrets()) => {
    if (error instanceof Error) {
        const summary = error.stack || `${error.name}: ${error.message}`;
        return redactSecrets(summary, secrets);
    }
    return redactSecrets(String(error), secrets);
};

const REQUEST_TIMEOUT_MS = 10_000;
const TRANSIENT_CODES = [
    "ECONNRESET", "ECONNABORTED", "ETIMEDOUT", "ECONNREFUSED", "EAI_AGAIN", "ENOTFOUND", "EPIPE",
    "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT",
];
const BACKOFF_MS = [1000, 3000];
const MAX_SERVER_WAIT_MS = 30_000;

// Reads a TELEGRAM_* variable, falling back to its legacy name until 6.0.0. Warnings name variables, never values.
const readTelegramVariable = (env, name, legacyName, required = true) => {
    const value = (env[name] || "").trim();
    const legacyValue = (env[legacyName] || "").trim();
    if (value && legacyValue) {
        console.warn(`Warning: both ${name} and deprecated ${legacyName} are set; using ${name}. Remove ${legacyName} before 6.0.0.`);
    } else if (legacyValue) {
        console.warn(`Warning: ${legacyName} is deprecated and will be removed in 6.0.0; use ${name} instead.`);
    }
    if (!value && !legacyValue && required) {
        throw new Error(`Missing required environment variable ${name}`);
    }
    return value || legacyValue || undefined;
};

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// fetch reports network failures as "fetch failed" with the real code on `cause`, and a timeout as a
// TimeoutError. Keep only the code and message, so no URL, header or cause reaches the caller.
const toNetworkError = (error) => {
    if (error && error.name === "TimeoutError") {
        return Object.assign(new Error(`timeout of ${REQUEST_TIMEOUT_MS}ms exceeded`), { code: "ETIMEDOUT" });
    }
    const source = error && error.cause instanceof Error ? error.cause : error;
    const message = source && typeof source.message === "string" ? source.message : "Unknown error";
    return Object.assign(new Error(message), { code: source ? source.code : undefined });
};

// Resolves with the parsed JSON body; a non-2xx status rejects with a plain `response` for retries and logs.
const requestJson = async (url, init) => {
    let response;
    let text;
    try {
        response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        text = await response.text();
    } catch (error) {
        throw toNetworkError(error);
    }

    let data = text;
    try {
        data = JSON.parse(text);
    } catch {}

    if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`);
        error.response = {
            status: response.status,
            statusText: response.statusText,
            headers: Object.fromEntries(response.headers),
            data,
        };
        throw error;
    }
    return data;
};

const isTransientError = (error) => {
    const status = error && error.response && error.response.status;
    if (status) {
        return status === 429 || status >= 500;
    }
    return Boolean(error) && TRANSIENT_CODES.includes(error.code);
};

const getServerWaitMs = (error) => {
    const response = error && error.response;
    const seconds = Number.parseInt(
        response?.data?.parameters?.retry_after ?? response?.headers?.["retry-after"],
        10
    );
    return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
};

export const withRetry = async (context, request, { attempts = 3, sleep = defaultSleep, secrets } = {}) => {
    for (let attempt = 1; ; attempt++) {
        try {
            return await request();
        } catch (error) {
            if (!isTransientError(error)) {
                throw createSafeHttpError(context, error, secrets);
            }
            const delay = getServerWaitMs(error) ?? BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length) - 1];
            if (attempt >= attempts || delay > MAX_SERVER_WAIT_MS) {
                const wrapped = createSafeHttpError(context, error, secrets);
                wrapped.transient = true;
                throw wrapped;
            }
            const reason = error.response ? `HTTP ${error.response.status}` : error.code;
            console.warn(`${context}: attempt ${attempt}/${attempts} failed (${reason}), retrying in ${delay / 1000}s`);
            await sleep(delay);
        }
    }
};

const RELEASE_TYPES = {
    'android': { emoji: '🤖' },
    'ios': { emoji: '🍎' },
    'web': { emoji: '🌐' },
    'backend': { emoji: '⚙️' },
    'internal': { emoji: '🔧' },
    'telegram': { emoji: '✈️' },
    'package': { emoji: '📦' }
};

const ENVIRONMENTS = {
    'dev': { emoji: '🛠️' },
    'test': { emoji: '🧪' },
    'staging': { emoji: '🔬' },
    'production': { emoji: '🚀' }
};

const SILENT_MODES = ['non-prod', 'never', 'on-success', 'always'];
const SILENT_ALIASES = { 'false': 'never', '0': 'never', 'true': 'always', '1': 'always' };
const NON_PRODUCTION = ['dev', 'test', 'staging'];
const URL_STYLES = ['link', 'button'];

// Telegram `disable_notification`: the message arrives without sound. Failures stay loud unless `always`.
const isSilent = (mode, isSucceed, environment) => mode === 'always'
    || (isSucceed && (mode === 'on-success' || (mode === 'non-prod' && NON_PRODUCTION.includes(environment))));

const parseArguments = (argv = process.argv) => {
    const args = argv.slice(2);
    const parsed = {};
    
    for (const arg of args) {
        if (arg.startsWith('--release-type=')) {
            parsed.releaseType = arg.split('=')[1];
        }
        if (arg.startsWith('--environment=')) {
            parsed.environment = arg.split('=')[1];
        }
        if (arg.startsWith('--tags=')) {
            parsed.tags = arg.split('=')[1];
        }
        if (arg.startsWith('--project=')) {
            parsed.project = arg.split('=')[1];
        }
        if (arg.startsWith('--url=')) {
            parsed.url = arg.slice('--url='.length);
        }
        if (arg.startsWith('--url-style=')) {
            parsed.urlStyle = arg.split('=')[1];
        }
        if (arg === '--silent' || arg.startsWith('--silent=')) {
            parsed.silent = arg.split('=')[1] ?? 'always';
        }
        if (arg === '--dry-run') {
            parsed.dryRun = true;
        } else if (arg.startsWith('--dry-run=')) {
            throw new Error('Error: --dry-run does not take a value');
        }
    }
    
    return parsed;
};

const validateReleaseType = (releaseType) => {
    return releaseType in RELEASE_TYPES;
};

const getReleaseTypeTag = (releaseType) => {
    const config = RELEASE_TYPES[releaseType];
    return config ? `${config.emoji} #${releaseType}` : '';
};

const validateEnvironment = (environment) => {
    return environment in ENVIRONMENTS;
};

const getEnvironmentTag = (environment) => {
    const config = ENVIRONMENTS[environment];
    return config ? `${config.emoji} #${environment}` : '';
};

// One hashtag per name: other characters (`-`, `/`, `.`, spaces) become `_`; null when empty or all digits.
export const toHashtag = (value) => {
    const tag = String(value || "").normalize("NFC").replace(/^#+/, "").toLowerCase()
        .replace(/[^\p{L}\p{N}_]+/gu, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
    return tag && !/^\d+$/.test(tag) ? `#${tag}` : null;
};

const COMMIT_SHA_IN_URL = /\/commit\/([0-9a-f]{7,40})/i;

// `42s`, `2m 14s` or `1h 5m`.
const formatDuration = (ms) => {
    const seconds = Math.floor(ms / 1000);
    if (seconds < 60) {
        return `${seconds}s`;
    }
    return seconds < 3600
        ? `${Math.floor(seconds / 60)}m ${seconds % 60}s`
        : `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m`;
};

// One git call for the commit's SHA, author and whole message. `--end-of-options` keeps a value from the
// environment from being read as a git option. Throws when git, the repository or the commit is unavailable.
const readGitCommit = (ref, cwd) => {
    const [sha, author, message] = execFileSync(
        "git", ["log", "-1", "--format=%H%x00%an%x00%B", "--end-of-options", ref, "--"],
        { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
    ).split("\0");
    return { sha, author, message };
};

// In GitHub Actions, fills unset commit details from the local checkout; explicit values win. Never throws.
const withGitHubCommit = (env, cwd, readCommit) => {
    let commit = {};
    if (!(env.GITHUB_SHA && env.GIT_COMMIT_MESSAGE && env.GIT_COMMIT_AUTHOR)) {
        try {
            commit = readCommit(env.GITHUB_SHA || "HEAD", cwd) || {};
        } catch {
            console.warn("Warning: could not read the git commit (is the repository checked out?); sending without commit details");
        }
    }
    const sha = env.GITHUB_SHA || commit.sha;
    const url = sha && env.GITHUB_REPOSITORY
        ? `${env.GITHUB_SERVER_URL || "https://github.com"}/${env.GITHUB_REPOSITORY}/commit/${sha}`
        : undefined;
    return {
        ...env,
        GITHUB_SHA: sha,
        GIT_COMMIT_MESSAGE: env.GIT_COMMIT_MESSAGE || commit.message,
        GIT_COMMIT_AUTHOR: env.GIT_COMMIT_AUTHOR || commit.author,
        GIT_COMMIT_URL: env.GIT_COMMIT_URL || url,
    };
};

export const sendNotification = async ({
    env = process.env,
    argv = process.argv,
    cwd = process.cwd(),
    telegramApiBaseUrl = "https://api.telegram.org",
    githubApiBaseUrl = "https://api.github.com",
    sleep = defaultSleep,
    now = Date.now,
    readCommit = readGitCommit,
} = {}) => {
    const args = parseArguments(argv);
    // Also under --dry-run: the lookup is local and read-only, so the preview matches a real run.
    if (env.GITHUB_ACTIONS === "true") {
        env = withGitHubCommit(env, cwd, readCommit);
    }
    const secrets = collectSecrets(env);
    // Under --dry-run nothing is sent: no bot key is needed, and a missing chat ID is left out of the payload.
    const apiKey = readTelegramVariable(env, "TELEGRAM_BOT_API_KEY", "BOT_API_KEY", !args.dryRun);
    const chatId = readTelegramVariable(env, "TELEGRAM_CHAT_ID", "CHAT_ID", !args.dryRun);

    // CLI, then the process environment (never env.json), then `non-prod`. An empty value counts as unset.
    const silentValue = args.silent || (env.TELEGRAM_SILENT || "").trim() || "non-prod";
    const silentMode = SILENT_ALIASES[silentValue] || silentValue;
    if (!SILENT_MODES.includes(silentMode)) {
        throw new Error(`Error: Invalid silent mode "${silentValue}". Valid modes: ${SILENT_MODES.join(', ')}, true, false, 1, 0`);
    }

    const validTypesList = Object.keys(RELEASE_TYPES).join('|');

    const resolveReleaseType = (fromEnvJson) => {
        const type = fromEnvJson || args.releaseType || env.RELEASE_TYPE;
        if (!type) {
            console.warn(`Warning: --release-type argument is available. Usage: --release-type=${validTypesList}`);
        } else if (!validateReleaseType(type)) {
            throw new Error(`Error: Invalid release type "${type}". Valid types: ${Object.keys(RELEASE_TYPES).join(', ')}`);
        }
        return type;
    };

    const resolveEnvironment = (fromEnvJson) => {
        const resolvedEnv = fromEnvJson || args.environment || env.RELEASE_ENVIRONMENT;
        if (resolvedEnv && !validateEnvironment(resolvedEnv)) {
            throw new Error(`Error: Invalid environment "${resolvedEnv}". Valid environments: ${Object.keys(ENVIRONMENTS).join(', ')}`);
        }
        return resolvedEnv;
    };

    // The release URL as `link` or `button`, from env.json, then the flag, then the variable.
    const resolveReleaseUrl = (fromEnvJson = {}) => {
        const url = fromEnvJson.RELEASE_URL || args.url || env.RELEASE_URL;
        const style = fromEnvJson.RELEASE_URL_STYLE || args.urlStyle || env.RELEASE_URL_STYLE || 'link';
        if (!URL_STYLES.includes(style)) {
            throw new Error(`Error: Invalid release URL style "${style}". Valid styles: ${URL_STYLES.join(', ')}`);
        }
        let protocol;
        try {
            protocol = url && new URL(url).protocol;
        } catch {}
        if (url && protocol !== 'http:' && protocol !== 'https:') {
            throw new Error('Error: Invalid release URL: use an http:// or https:// URL');
        }
        return url ? { url, style } : undefined;
    };

    const getVariables = async () => {
        const environment = await fs.promises.readFile(path.resolve(cwd, "./env.json"), "utf8");

        const variables = JSON.parse(environment);

        // META_VERSION from env.json, else meta.json's version; a missing or invalid meta.json changes nothing.
        try {
            const { version } = JSON.parse(await fs.promises.readFile(path.resolve(cwd, "./meta.json"), "utf8"));
            if (!variables.META_VERSION && typeof version === "string" && version) {
                variables.META_VERSION = version;
            }
        } catch (err) {}

        return variables;
    }

    function validateResponse(data) {
        if (data && data.ok) {
            return Promise.resolve(data.result);
        }
        const description = data && typeof data.description === "string"
            ? data.description
            : "Unknown Telegram API error";
        return Promise.reject(
            new Error(redactSecrets(`Telegram sendMessage failed: ${description}`, secrets))
        );
    }

    async function sendMessage({ message, silent, replyMarkup }) {
        const payload = {
            "chat_id": chatId,
            "parse_mode": "HTML",
            "text": message,
            "link_preview_options": { "is_disabled": true },
            "disable_notification": silent || undefined,
            "reply_markup": replyMarkup,
        };
        if (args.dryRun) {
            console.log(redactSecrets(JSON.stringify(payload, null, 2), secrets));
            return { dryRun: true, payload };
        }

        const url = `${telegramApiBaseUrl.replace(/\/+$/, "")}/bot${apiKey}/sendMessage`;

        const data = await withRetry("Telegram sendMessage", () => requestJson(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        }), { sleep, secrets });

        return validateResponse(data);
    }

    /**
     * @param {string} authToken
     * @param {string} commitSha
     * @param {string} repoOwner
     * @param {string} repoName
     */
    const getCommitInfo = async (authToken, commitSha, repoOwner, repoName) => {
        const url = githubApiBaseUrl.replace(/\/+$/, "")
            + "/repos/" + encodeURIComponent(repoOwner) + "/" + encodeURIComponent(repoName)
            + "/git/commits/" + encodeURIComponent(commitSha);

        const auth = Buffer.from(authToken, "utf-8");
        const tokenSecrets = collectSecrets({ ...env, GITHUB_AUTH_TOKEN: authToken });

        const init = {
            headers: {
                "Authorization": "Basic " + auth.toString("base64"),
            },
        };

        return await withRetry("GitHub getCommitInfo", () => requestJson(url, init), {
            sleep,
            secrets: tokenSecrets,
        });
    }

    /**
     * Escapes HTML special characters to prevent formatting issues
     * @param {string} text
     * @returns {string}
     */
    function escapeHtml(text) {
        return text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    /**
     * @param {"aws" | "github"} source
     * @param {Object<string, string>} [variables]
     * @param {string} [releaseType]
     * @param {string} [environment]
     * @param {{ url: string, style: string }} [releaseUrl]
     */
    async function getMessage(source, variables, releaseType, environment, releaseUrl) {
        let project,
            isSucceed,
            commitId,
            shortCommit,
            githubToken,
            repoOwner,
            repoName,
            url,
            author,
            commitMessage,
            buildNumber,
            buildUrl,
            branch,
            tag,
            duration,
            runLink,
            repoUrl,
            headCommit,
            prevCommit;

        switch (source) {
            case "aws": {
                isSucceed = variables.CODEBUILD_BUILD_SUCCEEDING === "1";
                project = (variables.CODEBUILD_PROJECT || "").split(":")[0];

                commitId = variables.CODEBUILD_RESOLVED_SOURCE_VERSION;
                githubToken = env.GITHUB_AUTH_TOKEN;
                repoOwner = env.REPO_OWNER;
                repoName = env.REPO_NAME;
                if (commitId && githubToken && repoOwner && repoName) {
                    try {
                        const response = await getCommitInfo(githubToken, commitId, repoOwner, repoName);

                        url = response.html_url;
                        author = response.author?.name;
                        commitMessage = response.message;
                    } catch (error) {
                        const reason = redactSecrets(error.message, secrets);
                        console.warn(`Warning: ${reason}; falling back to CODEBUILD_GIT_MESSAGE / CODEBUILD_GIT_AUTHOR`);
                    }
                }
                if (!(author && commitMessage) && variables.CODEBUILD_GIT_MESSAGE && variables.CODEBUILD_GIT_AUTHOR) {
                    commitMessage = variables.CODEBUILD_GIT_MESSAGE;
                    author = variables.CODEBUILD_GIT_AUTHOR;
                }

                shortCommit = variables.CODEBUILD_GIT_SHORT_COMMIT || commitId || variables.CODEBUILD_GIT_COMMIT;
                buildNumber = variables.CODEBUILD_BUILD_NUMBER;
                buildUrl = variables.CODEBUILD_BUILD_URL;

                branch = variables.CODEBUILD_GIT_BRANCH === "HEAD" ? undefined : variables.CODEBUILD_GIT_BRANCH;
                tag = variables.CODEBUILD_GIT_TAG;
                const elapsed = now() - Number(variables.CODEBUILD_START_TIME);
                if (elapsed >= 0 && elapsed < 24 * 60 * 60 * 1000) {
                    duration = formatDuration(elapsed);
                }
                if (repoOwner && repoName) {
                    repoUrl = `https://github.com/${repoOwner}/${repoName}`;
                }
                headCommit = commitId || variables.CODEBUILD_GIT_COMMIT;
                prevCommit = variables.CODEBUILD_WEBHOOK_PREV_COMMIT;
                break;
            }

            case "github":
                isSucceed = !Number(env.FAILURE);
                project = env.GITHUB_REPOSITORY;
                url = env.GIT_COMMIT_URL;
                author = env.GIT_COMMIT_AUTHOR;
                commitMessage = env.GIT_COMMIT_MESSAGE;
                shortCommit = env.GITHUB_SHA;

                if (env.GITHUB_REF_TYPE === "tag") {
                    tag = env.GITHUB_REF_NAME;
                } else {
                    branch = env.GITHUB_REF_NAME;
                }
                repoUrl = `${env.GITHUB_SERVER_URL || "https://github.com"}/${env.GITHUB_REPOSITORY}`;
                if (env.GITHUB_RUN_ID) {
                    const runUrl = `${repoUrl}/actions/runs/${env.GITHUB_RUN_ID}`;
                    const runNumber = env.GITHUB_RUN_NUMBER ? ` #${escapeHtml(env.GITHUB_RUN_NUMBER)}` : "";
                    runLink = `<a href="${escapeHtml(runUrl)}">GitHub Actions${runNumber}</a>`;
                }
                headCommit = env.GITHUB_SHA;
                prevCommit = env.GITHUB_EVENT_BEFORE;
                break;
        }

        const fromEnvJson = variables || {};
        project = fromEnvJson.RELEASE_PROJECT || args.project || env.RELEASE_PROJECT || project;
        const urlCommit = url?.match(COMMIT_SHA_IN_URL)?.[1];
        shortCommit = (shortCommit || urlCommit)?.slice(0, 7);
        headCommit = headCommit || urlCommit;

        const statusTag = isSucceed ? "#success" : "#failed";
        const projectTag = toHashtag(project);
        const version = (variables && variables.META_VERSION) || tag;
        const header = `${isSucceed ? "✅" : "🛑"} ${statusTag} · <b>${projectTag || escapeHtml(project)}</b>`
            + (version ? ` <code>${escapeHtml(String(version))}</code>` : "");

        const facets = [getReleaseTypeTag(releaseType), getEnvironmentTag(environment)].filter(Boolean);
        const seen = new Set([statusTag, projectTag, ...facets.map((facet) => facet.split(" ")[1])]);
        const tags = fromEnvJson.RELEASE_TAGS || args.tags || env.RELEASE_TAGS || "";
        for (const tag of tags.split(/[\s,]+/).map(toHashtag)) {
            if (tag && !seen.has(tag)) {
                seen.add(tag);
                facets.push(tag);
            }
        }

        const commitLine = [];
        if (branch) {
            commitLine.push(`<code>${escapeHtml(branch)}</code>`);
        }
        if (shortCommit && url) {
            commitLine.push(`<a href="${escapeHtml(url)}">${escapeHtml(shortCommit)}</a>`);
        }
        if (author) {
            commitLine.push(`👤 ${toHashtag(author) || escapeHtml(author)}`);
        }

        const text = (commitMessage || "").replace(/\r\n/g, "\n").trim();
        const shortenedText = text.length > 3000
            ? `${text.slice(0, 2999).replace(/[\uD800-\uDBFF]$/, '')}…`
            : text;
        const [subject, ...bodyLines] = shortenedText.split("\n");
        const body = bodyLines.join("\n").trim();

        const ciLine = [];
        if (buildNumber && buildUrl) {
            ciLine.push(`AWS <a href="${escapeHtml(buildUrl)}">CodeBuild #${escapeHtml(String(buildNumber))}</a>`
                + (duration ? ` (${duration})` : ""));
        }
        if (runLink) {
            ciLine.push(runLink);
        }
        if (repoUrl && headCommit && prevCommit && !/^0+$/.test(prevCommit) && prevCommit !== headCommit) {
            ciLine.push(`<a href="${escapeHtml(`${repoUrl}/compare/${prevCommit}...${headCommit}`)}">Diff</a>`);
        }
        if (releaseUrl?.style === 'link') {
            ciLine.push(`<a href="${escapeHtml(releaseUrl.url)}">Open</a>`);
        }

        const message = [
            header,
            facets.join(" · "),
            commitLine.join(" · "),
            escapeHtml(subject),
            body && `<blockquote expandable>${escapeHtml(body)}</blockquote>`,
            ciLine.join(" · "),
        ].filter(Boolean).join("\n");
        const replyMarkup = releaseUrl?.style === 'button'
            ? { "inline_keyboard": [[{ "text": "Open ↗", "url": releaseUrl.url }]] }
            : undefined;
        return { message, silent: isSilent(silentMode, isSucceed, environment), replyMarkup };
    }

    // GitHub Actions always uses GitHub mode, so a failed git lookup only leaves the commit details out.
    if (env.GITHUB_REPOSITORY && (env.GITHUB_ACTIONS === "true"
        || (env.GIT_COMMIT_MESSAGE && env.GIT_COMMIT_AUTHOR && env.GIT_COMMIT_URL))) {

        const message = await getMessage("github", undefined, resolveReleaseType(), resolveEnvironment(), resolveReleaseUrl());
        return await sendMessage(message);
    }

    const variables = await getVariables();
    const message = await getMessage("aws", variables, resolveReleaseType(variables.RELEASE_TYPE), resolveEnvironment(variables.RELEASE_ENVIRONMENT), resolveReleaseUrl(variables));
    return await sendMessage(message);
}

const isDirectExecution = () => {
    if (!process.argv[1]) {
        return false;
    }
    try {
        return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
    } catch {
        return false;
    }
};

if (isDirectExecution()) {
    sendNotification()
        .then(() => process.exit(0))
        .catch(error => {
            if (error && error.transient === true) {
                console.warn(`Warning: notification not sent after retries: ${redactSecrets(error.message)}`);
                process.exit(0);
            }
            console.error(formatErrorForLog(error));
            process.exit(-1);
        });
}
