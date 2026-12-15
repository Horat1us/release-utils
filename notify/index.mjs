#!/usr/bin/env node

import * as fs from "fs";
import { fileURLToPath } from "url";
import { redactSecrets, formatErrorForLog } from "../utils/redact.mjs";
import { sleep as defaultSleep } from "../utils/http.mjs";
import { collectSecrets, parseArguments, resolveTelegramConfig, resolveReleaseConfig } from "./config.mjs";
import { buildPayload } from "./format.mjs";
import { sendMessage } from "./telegram.mjs";
import { readVariables, loadContext as loadAwsContext } from "./sources/aws.mjs";
import { readGitCommit, withGitHubCommit, loadContext as loadGitHubContext } from "./sources/github.mjs";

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
    // The commit to report replaces GITHUB_SHA everywhere: git lookup, hash, link and Diff. AWS CodeBuild mode ignores it.
    const commit = args.commit || env.RELEASE_COMMIT;
    if (commit) {
        env = { ...env, GITHUB_SHA: commit };
    }
    // Also under --dry-run: the lookup is local and read-only, so the preview matches a real run.
    if (env.GITHUB_ACTIONS === "true") {
        env = withGitHubCommit(env, cwd, readCommit);
    }
    const secrets = collectSecrets(env);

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

    // A skipped run sends nothing, so it needs no Telegram credentials.
    if (release.status === "skipped") {
        console.log("Release status is skipped: no notification sent");
        return { skipped: true };
    }
    const telegram = resolveTelegramConfig(args, env);

    const payload = buildPayload({ ...context, status: release.status ?? context.status }, { ...telegram, ...release });
    return await sendMessage(payload, { apiKey: telegram.apiKey, dryRun: telegram.dryRun, telegramApiBaseUrl, sleep, secrets });
}

const isDirectExecution = (metaUrl) => {
    if (!process.argv[1]) {
        return false;
    }
    try {
        return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(metaUrl));
    } catch {
        return false;
    }
};

const runCli = () => {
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
};

if (isDirectExecution(import.meta.url)) {
    runCli();
}
