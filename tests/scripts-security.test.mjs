import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

const EXPORT_GIT_ENV_SCRIPT = path.join(ROOT_DIR, "aws/codebuild/export-git-env.mjs");
const DOCKER_BUILD_SCRIPT = path.join(ROOT_DIR, "docker/build.sh");
const ECS_DEPLOY_SCRIPT = path.join(ROOT_DIR, "aws/ecs/deploy.mjs");

function writeExecutable(filePath, content) {
    fs.writeFileSync(filePath, content, { mode: 0o755 });
}

test("export-git-env.mjs exports only allowlisted metadata and excludes secrets", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-export-env-"));
    const stubBin = path.join(tmpDir, "bin");
    const repoDir = path.join(tmpDir, "repo");
    fs.mkdirSync(stubBin);
    fs.mkdirSync(repoDir);

    try {
        writeExecutable(
            path.join(stubBin, "aws"),
            "#!/bin/sh\necho 123456789012\n"
        );

        const gitEnv = {
            ...process.env,
            GIT_AUTHOR_NAME: "Example Author",
            GIT_AUTHOR_EMAIL: "author@example.com",
            GIT_COMMITTER_NAME: "Example Author",
            GIT_COMMITTER_EMAIL: "author@example.com",
        };
        assert.equal(spawnSync("git", ["init", "-b", "main"], { cwd: repoDir, env: gitEnv }).status, 0);
        fs.writeFileSync(path.join(repoDir, "README.md"), "hello\n");
        assert.equal(spawnSync("git", ["add", "README.md"], { cwd: repoDir, env: gitEnv }).status, 0);
        assert.equal(spawnSync("git", ["commit", "-m", "feat: example commit"], { cwd: repoDir, env: gitEnv }).status, 0);

        const secrets = {
            BOT_API_KEY: "123456789:SUPER_SECRET_BOT_TOKEN",
            TELEGRAM_BOT_API_KEY: "987654321:SUPER_SECRET_TELEGRAM_BOT_TOKEN",
            TELEGRAM_CHAT_ID: "-100SUPER_SECRET_CHAT_ID",
            GITHUB_AUTH_TOKEN: "ghp_SUPER_SECRET_GITHUB_TOKEN",
            AWS_SECRET_ACCESS_KEY: "SUPER_SECRET_AWS_KEY",
            AWS_SESSION_TOKEN: "SUPER_SECRET_AWS_SESSION",
            DOCKER_PASSWORD: "SUPER_SECRET_DOCKER_PASS",
            NPM_TOKEN: "npm_SUPER_SECRET_TOKEN",
            COMPOSER_AUTH: "{\"http-basic\":{\"example.com\":{\"password\":\"SUPER_SECRET_COMPOSER\"}}}",
            CODEBUILD_SOURCE_REPO_URL: "https://x-access-token:SUPER_SECRET_REPO_TOKEN@github.com/example/repo.git",
        };

        const result = spawnSync(
            process.execPath,
            [EXPORT_GIT_ENV_SCRIPT],
            {
                cwd: repoDir,
                encoding: "utf8",
                env: {
                    PATH: `${stubBin}:${process.env.PATH}`,
                    AWS_DEFAULT_REGION: "eu-central-1",
                    CODEBUILD_BUILD_ID: "example-project:abcd-1234",
                    CODEBUILD_LOG_PATH: "abcd-1234",
                    CODEBUILD_BUILD_NUMBER: "42",
                    CODEBUILD_BUILD_SUCCEEDING: "1",
                    CODEBUILD_RESOLVED_SOURCE_VERSION: "deadbeef1234",
                    CODEBUILD_INITIATOR: "codepipeline/example-pipeline",
                    CODEBUILD_SRC_DIR: "/codebuild/output/src/src",
                    CODEBUILD_START_TIME: "1700000000000",
                    CODEBUILD_WEBHOOK_TRIGGER: "pr/12",
                    CODEBUILD_WEBHOOK_HEAD_REF: "refs/heads/feature",
                    RELEASE_TYPE: "backend",
                    RELEASE_ENVIRONMENT: "production",
                    RELEASE_TAGS: "hotfix",
                    RELEASE_PROJECT: "example-site",
                    RELEASE_URL: "https://example.com/release",
                    RELEASE_URL_STYLE: "button",
                    RELEASE_ACTOR: "jdoe",
                    META_VERSION: "1.4.2",
                    ...secrets,
                },
            }
        );

        assert.equal(result.status, 0, `stderr: ${result.stderr}`);
        const parsed = JSON.parse(result.stdout);

        assert.equal(parsed.CI, "true");
        assert.equal(parsed.CODEBUILD, "true");
        assert.equal(parsed.CODEBUILD_ACCOUNT_ID, "123456789012");
        assert.equal(parsed.CODEBUILD_GIT_BRANCH, "main");
        assert.equal(parsed.CODEBUILD_GIT_AUTHOR, "Example Author");
        assert.equal(parsed.CODEBUILD_GIT_AUTHOR_EMAIL, "author@example.com");
        assert.equal(parsed.CODEBUILD_GIT_MESSAGE, "feat: example commit");
        assert.equal(parsed.CODEBUILD_PROJECT, "example-project");
        assert.equal(parsed.CODEBUILD_BUILD_NUMBER, "42");
        assert.equal(parsed.CODEBUILD_BUILD_SUCCEEDING, "1");
        assert.equal(parsed.CODEBUILD_RESOLVED_SOURCE_VERSION, "deadbeef1234");
        assert.equal(parsed.CODEBUILD_INITIATOR, "codepipeline/example-pipeline");
        assert.equal(parsed.CODEBUILD_SRC_DIR, "/codebuild/output/src/src");
        assert.equal(parsed.CODEBUILD_START_TIME, "1700000000000");
        assert.equal(parsed.CODEBUILD_WEBHOOK_TRIGGER, "pr/12");
        assert.equal(parsed.CODEBUILD_WEBHOOK_HEAD_REF, "refs/heads/feature");
        assert.equal(parsed.RELEASE_TYPE, "backend");
        assert.equal(parsed.RELEASE_ENVIRONMENT, "production");
        assert.equal(parsed.RELEASE_TAGS, "hotfix");
        assert.equal(parsed.RELEASE_PROJECT, "example-site");
        assert.equal(parsed.RELEASE_URL, "https://example.com/release");
        assert.equal(parsed.RELEASE_URL_STYLE, "button");
        assert.equal(parsed.RELEASE_ACTOR, "jdoe");
        assert.equal(parsed.META_VERSION, "1.4.2");

        for (const [key, value] of Object.entries(secrets)) {
            assert.equal(Object.prototype.hasOwnProperty.call(parsed, key), false, `Secret key ${key} leaked into JSON`);
            assert.ok(!result.stdout.includes(value), `Secret value for ${key} leaked into stdout`);
            assert.ok(!result.stderr.includes(value), `Secret value for ${key} leaked into stderr`);
        }
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("docker/build.sh exports computed vars and forwards DOCKER_BUILD_ARGS by name without exposing secret values", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-docker-build-"));
    const stubBin = path.join(tmpDir, "bin");
    const workDir = path.join(tmpDir, "app");
    const dockerLog = path.join(tmpDir, "docker-calls.log");
    const envCheckFile = path.join(tmpDir, "docker-env-check.txt");
    fs.mkdirSync(stubBin);
    fs.mkdirSync(workDir);

    try {
        fs.writeFileSync(path.join(workDir, "package.json"), JSON.stringify({ name: "example-app", version: "1.2.3" }));
        fs.writeFileSync(path.join(workDir, "Dockerfile"), "FROM scratch\n");

        writeExecutable(
            path.join(stubBin, "docker"),
            `#!/bin/sh
printf '%s\\n' "$*" >> "${dockerLog}"
if [ "$1" = "build" ]; then
  printf '%s|%s' "$SECRET_BUILD_TOKEN" "$IMAGE_TAG" > "${envCheckFile}"
fi
`
        );

        const secretValue = "SUPER_SECRET_DOCKER_BUILD_ARG_VALUE";
        const result = spawnSync(
            "bash",
            [DOCKER_BUILD_SCRIPT],
            {
                cwd: workDir,
                encoding: "utf8",
                env: {
                    PATH: `${stubBin}:${process.env.PATH}`,
                    DOCKER_BUILD_ARGS: "SECRET_BUILD_TOKEN IMAGE_TAG PUBLIC_FLAG",
                    SECRET_BUILD_TOKEN: secretValue,
                    PUBLIC_FLAG: "enabled",
                },
            }
        );

        assert.equal(result.status, 0, `stderr: ${result.stderr}`);
        assert.ok(!result.stdout.includes(secretValue), `Secret leaked to stdout: ${result.stdout}`);
        assert.ok(!result.stderr.includes(secretValue), `Secret leaked to stderr: ${result.stderr}`);

        const dockerCalls = fs.readFileSync(dockerLog, "utf8");
        assert.ok(!dockerCalls.includes(secretValue), `Secret leaked into docker argv: ${dockerCalls}`);
        assert.match(dockerCalls, /--build-arg SECRET_BUILD_TOKEN --build-arg IMAGE_TAG --build-arg PUBLIC_FLAG/);
        assert.equal(fs.readFileSync(envCheckFile, "utf8"), `${secretValue}|1.2.3`);

        const imageDefs = JSON.parse(fs.readFileSync(path.join(workDir, "imagedefinitions.json"), "utf8"));
        assert.deepEqual(imageDefs, [{ name: "app", imageUri: "docker.io/exampleapp:1.2.3" }]);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("docker-build logs in with DOCKER_LOGIN through stdin without exposing DOCKER_PASSWORD", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-docker-login-"));
    const stubBin = path.join(tmpDir, "bin");
    const dockerLog = path.join(tmpDir, "docker-calls.log");
    const loginStdin = path.join(tmpDir, "login-stdin.txt");
    fs.mkdirSync(stubBin);

    try {
        fs.writeFileSync(path.join(tmpDir, "Dockerfile"), "FROM scratch\n");
        writeExecutable(
            path.join(stubBin, "docker"),
            `#!/bin/sh
printf '%s\\n' "$*" >> "${dockerLog}"
if [ "$1" = "login" ]; then cat > "${loginStdin}"; fi
`
        );

        const password = "SUPER_SECRET_DOCKER_PASSWORD";
        const result = spawnSync("bash", [DOCKER_BUILD_SCRIPT], {
            cwd: tmpDir,
            encoding: "utf8",
            env: {
                PATH: `${stubBin}:${process.env.PATH}`,
                IMAGE_REPOSITORY: "example/app",
                IMAGE_TAG: "1.0.0",
                DOCKER_LOGIN: "ci-user",
                DOCKER_PASSWORD: password,
            },
        });

        assert.equal(result.status, 0, `stderr: ${result.stderr}`);
        const dockerCalls = fs.readFileSync(dockerLog, "utf8");
        assert.equal(dockerCalls.split("\n")[0], "login --username ci-user --password-stdin");
        assert.equal(fs.readFileSync(loginStdin, "utf8"), password);
        assert.ok(!dockerCalls.includes(password), `Password leaked into docker argv: ${dockerCalls}`);
        assert.ok(!result.stdout.includes(password), `Password leaked to stdout: ${result.stdout}`);
        assert.ok(!result.stderr.includes(password), `Password leaked to stderr: ${result.stderr}`);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

function runDockerBuild({ files = {}, env = {}, args = [], imageExists = false }) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-docker-meta-"));
    const stubBin = path.join(tmpDir, "bin");
    const workDir = path.join(tmpDir, "app");
    const dockerLog = path.join(tmpDir, "docker-calls.log");
    fs.mkdirSync(stubBin);
    fs.mkdirSync(workDir);

    try {
        fs.writeFileSync(path.join(workDir, "Dockerfile"), "FROM scratch\n");
        for (const [name, content] of Object.entries(files)) {
            fs.writeFileSync(path.join(workDir, name), JSON.stringify(content));
        }
        writeExecutable(
            path.join(stubBin, "docker"),
            `#!/bin/sh
printf '%s\\n' "$*" >> "${dockerLog}"
if [ "$1" = "manifest" ]; then exit ${imageExists ? 0 : 1}; fi
`
        );
        writeExecutable(
            path.join(stubBin, "aws"),
            `#!/bin/sh
if [ "$1" = "sts" ]; then echo 123456789012; else echo ecr-token; fi
`
        );

        const result = spawnSync("bash", [DOCKER_BUILD_SCRIPT, ...args], {
            cwd: workDir,
            encoding: "utf8",
            env: { PATH: `${stubBin}:${process.env.PATH}`, ...env },
        });
        const definitionsFile = path.join(workDir, "imagedefinitions.json");
        return {
            status: result.status,
            stderr: result.stderr,
            stdout: result.stdout,
            dockerCalls: fs.existsSync(dockerLog) ? fs.readFileSync(dockerLog, "utf8").trim().split("\n") : [],
            imageUri: fs.existsSync(definitionsFile) ? JSON.parse(fs.readFileSync(definitionsFile, "utf8"))[0].imageUri : undefined,
        };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

test("docker-build passes named secrets to BuildKit alongside public arguments", () => {
    const run = runDockerBuild({ env: {
        IMAGE_TAG: "test",
        DOCKER_BUILD_ARGS: "IMAGE_TAG",
        DOCKER_BUILD_SECRETS: "NPM_TOKEN\nOTHER_TOKEN",
        NPM_TOKEN: "private-marker-1",
        OTHER_TOKEN: "private-marker-2",
    } });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.dockerCalls[0], /--secret id=NPM_TOKEN,env=NPM_TOKEN --secret id=OTHER_TOKEN,env=OTHER_TOKEN --build-arg IMAGE_TAG /);
    assert.doesNotMatch(JSON.stringify(run), /private-marker/);
});

test("docker-build rejects malformed, missing, empty and conflicting secrets before building", () => {
    for (const options of [
        { DOCKER_BUILD_SECRETS: "TOKEN,src=file" },
        { DOCKER_BUILD_SECRETS: "*" },
        { DOCKER_BUILD_SECRETS: "MISSING" },
        { TOKEN: "" },
        { DOCKER_BUILD_ARGS: "FLAG TOKEN" },
    ]) {
        const run = runDockerBuild({ env: {
            IMAGE_TAG: "test", DOCKER_BUILD_SECRETS: "TOKEN", TOKEN: "private-marker", ...options,
        } });
        assert.equal(run.status, 1);
        assert.deepEqual(run.dockerCalls, []);
        assert.doesNotMatch(JSON.stringify(run), /private-marker/);
    }
});

test("docker-build needs no build secrets to inspect or reuse a published image", () => {
    const env = { IMAGE_TAG: "test", DOCKER_BUILD_SECRETS: "TOKEN", DOCKER_SKIP_IF_EXISTS: "1" };
    for (const args of [[], ["--check-only"]]) {
        const run = runDockerBuild({ env, args, imageExists: true });
        assert.equal(run.status, 0, run.stderr);
        assert.deepEqual(run.dockerCalls, ["manifest inspect docker.io/app:test"]);
        assert.equal(run.imageUri, args.length ? undefined : "docker.io/app:test");
    }
});

test("docker-build takes the name and version from meta.json when there is no package.json", () => {
    const run = runDockerBuild({ files: { "meta.json": { name: "example-api", version: "2.0.0" } } });

    assert.equal(run.status, 0, `stderr: ${run.stderr}`);
    assert.equal(run.imageUri, "docker.io/exampleapi:2.0.0");
    assert.deepEqual(run.dockerCalls.map((call) => call.split(" ")[0]), ["build", "push"]);

    const versionOnly = runDockerBuild({ files: { "meta.json": { version: "2.0.0" } } });
    assert.equal(versionOnly.imageUri, "docker.io/app:2.0.0");
});

test("docker-build prefers package.json, and IMAGE_TAG_SOURCE picks the tag file in CodeBuild", () => {
    const files = {
        "package.json": { name: "example-web", version: "1.0.0" },
        "meta.json": { name: "example-other", version: "3.0.0" },
    };
    const codeBuild = { CODEBUILD_BUILD_ID: "example:1", CODEBUILD_BUILD_NUMBER: "42" };
    const registry = "123456789012.dkr.ecr.eu-central-1.amazonaws.com";

    assert.equal(runDockerBuild({ files }).imageUri, "docker.io/exampleweb:1.0.0");
    assert.equal(runDockerBuild({ files, env: codeBuild }).imageUri, `${registry}/exampleweb:42`);
    assert.equal(
        runDockerBuild({ files, env: { ...codeBuild, IMAGE_TAG_SOURCE: "meta.json" } }).imageUri,
        `${registry}/exampleweb:3.0.0`
    );
    assert.equal(runDockerBuild({ files, env: { IMAGE_TAG_SOURCE: "version.txt" } }).status, 1);
});

test("docker-build pushes :latest after the versioned tag with DOCKER_PUSH_LATEST=1", () => {
    const run = runDockerBuild({ env: { IMAGE_REPOSITORY: "example/app", IMAGE_TAG: "1.0.0", DOCKER_PUSH_LATEST: "1" } });

    assert.equal(run.status, 0, `stderr: ${run.stderr}`);
    assert.deepEqual(run.dockerCalls.slice(1), [
        "push docker.io/example/app:1.0.0",
        "tag docker.io/example/app:1.0.0 docker.io/example/app:latest",
        "push docker.io/example/app:latest",
    ]);
    assert.equal(run.imageUri, "docker.io/example/app:1.0.0");
});

test("docker-build skips build and push of an existing image with DOCKER_SKIP_IF_EXISTS=1", () => {
    const env = { IMAGE_REPOSITORY: "example/app", IMAGE_TAG: "1.0.0", DOCKER_SKIP_IF_EXISTS: "1" };

    const existing = runDockerBuild({ env, imageExists: true });
    assert.equal(existing.status, 0, `stderr: ${existing.stderr}`);
    assert.deepEqual(existing.dockerCalls, ["manifest inspect docker.io/example/app:1.0.0"]);
    assert.equal(existing.imageUri, "docker.io/example/app:1.0.0");

    const missing = runDockerBuild({ env });
    assert.equal(missing.status, 0, `stderr: ${missing.stderr}`);
    assert.deepEqual(missing.dockerCalls.map((call) => call.split(" ")[0]), ["manifest", "build", "push"]);
    assert.equal(missing.imageUri, "docker.io/example/app:1.0.0");
});

test("docker-build --check-only reports the image by exit code and builds nothing", () => {
    const env = { IMAGE_REPOSITORY: "example/app", IMAGE_TAG: "1.0.0" };

    for (const imageExists of [true, false]) {
        const run = runDockerBuild({ env, args: ["--check-only"], imageExists });
        assert.equal(run.status, imageExists ? 0 : 1, `stderr: ${run.stderr}`);
        assert.deepEqual(run.dockerCalls, ["manifest inspect docker.io/example/app:1.0.0"]);
        assert.equal(run.imageUri, undefined);
    }
});

// One checkout and one fake registry kept across runs: `push` records the image, `manifest inspect` looks it up.
function gitShaWorkspace() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-docker-sha-"));
    const stubBin = path.join(tmpDir, "bin");
    const workDir = path.join(tmpDir, "app");
    const registry = path.join(tmpDir, "registry.log");
    const dockerLog = path.join(tmpDir, "docker-calls.log");
    fs.mkdirSync(stubBin);
    fs.mkdirSync(workDir);
    fs.writeFileSync(registry, "");
    writeExecutable(
        path.join(stubBin, "docker"),
        `#!/bin/sh
printf '%s\\n' "$*" >> "${dockerLog}"
if [ "$1" = "manifest" ]; then grep -qxF "$3" "${registry}"; exit $?; fi
if [ "$1" = "push" ]; then printf '%s\\n' "$2" >> "${registry}"; fi
`
    );
    writeExecutable(
        path.join(stubBin, "aws"),
        `#!/bin/sh
if [ "$1" = "sts" ]; then echo 123456789012; else echo ecr-token; fi
`
    );
    const gitEnv = {
        GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: tmpDir,
        GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com",
    };
    const git = (...args) => {
        const result = spawnSync("git", args, { cwd: workDir, encoding: "utf8", env: { ...process.env, ...gitEnv } });
        assert.equal(result.status, 0, result.stderr);
        return result.stdout.trim();
    };
    const commit = (files) => {
        if (!fs.existsSync(path.join(workDir, ".git"))) {
            git("init", "-q");
        }
        for (const [name, content] of Object.entries(files)) {
            fs.writeFileSync(path.join(workDir, name), typeof content === "string" ? content : JSON.stringify(content));
        }
        git("add", "-A");
        git("commit", "-q", "-m", "change");
        return git("rev-parse", "HEAD");
    };
    const run = ({ env = {}, args = [] } = {}) => {
        fs.writeFileSync(dockerLog, "");
        fs.rmSync(path.join(workDir, "imagedefinitions.json"), { force: true });
        const result = spawnSync("bash", [DOCKER_BUILD_SCRIPT, ...args], {
            cwd: workDir,
            encoding: "utf8",
            env: { PATH: `${stubBin}:${process.env.PATH}`, ...gitEnv, ...env },
        });
        const definitionsFile = path.join(workDir, "imagedefinitions.json");
        return {
            status: result.status,
            stderr: result.stderr,
            dockerCalls: fs.readFileSync(dockerLog, "utf8").trim().split("\n").filter(Boolean),
            imageUri: fs.existsSync(definitionsFile) ? JSON.parse(fs.readFileSync(definitionsFile, "utf8"))[0].imageUri : undefined,
        };
    };
    return { workDir, git, commit, run, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) };
}

test("docker-build IMAGE_TAG_GIT_SHA=1 keeps two commits of one version apart and reuses a retry's image", () => {
    const ws = gitShaWorkspace();
    try {
        const env = { IMAGE_REPOSITORY: "example/app", IMAGE_TAG_SOURCE: "meta.json", IMAGE_TAG_GIT_SHA: "1", DOCKER_SKIP_IF_EXISTS: "1" };
        const shaA = ws.commit({ "Dockerfile": "FROM scratch\n", "meta.json": { version: "1.2.3" } });
        const first = ws.run({ env });
        assert.equal(first.status, 0, first.stderr);
        assert.equal(first.imageUri, `docker.io/example/app:1.2.3-${shaA}`);

        // Same version, new commit: the first commit's image is not reused.
        const shaB = ws.commit({ "app.txt": "second\n" });
        const imageB = `docker.io/example/app:1.2.3-${shaB}`;
        assert.equal(ws.run({ env, args: ["--check-only"] }).status, 1);
        const second = ws.run({ env: { ...env, DOCKER_PUSH_LATEST: "1" } });
        assert.equal(second.status, 0, second.stderr);
        assert.deepEqual(second.dockerCalls.map((call) => call.split(" ").slice(0, 2).join(" ")), [
            `manifest inspect`, `build -t`, `push ${imageB}`, `tag ${imageB}`, "push docker.io/example/app:latest",
        ]);
        assert.equal(second.imageUri, imageB);
        assert.equal(fs.readFileSync(path.join(ws.workDir, "meta.json"), "utf8"), JSON.stringify({ version: "1.2.3" }));

        // A retry of the same commit, detached: its own image is reused and still deployed.
        ws.git("checkout", "-q", "--detach", shaB);
        assert.equal(ws.run({ env, args: ["--check-only"] }).status, 0);
        const retry = ws.run({ env });
        assert.equal(retry.status, 0, retry.stderr);
        assert.deepEqual(retry.dockerCalls, [`manifest inspect ${imageB}`]);
        assert.equal(retry.imageUri, imageB);
    } finally {
        ws.cleanup();
    }
});

test("docker-build IMAGE_TAG_GIT_SHA=1 suffixes package.json and CodeBuild tags, never an explicit IMAGE_TAG", () => {
    const ws = gitShaWorkspace();
    try {
        const sha = ws.commit({ "Dockerfile": "FROM scratch\n", "package.json": { name: "example-web", version: "2.0.0" } });
        const registry = "123456789012.dkr.ecr.eu-central-1.amazonaws.com";
        const cases = [
            [{}, "docker.io/exampleweb:2.0.0"],
            [{ IMAGE_TAG_GIT_SHA: "1" }, `docker.io/exampleweb:2.0.0-${sha}`],
            [{ IMAGE_TAG_GIT_SHA: "true" }, "docker.io/exampleweb:2.0.0"],
            [{ IMAGE_TAG_GIT_SHA: "1", IMAGE_TAG_SOURCE: "package.json", CODEBUILD_BUILD_ID: "example:7" }, `${registry}/exampleweb:2.0.0-${sha}`],
            [{ IMAGE_TAG_GIT_SHA: "1", CODEBUILD_BUILD_ID: "example:7", CODEBUILD_BUILD_NUMBER: "7" }, `${registry}/exampleweb:7-${sha}`],
            [{ IMAGE_TAG_GIT_SHA: "1", IMAGE_TAG: "custom" }, "docker.io/exampleweb:custom"],
        ];
        for (const [env, imageUri] of cases) {
            const result = ws.run({ env });
            assert.equal(result.status, 0, `${JSON.stringify(env)}: ${result.stderr}`);
            assert.equal(result.imageUri, imageUri, JSON.stringify(env));
        }
    } finally {
        ws.cleanup();
    }
});

test("docker-build IMAGE_TAG_GIT_SHA=1 fails before any registry access without a Git commit", () => {
    const ws = gitShaWorkspace();
    try {
        fs.writeFileSync(path.join(ws.workDir, "Dockerfile"), "FROM scratch\n");
        fs.writeFileSync(path.join(ws.workDir, "meta.json"), JSON.stringify({ version: "1.2.3" }));
        const env = { IMAGE_REPOSITORY: "example/app", IMAGE_TAG_SOURCE: "meta.json", IMAGE_TAG_GIT_SHA: "1" };

        for (const args of [[], ["--check-only"]]) {
            const failed = ws.run({ env, args });
            assert.equal(failed.status, 1, args.join(" "));
            assert.match(failed.stderr, /IMAGE_TAG_GIT_SHA=1 needs the checked-out Git commit/);
            assert.deepEqual(failed.dockerCalls, []);
            assert.equal(failed.imageUri, undefined);
        }

        // An explicit IMAGE_TAG needs no Git.
        const explicit = ws.run({ env: { ...env, IMAGE_TAG: "1.2.3" } });
        assert.equal(explicit.status, 0, explicit.stderr);
        assert.equal(explicit.imageUri, "docker.io/example/app:1.2.3");
    } finally {
        ws.cleanup();
    }
});

test("aws/ecs/deploy.mjs updates ECS service without tracing task definition secrets to stdout or stderr", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-ecs-deploy-"));
    const stubBin = path.join(tmpDir, "bin");
    const workDir = path.join(tmpDir, "deploy");
    const updateArgsFile = path.join(tmpDir, "update-args.txt");
    fs.mkdirSync(stubBin);
    fs.mkdirSync(workDir);

    const secretEnvValue = "SUPER_SECRET_ECS_DB_PASSWORD";

    try {
        fs.writeFileSync(
            path.join(workDir, "imagedefinitions.json"),
            JSON.stringify([{ name: "app", imageUri: "123456789012.dkr.ecr.eu-central-1.amazonaws.com/example:99" }])
        );

        writeExecutable(
            path.join(stubBin, "aws"),
            `#!/bin/sh
if [ "$1" = "ecs" ] && [ "$2" = "describe-task-definition" ]; then
  cat <<'EOF'
{
  "taskDefinition": {
    "taskDefinitionArn": "arn:aws:ecs:eu-central-1:123456789012:task-definition/example:1",
    "family": "example",
    "revision": 1,
    "status": "ACTIVE",
    "requiresAttributes": [],
    "compatibilities": ["FARGATE"],
    "registeredAt": "2026-01-01T00:00:00Z",
    "registeredBy": "arn:aws:iam::123456789012:root",
    "containerDefinitions": [
      {
        "name": "app",
        "image": "123456789012.dkr.ecr.eu-central-1.amazonaws.com/example:98",
        "environment": [
          { "name": "DB_PASSWORD", "value": "${secretEnvValue}" }
        ]
      }
    ]
  }
}
EOF
elif [ "$1" = "ecs" ] && [ "$2" = "register-task-definition" ]; then
  echo '{"taskDefinition":{"revision":2}}'
elif [ "$1" = "ecs" ] && [ "$2" = "update-service" ]; then
  printf '%s' "$*" > "${updateArgsFile}"
  echo '{"service":{"serviceName":"example-svc"}}'
fi
`
        );

        const result = spawnSync(
            ECS_DEPLOY_SCRIPT,
            [],
            {
                cwd: workDir,
                encoding: "utf8",
                env: {
                    PATH: `${stubBin}:${process.env.PATH}`,
                    AWS_DEFAULT_REGION: "eu-central-1",
                    ECS_TASK_FAMILY: "example",
                    ECS_CLUSTER: "example-cluster",
                    ECS_SERVICE_NAME: "example-svc",
                },
            }
        );

        assert.equal(result.status, 0, `stderr: ${result.stderr}`);
        assert.ok(!result.stdout.includes(secretEnvValue), `Secret leaked to stdout: ${result.stdout}`);
        assert.ok(!result.stderr.includes(secretEnvValue), `Secret leaked to stderr: ${result.stderr}`);

        const updateArgs = fs.readFileSync(updateArgsFile, "utf8");
        assert.match(updateArgs, /--task-definition example:2/);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("aws/ecs/deploy.mjs exits with a clear error when imagedefinitions.json is missing", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-ecs-missing-"));
    try {
        const result = spawnSync(ECS_DEPLOY_SCRIPT, [], {
            cwd: tmpDir,
            encoding: "utf8",
            env: {
                PATH: process.env.PATH,
                AWS_DEFAULT_REGION: "eu-central-1",
                ECS_TASK_FAMILY: "example",
                ECS_CLUSTER: "example-cluster",
                ECS_SERVICE_NAME: "example-svc",
            },
        });

        assert.equal(result.status, 1);
        assert.match(result.stderr, /imagedefinitions\.json missing or has no imageUri/);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("aws/ecs/deploy.mjs stops directly when aws ecs describe-task-definition fails", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-ecs-fail-"));
    const stubBin = path.join(tmpDir, "bin");
    fs.mkdirSync(stubBin);

    try {
        fs.writeFileSync(
            path.join(tmpDir, "imagedefinitions.json"),
            JSON.stringify([{ name: "app", imageUri: "123456789012.dkr.ecr.eu-central-1.amazonaws.com/example:99" }])
        );
        writeExecutable(
            path.join(stubBin, "aws"),
            "#!/bin/sh\necho 'An error occurred (ClientException) when calling DescribeTaskDefinition' >&2\nexit 254\n"
        );

        const result = spawnSync(ECS_DEPLOY_SCRIPT, [], {
            cwd: tmpDir,
            encoding: "utf8",
            env: {
                PATH: `${stubBin}:${process.env.PATH}`,
                AWS_DEFAULT_REGION: "eu-central-1",
                ECS_TASK_FAMILY: "example",
                ECS_CLUSTER: "example-cluster",
                ECS_SERVICE_NAME: "example-svc",
            },
        });

        assert.equal(result.status, 254);
        assert.match(result.stderr, /DescribeTaskDefinition/);
        assert.ok(!result.stderr.includes("invalid JSON"), `Unexpected parse error: ${result.stderr}`);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
