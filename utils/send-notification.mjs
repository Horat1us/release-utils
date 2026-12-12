#!/usr/bin/env node

import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import axios from "axios";

const TELEGRAM_BOT_PATH_PATTERN = /(\/bot)([^/\s'"\\]+)(?=\/|\s|$|['"\\])/gi;
const AUTH_HEADER_PATTERN = /((?:proxy-)?authorization\s*[:=]\s*(?:basic|bearer|token)\s+)([^\s'"\\,;]+)/gi;

export const collectSecrets = (env = process.env) => {
    const candidates = new Set();

    const add = (value) => {
        if (typeof value === "string" && value.length > 0) {
            candidates.add(value);
        }
    };

    const botApiKey = env.BOT_API_KEY;
    if (typeof botApiKey === "string" && botApiKey.trim().length > 0) {
        const trimmed = botApiKey.trim();
        add(botApiKey);
        add(trimmed);
        add(encodeURIComponent(trimmed));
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

const RELEASE_TYPES = {
    'android': { emoji: '🤖', label: 'Mobile Android' },
    'ios': { emoji: '🍎', label: 'Mobile iOS' },
    'web': { emoji: '🌐', label: 'Web' },
    'backend': { emoji: '⚙️', label: 'Backend' },
    'internal': { emoji: '🔧', label: 'Internal' },
    'telegram': { emoji: '✈️', label: 'Telegram' }
};

const ENVIRONMENTS = {
    'dev': { emoji: '🛠️', label: 'Development' },
    'test': { emoji: '🧪', label: 'Test' },
    'staging': { emoji: '🔬', label: 'Staging' },
    'production': { emoji: '🚀', label: 'Production' }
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
    }
    
    return parsed;
};

const validateReleaseType = (releaseType) => {
    return releaseType in RELEASE_TYPES;
};

const getReleaseTypeEmoji = (releaseType) => {
    const config = RELEASE_TYPES[releaseType];
    return config ? `${config.emoji} [${config.label}]` : '';
};

const validateEnvironment = (environment) => {
    return environment in ENVIRONMENTS;
};

const getEnvironmentLabel = (environment) => {
    const config = ENVIRONMENTS[environment];
    return config ? `${config.emoji} ${config.label}` : '';
};

export const sendNotification = async ({
    env = process.env,
    argv = process.argv,
    cwd = process.cwd(),
    telegramApiBaseUrl = "https://api.telegram.org",
    githubApiBaseUrl = "https://api.github.com",
    httpClient = axios,
} = {}) => {
    const args = parseArguments(argv);
    const secrets = collectSecrets(env);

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

    const getVariables = async () => {
        const environment = await fs.promises.readFile(path.resolve(cwd, "./env.json"), "utf8");

        const variables = JSON.parse(environment);

        try {
            await fs.promises.access(path.resolve(cwd, "./meta.json"), fs.constants.F_OK)

            const meta = await fs.promises.readFile(path.resolve(cwd, "./meta.json"), "utf8");

            variables.META_VERSION = JSON.parse(meta).version;
        } catch (err) {}

        return variables;
    }

    function validateResponse(response) {
        if (response.data && response.data.ok) {
            return Promise.resolve(response.data.result);
        }
        const description = response.data && typeof response.data.description === "string"
            ? response.data.description
            : "Unknown Telegram API error";
        return Promise.reject(
            new Error(redactSecrets(`Telegram sendMessage failed: ${description}`, secrets))
        );
    }

    async function sendMessage(message) {
        const apiKey = (env.BOT_API_KEY || "").trim();
        const url = `${telegramApiBaseUrl.replace(/\/+$/, "")}/bot${apiKey}/sendMessage`;

        let response;
        try {
            response = await httpClient.post(url, {
                "chat_id": env.CHAT_ID,
                "parse_mode": "HTML",
                "text": message,
            });
        } catch (error) {
            throw createSafeHttpError("Telegram sendMessage", error, secrets);
        }

        return validateResponse(response);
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

        const config = {
            headers: {
                "Authorization": "Basic " + auth.toString("base64"),
            }
        };

        try {
            const response = await httpClient.get(url, config);
            return response.data;
        } catch (error) {
            throw createSafeHttpError("GitHub getCommitInfo", error, tokenSecrets);
        }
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
     */
    async function getMessage(source, variables, releaseType, environment) {
        let project,
            isSucceed,
            commitId,
            githubToken,
            repoOwner,
            repoName,
            url,
            author,
            commitMessage,
            buildNumber,
            buildUrl;

        switch (source) {
            case "aws":
                isSucceed = variables.CODEBUILD_BUILD_SUCCEEDING === "1";
                project = (variables.CODEBUILD_PROJECT || "").split(":")[0];

                commitId = variables.CODEBUILD_RESOLVED_SOURCE_VERSION;
                githubToken = env.GITHUB_AUTH_TOKEN;
                repoOwner = env.REPO_OWNER;
                repoName = env.REPO_NAME;
                if (commitId && githubToken && repoOwner && repoName) {
                    const response = await getCommitInfo(githubToken, commitId, repoOwner, repoName);

                    url = response.html_url;
                    author = response.author.name;
                    commitMessage = response.message;
                } else if (variables.CODEBUILD_GIT_MESSAGE && variables.CODEBUILD_GIT_AUTHOR) {
                    commitMessage = variables.CODEBUILD_GIT_MESSAGE;
                    author = variables.CODEBUILD_GIT_AUTHOR;
                }

                buildNumber = variables.CODEBUILD_BUILD_NUMBER;
                buildUrl = variables.CODEBUILD_BUILD_URL;
                break;

            case "github":
                isSucceed = !Number(env.FAILURE);
                project = env.GITHUB_REPOSITORY;
                url = env.GIT_COMMIT_URL;
                author = env.GIT_COMMIT_AUTHOR;
                commitMessage = env.GIT_COMMIT_MESSAGE;
                break;
        }

        const releaseTypeEmoji = releaseType ? getReleaseTypeEmoji(releaseType) : '';
        let message = `${isSucceed ? "✅" : "🛑"}\t<b>Project ${escapeHtml(project)}</b>. ${releaseTypeEmoji}`;

        if (environment) {
            message += `\nEnvironment: ${getEnvironmentLabel(environment)}.`;
        }

        if (variables && variables.META_VERSION) {
            message += `\nVersion: ${variables.META_VERSION}.`;
        }

        if (author && commitMessage) {
            const escapedAuthor = escapeHtml(author);
            const shortenedCommitMessage = commitMessage.length > 3000
                ? `${commitMessage.slice(0, 2999).replace(/[\uD800-\uDBFF]$/, '')}…`
                : commitMessage;
            const escapedCommitMessage = escapeHtml(shortenedCommitMessage);

            if (url) {
                message += `\n<a href="${url}">Commit</a>`;
            } else {
                message += "\nCommit";
            }
            message += `. Author: ${escapedAuthor}.\n<blockquote expandable>${escapedCommitMessage}</blockquote>`;
        }

        if (buildNumber && buildUrl) {
            message += `\nAWS <a href="${buildUrl}">CodeBuild #${buildNumber}</a>.`;
        }

        return message;
    }

    if (env.GIT_COMMIT_MESSAGE
        && env.GIT_COMMIT_AUTHOR
        && env.GIT_COMMIT_URL
        && env.GITHUB_REPOSITORY) {

        const message = await getMessage("github", undefined, resolveReleaseType(), resolveEnvironment());
        return await sendMessage(message);
    }

    const variables = await getVariables();
    const message = await getMessage("aws", variables, resolveReleaseType(variables.RELEASE_TYPE), resolveEnvironment(variables.RELEASE_ENVIRONMENT));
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
            console.error(formatErrorForLog(error));
            process.exit(-1);
        });
}
