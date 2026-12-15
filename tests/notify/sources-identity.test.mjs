import test from "node:test";
import assert from "node:assert/strict";

import { parseArguments, resolveReleaseConfig } from "../../notify/config.mjs";
import { buildPayload } from "../../notify/format.mjs";
import { loadContext as github } from "../../notify/sources/github.mjs";
import { loadContext as codebuild } from "../../notify/sources/aws.mjs";

const git = { GITHUB_REPOSITORY: "Example-Org/My-App", GITHUB_SHA: "abcdef0", GITHUB_EVENT_BEFORE: "1111111" };
const aws = { REPO_OWNER: "Example-Org", REPO_NAME: "My-App" };
const artifact = { CODEBUILD_BUILD_SUCCEEDING: "1", CODEBUILD_PROJECT: "build-job:123", CODEBUILD_GIT_COMMIT: "abcdef0", CODEBUILD_WEBHOOK_PREV_COMMIT: "1111111" };
const identityCases = [
    { name: "GitHub", env: git, project: "My-App", identity: "#example_org · #my_app" },
    { name: "CodeBuild repository", env: aws, project: "My-App", identity: "#example_org · #my_app" },
    { name: "CodeBuild project fallback", env: {}, project: "build-job", identity: "#build_job" },
    { name: "CodeBuild owner only", env: { REPO_OWNER: "Example-Org" }, project: "build-job", identity: "#example_org · #build_job" },
    {
        name: "GitHub --organization and --project", env: git, flags: ["--organization=Studio", "--project=Display"],
        project: "Display", identity: "#studio · #display",
    },
    {
        name: "CodeBuild --organization", env: aws, flags: ["--organization=Studio"],
        project: "My-App", identity: "#studio · #my_app",
    },
    {
        name: "CodeBuild --project", env: aws, flags: ["--project=Display"],
        project: "Display", identity: "#example_org · #display",
    },
];

for (const { name, env, flags = [], project, identity } of identityCases) {
    test("release identity from " + name, async () => {
        const context = env.GITHUB_REPOSITORY ? github(env) : await codebuild(artifact, env, { now: Date.now });
        const args = parseArguments(["node", "notify", "--release-type=web", ...flags]);
        const { text } = buildPayload(context, resolveReleaseConfig(args, env));
        assert.equal(text.split("\n")[0], "✅ <b>" + project + "</b> <code>abcdef0</code>");
        assert.ok(text.includes("\n\n" + identity + "\n#"));
        if (env.GITHUB_REPOSITORY || env.REPO_NAME) {
            assert.ok(text.includes('<a href="https://github.com/Example-Org/My-App/compare/1111111...abcdef0">Diff</a>'));
        }
    });
}
