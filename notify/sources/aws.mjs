import * as fs from "fs";
import * as path from "path";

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
 * @param {Object<string, string>} variables
 * @param {Object<string, string>} env
 * @param {{ now: Function }} options
 * @returns {DeployContext}
 */
export function loadContext(variables, env, { now }) {
    const status = variables.CODEBUILD_BUILD_SUCCEEDING === "1" ? "success" : "failed";
    const project = env.REPO_NAME || (variables.CODEBUILD_PROJECT || "").split(":")[0];
    let durationMs, repoUrl;

    const commitId = variables.CODEBUILD_RESOLVED_SOURCE_VERSION;
    const repoOwner = env.REPO_OWNER;
    const repoName = env.REPO_NAME;
    const author = variables.CODEBUILD_GIT_AUTHOR;
    const commitMessage = variables.CODEBUILD_GIT_MESSAGE;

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
        status, organization: repoOwner, project, version: variables.META_VERSION, tag, branch, author, commitMessage,
        shortCommit, headCommit, prevCommit, repoUrl,
        // A link needs both the number and the URL.
        run: buildNumber && buildUrl ? { provider: "AWS", label: "CodeBuild", number: buildNumber, url: buildUrl, durationMs } : undefined,
    };
}
