import { execFileSync } from "child_process";

// One git call for the commit's SHA, author and whole message. `--end-of-options` keeps a value from the
// environment from being read as a git option. Throws when git, the repository or the commit is unavailable.
export const readGitCommit = (ref, cwd) => {
    const [sha, author, message] = execFileSync(
        "git", ["log", "-1", "--format=%H%x00%an%x00%B", "--end-of-options", ref, "--"],
        { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
    ).split("\0");
    return { sha, author, message };
};

// In GitHub Actions, fills unset commit details from the local checkout; explicit values win. Never throws.
export const withGitHubCommit = (env, cwd, readCommit) => {
    let commit = {};
    // git also runs for a ref (`HEAD`, a tag) to resolve it to the full SHA for the link.
    if (!(/^[0-9a-f]{40}$/i.test(env.GITHUB_SHA || "") && env.GIT_COMMIT_MESSAGE && env.GIT_COMMIT_AUTHOR)) {
        try {
            commit = readCommit(env.GITHUB_SHA || "HEAD", cwd) || {};
        } catch {
            console.warn("Warning: could not read the git commit (is the repository checked out?); sending without commit details");
        }
    }
    const sha = commit.sha || env.GITHUB_SHA;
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
export function loadContext(env) {
    let tag, branch, runUrl;
    if (env.GITHUB_REF_TYPE === "tag") {
        tag = env.GITHUB_REF_NAME;
    } else {
        branch = env.GITHUB_REF_NAME;
    }
    const [owner, name] = env.GITHUB_REPOSITORY.split("/");
    const repoUrl = `${env.GITHUB_SERVER_URL || "https://github.com"}/${env.GITHUB_REPOSITORY}`;
    if (env.GITHUB_RUN_ID) {
        runUrl = `${repoUrl}/actions/runs/${env.GITHUB_RUN_ID}`;
    }
    return {
        status: Number(env.FAILURE) ? "failed" : "success",
        organization: name ? owner : undefined,
        project: name || owner,
        tag,
        branch,
        commitUrl: env.GIT_COMMIT_URL,
        author: env.GIT_COMMIT_AUTHOR,
        commitMessage: env.GIT_COMMIT_MESSAGE,
        shortCommit: env.GITHUB_SHA,
        headCommit: env.GITHUB_SHA,
        prevCommit: env.GITHUB_EVENT_BEFORE,
        repoUrl,
        run: runUrl ? { label: "GitHub Actions", number: env.GITHUB_RUN_NUMBER, url: runUrl } : undefined,
    };
}
