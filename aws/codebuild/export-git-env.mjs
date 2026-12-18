#!/usr/bin/env node
// Prints allowlisted Git, AWS CodeBuild and release metadata as one JSON object, for env.json.
import { execFileSync } from "node:child_process";

// Output order. Derived keys are always present; the rest only when set in the environment.
const ALLOWED_KEYS = [
    "CI",
    "CODEBUILD",
    "CODEBUILD_ACCOUNT_ID",
    "CODEBUILD_BUILD_ID",
    "CODEBUILD_BUILD_NUMBER",
    "CODEBUILD_BUILD_SUCCEEDING",
    "CODEBUILD_BUILD_URL",
    "CODEBUILD_GIT_AUTHOR",
    "CODEBUILD_GIT_AUTHOR_EMAIL",
    "CODEBUILD_GIT_BRANCH",
    "CODEBUILD_GIT_COMMIT",
    "CODEBUILD_GIT_MESSAGE",
    "CODEBUILD_GIT_SHORT_COMMIT",
    "CODEBUILD_GIT_TAG",
    "CODEBUILD_INITIATOR",
    "CODEBUILD_LOG_PATH",
    "CODEBUILD_PROJECT",
    "CODEBUILD_PULL_REQUEST",
    "CODEBUILD_RESOLVED_SOURCE_VERSION",
    "CODEBUILD_SOURCE_VERSION",
    "CODEBUILD_SRC_DIR",
    "CODEBUILD_START_TIME",
    "CODEBUILD_WEBHOOK_ACTOR_ACCOUNT_ID",
    "CODEBUILD_WEBHOOK_BASE_REF",
    "CODEBUILD_WEBHOOK_EVENT",
    "CODEBUILD_WEBHOOK_HEAD_REF",
    "CODEBUILD_WEBHOOK_MERGE_COMMIT",
    "CODEBUILD_WEBHOOK_PREV_COMMIT",
    "CODEBUILD_WEBHOOK_TRIGGER",
    "AWS_DEFAULT_REGION",
    "AWS_REGION",
    "RELEASE_TYPE",
    "RELEASE_ENVIRONMENT",
    "RELEASE_TAGS",
    "RELEASE_ORGANIZATION",
    "RELEASE_PROJECT",
    "RELEASE_URL",
    "RELEASE_URL_STYLE",
    "RELEASE_ACTOR",
    "RELEASE_STATUS",
    "RELEASE_STEP",
    "RELEASE_NOTE",
    "RELEASE_CHANGES",
    "META_VERSION",
];

// Runs a command without a shell; its output without trailing newlines, or "" when it fails.
function run(command, args) {
    try {
        return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
            .replace(/\n+$/, "");
    } catch {
        return "";
    }
}

// The checked-out branch; on a detached HEAD the webhook's branch, else the first branch containing HEAD.
function readBranch(env) {
    const branch = run("git", ["symbolic-ref", "--short", "HEAD"]);
    if (branch) {
        return branch;
    }
    const headRef = env.CODEBUILD_WEBHOOK_HEAD_REF || "";
    if (headRef.startsWith("refs/heads/")) {
        return headRef.slice("refs/heads/".length);
    }
    const refs = run("git", ["for-each-ref", "--contains", "HEAD", "--format=%(refname)", "refs/heads", "refs/remotes/origin"])
        .split("\n")
        .filter(ref => ref && ref !== "refs/remotes/origin/HEAD");
    return (refs[0] || "").replace(/^refs\/(heads|remotes\/origin)\//, "");
}

function derive(env) {
    const [commit = "", shortCommit = "", author = "", authorEmail = "", message = ""] =
        run("git", ["log", "-1", "--format=%H%x00%h%x00%an%x00%ae%x00%B"]).split("\0");
    const branch = readBranch(env);
    const buildId = env.CODEBUILD_BUILD_ID || "";
    const logPath = env.CODEBUILD_LOG_PATH || "";
    const region = env.AWS_DEFAULT_REGION || env.AWS_REGION;

    return {
        CI: "true",
        CODEBUILD: "true",
        CODEBUILD_ACCOUNT_ID: run("aws", ["sts", "get-caller-identity", "--query", "Account", "--output", "text"]),
        CODEBUILD_GIT_BRANCH: branch,
        CODEBUILD_GIT_MESSAGE: message.replace(/\n+$/, ""),
        CODEBUILD_GIT_AUTHOR: author,
        CODEBUILD_GIT_AUTHOR_EMAIL: authorEmail,
        CODEBUILD_GIT_COMMIT: commit,
        CODEBUILD_GIT_SHORT_COMMIT: shortCommit,
        CODEBUILD_GIT_TAG: run("git", ["describe", "--tags", "--exact-match"]),
        CODEBUILD_PULL_REQUEST: branch.startsWith("pr-") ? branch.slice("pr-".length) : "false",
        CODEBUILD_PROJECT: buildId.endsWith(`:${logPath}`) ? buildId.slice(0, -(logPath.length + 1)) : buildId,
        CODEBUILD_BUILD_URL: region && buildId
            ? `https://${region}.console.aws.amazon.com/codebuild/home?region=${region}#/builds/${buildId}/view/new`
            : "",
    };
}

const values = { ...process.env, ...derive(process.env) };
const output = {};
for (const key of ALLOWED_KEYS) {
    if (Object.prototype.hasOwnProperty.call(values, key)) {
        output[key] = values[key];
    }
}
console.log(JSON.stringify(output));
