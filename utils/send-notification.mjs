#!/usr/bin/env node

import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { redactSecrets as redact, createSafeHttpError as createError, formatErrorForLog as formatError } from "./redact.mjs";
import { requestJson, withRetry as retry, sleep as defaultSleep } from "./http.mjs";

// Keep the 5.x import path with the default secrets; removed in 6.0.0.
export const redactSecrets = (input, secrets = collectSecrets()) => redact(input, secrets);
export const createSafeHttpError = (context, error, secrets = collectSecrets()) => createError(context, error, secrets);
export const formatErrorForLog = (error, secrets = collectSecrets()) => formatError(error, secrets);
export const withRetry = (context, request, options = {}) => retry(context, request, { ...options, secrets: options.secrets ?? collectSecrets() });

// --- notify/config.mjs ---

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

const validateReleaseType = (releaseType) => {
    return releaseType in RELEASE_TYPES;
};

const validateEnvironment = (environment) => {
    return environment in ENVIRONMENTS;
};

// Under --dry-run nothing is sent: no bot key is needed, and a missing chat ID is left out of the payload.
const resolveTelegramConfig = (args, env) => {
    const apiKey = readTelegramVariable(env, "TELEGRAM_BOT_API_KEY", "BOT_API_KEY", !args.dryRun);
    const chatId = readTelegramVariable(env, "TELEGRAM_CHAT_ID", "CHAT_ID", !args.dryRun);

    // CLI, then the process environment (never env.json), then `non-prod`. An empty value counts as unset.
    const silentValue = args.silent || (env.TELEGRAM_SILENT || "").trim() || "non-prod";
    const silentMode = SILENT_ALIASES[silentValue] || silentValue;
    if (!SILENT_MODES.includes(silentMode)) {
        throw new Error(`Error: Invalid silent mode "${silentValue}". Valid modes: ${SILENT_MODES.join(', ')}, true, false, 1, 0`);
    }

    return { apiKey, chatId, silentMode, dryRun: args.dryRun };
};

const resolveReleaseType = (args, env, fromEnvJson) => {
    const validTypesList = Object.keys(RELEASE_TYPES).join('|');
    const type = fromEnvJson || args.releaseType || env.RELEASE_TYPE;
    if (!type) {
        console.warn(`Warning: --release-type argument is available. Usage: --release-type=${validTypesList}`);
    } else if (!validateReleaseType(type)) {
        throw new Error(`Error: Invalid release type "${type}". Valid types: ${Object.keys(RELEASE_TYPES).join(', ')}`);
    }
    return type;
};

const resolveEnvironment = (args, env, fromEnvJson) => {
    const resolvedEnv = fromEnvJson || args.environment || env.RELEASE_ENVIRONMENT;
    if (resolvedEnv && !validateEnvironment(resolvedEnv)) {
        throw new Error(`Error: Invalid environment "${resolvedEnv}". Valid environments: ${Object.keys(ENVIRONMENTS).join(', ')}`);
    }
    return resolvedEnv;
};

// The release URL as `link` or `button`, from env.json, then the flag, then the variable.
const resolveReleaseUrl = (args, env, fromEnvJson = {}) => {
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

const resolveReleaseConfig = (args, env, variables = {}) => {
    const releaseType = resolveReleaseType(args, env, variables.RELEASE_TYPE);
    const environment = resolveEnvironment(args, env, variables.RELEASE_ENVIRONMENT);
    const releaseUrl = resolveReleaseUrl(args, env, variables);
    const tags = variables.RELEASE_TAGS || args.tags || env.RELEASE_TAGS || "";
    const project = variables.RELEASE_PROJECT || args.project || env.RELEASE_PROJECT;
    return { releaseType, environment, releaseUrl, tags, project };
};

// --- notify/format.mjs ---

/**
 * What a CI source reports about a deploy. Raw values only; HTML is rendered by `buildPayload`.
 * @typedef {Object} DeployContext
 * @property {boolean} isSucceed
 * @property {string} [project]
 * @property {string} [version] META_VERSION only
 * @property {string} [tag]
 * @property {string} [branch]
 * @property {string} [commitUrl]
 * @property {string} [author]
 * @property {string} [commitMessage]
 * @property {string} [shortCommit]
 * @property {string} [headCommit]
 * @property {string} [prevCommit]
 * @property {string} [repoUrl]
 * @property {string} [buildNumber]
 * @property {string} [buildUrl]
 * @property {number} [durationMs]
 * @property {string} [runUrl]
 * @property {string} [runNumber]
 */

// One hashtag per name: other characters (`-`, `/`, `.`, spaces) become `_`; null when empty or all digits.
export const toHashtag = (value) => {
    const tag = String(value || "").normalize("NFC").replace(/^#+/, "").toLowerCase()
        .replace(/[^\p{L}\p{N}_]+/gu, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
    return tag && !/^\d+$/.test(tag) ? `#${tag}` : null;
};

const COMMIT_SHA_IN_URL = /\/commit\/([0-9a-f]{7,40})/i;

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

// Telegram `disable_notification`: the message arrives without sound. Failures stay loud unless `always`.
const isSilent = (mode, isSucceed, environment) => mode === 'always'
    || (isSucceed && (mode === 'on-success' || (mode === 'non-prod' && NON_PRODUCTION.includes(environment))));

const getReleaseTypeTag = (releaseType) => {
    const config = RELEASE_TYPES[releaseType];
    return config ? `${config.emoji} #${releaseType}` : '';
};

const getEnvironmentTag = (environment) => {
    const config = ENVIRONMENTS[environment];
    return config ? `${config.emoji} #${environment}` : '';
};

/**
 * @param {DeployContext} context
 * @param {{ chatId?: string, silentMode: string, releaseType?: string, environment?: string,
 *   releaseUrl?: { url: string, style: string }, tags: string, project?: string }} config
 */
function buildPayload(context, config) {
    const { chatId, silentMode, releaseType, environment, releaseUrl, tags } = config;
    let {
        isSucceed, project, version, tag, branch, commitUrl: url, author, commitMessage, shortCommit,
        headCommit, prevCommit, repoUrl, buildNumber, buildUrl, durationMs, runUrl, runNumber,
    } = context;

    project = config.project || project;
    const urlCommit = url?.match(COMMIT_SHA_IN_URL)?.[1];
    shortCommit = (shortCommit || urlCommit)?.slice(0, 7);
    headCommit = headCommit || urlCommit;

    const statusTag = isSucceed ? "#success" : "#failed";
    const projectTag = toHashtag(project);
    version = version || tag;
    const header = `${isSucceed ? "✅" : "🛑"} ${statusTag} · <b>${projectTag || escapeHtml(project)}</b>`
        + (version ? ` <code>${escapeHtml(String(version))}</code>` : "");

    const facets = [getReleaseTypeTag(releaseType), getEnvironmentTag(environment)].filter(Boolean);
    const seen = new Set([statusTag, projectTag, ...facets.map((facet) => facet.split(" ")[1])]);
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
            + (durationMs !== undefined ? ` (${formatDuration(durationMs)})` : ""));
    }
    if (runUrl) {
        const runSuffix = runNumber ? ` #${escapeHtml(runNumber)}` : "";
        ciLine.push(`<a href="${escapeHtml(runUrl)}">GitHub Actions${runSuffix}</a>`);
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
    return {
        "chat_id": chatId,
        "parse_mode": "HTML",
        "text": message,
        "link_preview_options": { "is_disabled": true },
        "disable_notification": isSilent(silentMode, isSucceed, environment) || undefined,
        "reply_markup": replyMarkup,
    };
}

// --- notify/sources/aws.mjs ---

const readVariables = async (cwd) => {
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
};

/**
 * @param {string} authToken
 * @param {string} commitSha
 * @param {string} repoOwner
 * @param {string} repoName
 * @param {{ env: Object<string, string>, githubApiBaseUrl: string, sleep: Function }} options
 */
const getCommitInfo = async (authToken, commitSha, repoOwner, repoName, { env, githubApiBaseUrl, sleep }) => {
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

    return await retry("GitHub getCommitInfo", () => requestJson(url, init), {
        sleep,
        secrets: tokenSecrets,
    });
};

/**
 * @param {Object<string, string>} variables
 * @param {Object<string, string>} env
 * @param {{ githubApiBaseUrl: string, sleep: Function, now: Function, secrets: string[] }} options
 * @returns {Promise<DeployContext>}
 */
async function loadAwsContext(variables, env, { githubApiBaseUrl, sleep, now, secrets }) {
    const isSucceed = variables.CODEBUILD_BUILD_SUCCEEDING === "1";
    const project = (variables.CODEBUILD_PROJECT || "").split(":")[0];
    let commitUrl, author, commitMessage, durationMs, repoUrl;

    const commitId = variables.CODEBUILD_RESOLVED_SOURCE_VERSION;
    const githubToken = env.GITHUB_AUTH_TOKEN;
    const repoOwner = env.REPO_OWNER;
    const repoName = env.REPO_NAME;
    if (commitId && githubToken && repoOwner && repoName) {
        try {
            const response = await getCommitInfo(githubToken, commitId, repoOwner, repoName, { env, githubApiBaseUrl, sleep });

            commitUrl = response.html_url;
            author = response.author?.name;
            commitMessage = response.message;
        } catch (error) {
            const reason = redact(error.message, secrets);
            console.warn(`Warning: ${reason}; falling back to CODEBUILD_GIT_MESSAGE / CODEBUILD_GIT_AUTHOR`);
        }
    }
    if (!(author && commitMessage) && variables.CODEBUILD_GIT_MESSAGE && variables.CODEBUILD_GIT_AUTHOR) {
        commitMessage = variables.CODEBUILD_GIT_MESSAGE;
        author = variables.CODEBUILD_GIT_AUTHOR;
    }

    const shortCommit = variables.CODEBUILD_GIT_SHORT_COMMIT || commitId || variables.CODEBUILD_GIT_COMMIT;
    const buildNumber = variables.CODEBUILD_BUILD_NUMBER;
    const buildUrl = variables.CODEBUILD_BUILD_URL;

    const branch = variables.CODEBUILD_GIT_BRANCH === "HEAD" ? undefined : variables.CODEBUILD_GIT_BRANCH;
    const tag = variables.CODEBUILD_GIT_TAG;
    const elapsed = now() - Number(variables.CODEBUILD_START_TIME);
    if (elapsed >= 0 && elapsed < 24 * 60 * 60 * 1000) {
        durationMs = elapsed;
    }
    if (repoOwner && repoName) {
        repoUrl = `https://github.com/${repoOwner}/${repoName}`;
    }
    const headCommit = commitId || variables.CODEBUILD_GIT_COMMIT;
    const prevCommit = variables.CODEBUILD_WEBHOOK_PREV_COMMIT;

    return {
        isSucceed, project, version: variables.META_VERSION, tag, branch, commitUrl, author, commitMessage,
        shortCommit, headCommit, prevCommit, repoUrl, buildNumber, buildUrl, durationMs,
    };
}

// --- notify/sources/github.mjs ---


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

/**
 * @param {Object<string, string>} env
 * @returns {DeployContext}
 */
function loadGitHubContext(env) {
    let tag, branch, runUrl;
    if (env.GITHUB_REF_TYPE === "tag") {
        tag = env.GITHUB_REF_NAME;
    } else {
        branch = env.GITHUB_REF_NAME;
    }
    const repoUrl = `${env.GITHUB_SERVER_URL || "https://github.com"}/${env.GITHUB_REPOSITORY}`;
    if (env.GITHUB_RUN_ID) {
        runUrl = `${repoUrl}/actions/runs/${env.GITHUB_RUN_ID}`;
    }
    return {
        isSucceed: !Number(env.FAILURE),
        project: env.GITHUB_REPOSITORY,
        tag,
        branch,
        commitUrl: env.GIT_COMMIT_URL,
        author: env.GIT_COMMIT_AUTHOR,
        commitMessage: env.GIT_COMMIT_MESSAGE,
        shortCommit: env.GITHUB_SHA,
        headCommit: env.GITHUB_SHA,
        prevCommit: env.GITHUB_EVENT_BEFORE,
        repoUrl,
        runUrl,
        runNumber: env.GITHUB_RUN_NUMBER,
    };
}

// --- notify/telegram.mjs ---

function validateResponse(data, secrets) {
    if (data && data.ok) {
        return Promise.resolve(data.result);
    }
    const description = data && typeof data.description === "string"
        ? data.description
        : "Unknown Telegram API error";
    return Promise.reject(
        new Error(redact(`Telegram sendMessage failed: ${description}`, secrets))
    );
}

async function sendMessage(payload, { apiKey, dryRun, telegramApiBaseUrl, sleep, secrets }) {
    if (dryRun) {
        console.log(redact(JSON.stringify(payload, null, 2), secrets));
        return { dryRun: true, payload };
    }

    const url = `${telegramApiBaseUrl.replace(/\/+$/, "")}/bot${apiKey}/sendMessage`;

    const data = await retry("Telegram sendMessage", () => requestJson(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
    }), { sleep, secrets });

    return validateResponse(data, secrets);
}

// --- notify/index.mjs ---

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
    const telegram = resolveTelegramConfig(args, env);

    let release, context;
    // GitHub Actions always uses GitHub mode, so a failed git lookup only leaves the commit details out.
    if (env.GITHUB_REPOSITORY && (env.GITHUB_ACTIONS === "true"
        || (env.GIT_COMMIT_MESSAGE && env.GIT_COMMIT_AUTHOR && env.GIT_COMMIT_URL))) {
        release = resolveReleaseConfig(args, env);
        context = loadGitHubContext(env);
    } else {
        const variables = await readVariables(cwd);
        release = resolveReleaseConfig(args, env, variables);
        context = await loadAwsContext(variables, env, { githubApiBaseUrl, sleep, now, secrets });
    }

    const payload = buildPayload(context, { ...telegram, ...release });
    return await sendMessage(payload, { apiKey: telegram.apiKey, dryRun: telegram.dryRun, telegramApiBaseUrl, sleep, secrets });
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
                console.warn(`Warning: notification not sent after retries: ${redactSecrets(error.message, collectSecrets())}`);
                process.exit(0);
            }
            console.error(formatErrorForLog(error, collectSecrets()));
            process.exit(-1);
        });
}
