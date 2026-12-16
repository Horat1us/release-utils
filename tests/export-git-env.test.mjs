import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT_DIR, "aws/codebuild/export-git-env.mjs");
// The Bash script this one replaces, kept to compare outputs.
const BASH_SCRIPT = path.join(ROOT_DIR, "tests/fixtures/export-git-env-bash.sh");

const GIT_ENV = {
    ...process.env,
    GIT_AUTHOR_NAME: "Example Author",
    GIT_AUTHOR_EMAIL: "author@example.com",
    GIT_COMMITTER_NAME: "Example Author",
    GIT_COMMITTER_EMAIL: "author@example.com",
};

function git(cwd, ...args) {
    const result = spawnSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
}

// A temp dir with a stub `aws` (failing when `awsFails`) and a repository with one commit on `main`.
function setup(t, { awsFails = false, withRepo = true } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-export-git-env-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const bin = path.join(dir, "bin");
    const repo = path.join(dir, "repo");
    fs.mkdirSync(bin);
    fs.mkdirSync(repo);
    fs.writeFileSync(path.join(bin, "aws"), awsFails ? "#!/bin/sh\nexit 1\n" : "#!/bin/sh\necho 123456789012\n", { mode: 0o755 });
    if (withRepo) {
        git(repo, "init", "-q", "-b", "main");
        git(repo, "commit", "-q", "--allow-empty", "-m", "feat: example commit\n\n  Indented body line.\n");
    }
    return { repo, path: `${bin}:${process.env.PATH}` };
}

function run(command, args, cwd, env) {
    const result = spawnSync(command, args, { cwd, env, encoding: "utf8" });
    assert.equal(result.status, 0, `stderr: ${result.stderr}`);
    return result;
}

test("prints the same JSON as the Bash script", (t) => {
    const { repo, path: PATH } = setup(t);
    git(repo, "tag", "v1.2.3");
    const env = {
        PATH,
        AWS_DEFAULT_REGION: "eu-central-1",
        CODEBUILD_BUILD_ID: "example-project:abcd-1234",
        CODEBUILD_LOG_PATH: "abcd-1234",
        CODEBUILD_BUILD_NUMBER: "42",
        CODEBUILD_INITIATOR: "",
        RELEASE_ACTOR: "jdoe",
        META_VERSION: "1.4.2",
        TELEGRAM_BOT_API_KEY: "SUPER_SECRET_TOKEN",
        TELEGRAM_THREAD_ID: "11",
        TELEGRAM_THREAD_MAP: "production:22",
    };

    const expected = run("bash", [BASH_SCRIPT], repo, env).stdout;
    const actual = run("node", [SCRIPT], repo, env).stdout;
    assert.equal(actual, expected);
    const exported = JSON.parse(actual);
    assert.equal(exported.CODEBUILD_GIT_MESSAGE, "feat: example commit\n\n  Indented body line.");
    assert.equal(Object.hasOwn(exported, "TELEGRAM_THREAD_ID"), false);
    assert.equal(Object.hasOwn(exported, "TELEGRAM_THREAD_MAP"), false);
});

test("exports RELEASE_ORGANIZATION alongside RELEASE_PROJECT", (t) => {
    const { repo, path: PATH } = setup(t);
    const env = { PATH, RELEASE_ORGANIZATION: "Example Org", RELEASE_PROJECT: "App" };
    const exported = JSON.parse(run("node", [SCRIPT], repo, env).stdout);
    assert.equal(exported.RELEASE_ORGANIZATION, env.RELEASE_ORGANIZATION);
    assert.equal(exported.RELEASE_PROJECT, env.RELEASE_PROJECT);
});

test("exports RELEASE_STATUS and nothing else from the deprecated FAILURE", (t) => {
    const { repo, path: PATH } = setup(t);
    const exported = JSON.parse(run("node", [SCRIPT], repo, { PATH, RELEASE_STATUS: "cancelled", FAILURE: "1" }).stdout);
    assert.equal(exported.RELEASE_STATUS, "cancelled");
    assert.equal(Object.hasOwn(exported, "FAILURE"), false);
});

test("on a detached HEAD the branch comes from the webhook ref, then from refs containing HEAD", async (t) => {
    const cases = [
        { name: "webhook branch ref", refs: ["refs/remotes/origin/main"], headRef: "refs/heads/feature/x", branch: "feature/x" },
        { name: "webhook tag ref is ignored", refs: ["refs/remotes/origin/main"], headRef: "refs/tags/v1", branch: "main" },
        { name: "local branch before remote", refs: ["refs/heads/local", "refs/remotes/origin/main"], branch: "local" },
        { name: "origin/HEAD is skipped", refs: ["refs/remotes/origin/HEAD", "refs/remotes/origin/release"], branch: "release" },
        { name: "pull request branch", refs: ["refs/remotes/origin/pr-12"], branch: "pr-12", pullRequest: "12" },
        { name: "no ref contains HEAD", refs: [], branch: "" },
    ];
    for (const { name, refs, headRef, branch, pullRequest = "false" } of cases) {
        await t.test(name, (t) => {
            const { repo, path: PATH } = setup(t);
            git(repo, "checkout", "-q", "--detach");
            git(repo, "branch", "-q", "-D", "main");
            for (const ref of refs) {
                git(repo, "update-ref", ref, "HEAD");
            }
            const env = { PATH, ...(headRef ? { CODEBUILD_WEBHOOK_HEAD_REF: headRef } : {}) };
            const output = JSON.parse(run("node", [SCRIPT], repo, env).stdout);
            assert.equal(output.CODEBUILD_GIT_BRANCH, branch);
            assert.equal(output.CODEBUILD_PULL_REQUEST, pullRequest);
        });
    }
});

test("without a git repository, aws account, region or a build ID prints empty derived values", (t) => {
    const { repo, path: PATH } = setup(t, { awsFails: true, withRepo: false });
    const result = run("node", [SCRIPT], repo, { PATH, GIT_CEILING_DIRECTORIES: path.dirname(repo) });
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), {
        CI: "true",
        CODEBUILD: "true",
        CODEBUILD_ACCOUNT_ID: "",
        CODEBUILD_BUILD_URL: "",
        CODEBUILD_GIT_AUTHOR: "",
        CODEBUILD_GIT_AUTHOR_EMAIL: "",
        CODEBUILD_GIT_BRANCH: "",
        CODEBUILD_GIT_COMMIT: "",
        CODEBUILD_GIT_MESSAGE: "",
        CODEBUILD_GIT_SHORT_COMMIT: "",
        CODEBUILD_GIT_TAG: "",
        CODEBUILD_PROJECT: "",
        CODEBUILD_PULL_REQUEST: "false",
    });
});

test("builds the CodeBuild URL with AWS_REGION when AWS_DEFAULT_REGION is unset", (t) => {
    const { repo, path: PATH } = setup(t);
    const env = { PATH, AWS_REGION: "eu-west-1", CODEBUILD_BUILD_ID: "example-project:abcd-1234" };
    assert.equal(
        JSON.parse(run("node", [SCRIPT], repo, env).stdout).CODEBUILD_BUILD_URL,
        "https://eu-west-1.console.aws.amazon.com/codebuild/home?region=eu-west-1#/builds/example-project:abcd-1234/view/new",
    );
});
