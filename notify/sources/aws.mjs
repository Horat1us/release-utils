import * as fs from "fs";
import * as path from "path";
import { redactSecrets as redact } from "../../utils/redact.mjs";
import { requestJson, withRetry as retry } from "../../utils/http.mjs";
import { collectSecrets } from "../config.mjs";

export const readVariables = async (cwd) => {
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
export async function loadContext(variables, env, { githubApiBaseUrl, sleep, now, secrets }) {
    const status = variables.CODEBUILD_BUILD_SUCCEEDING === "1" ? "success" : "failed";
    const project = env.REPO_NAME || (variables.CODEBUILD_PROJECT || "").split(":")[0];
    let commitUrl, author, commitMessage, durationMs, repoUrl;

    const commitId = variables.CODEBUILD_RESOLVED_SOURCE_VERSION;
    const githubToken = env.GITHUB_AUTH_TOKEN;
    if ((githubToken || "").trim()) {
        console.warn("Warning: GITHUB_AUTH_TOKEN is deprecated: the GitHub commit lookup will be removed. "
            + "Take the commit from git history in env.json (codebuild-export-git-env: CODEBUILD_GIT_MESSAGE and CODEBUILD_GIT_AUTHOR) or from the CodePipeline handler.");
    }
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
    // Keep author and message from the same commit when the checkout differs from the build source.
    const completeFallback = variables.CODEBUILD_GIT_MESSAGE && variables.CODEBUILD_GIT_AUTHOR;
    if ((!author && !commitMessage) || (completeFallback && !(author && commitMessage))) {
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
        status, organization: repoOwner, project, version: variables.META_VERSION, tag, branch, commitUrl, author, commitMessage,
        shortCommit, headCommit, prevCommit, repoUrl,
        // A link needs both the number and the URL.
        run: buildNumber && buildUrl ? { provider: "AWS", label: "CodeBuild", number: buildNumber, url: buildUrl, durationMs } : undefined,
    };
}
