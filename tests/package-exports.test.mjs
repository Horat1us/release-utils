import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGE = "@horat1us/release-utils";

// Packs the repository and installs the tarball into a temporary project, as a consumer would.
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-pack-"));
const app = path.join(temp, "app");
fs.mkdirSync(app);
fs.writeFileSync(path.join(app, "package.json"), '{ "name": "consumer", "private": true, "type": "module" }');
const [{ filename }] = JSON.parse(execFileSync("npm", ["pack", "--json", "--pack-destination", temp], { cwd: ROOT, encoding: "utf8" }));
execFileSync("npm", ["install", "--no-audit", "--no-fund", path.join(temp, filename)], { cwd: app, stdio: "ignore" });
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));

const importFromApp = (specifier) => spawnSync(process.execPath, ["--input-type=module", "-e",
    `const m = await import(${JSON.stringify(specifier)}); console.log(Object.keys(m).join(","));`], { cwd: app, encoding: "utf8" });

test("the package root cannot be imported", () => {
    const result = importFromApp(PACKAGE);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /ERR_PACKAGE_PATH_NOT_EXPORTED/);
});

test("the notify entry point exports both notification functions", () => {
    const result = importFromApp(`${PACKAGE}/notify`);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), "sendAlarmNotice,sendDeployNotice");
});

test("the ECR handler loads without the AWS SDK installed", () => {
    const result = importFromApp(PACKAGE + "/aws/ecr-protect-images");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), "createHandler,handler");
});

test("the aws-cloudwatch entry point loads without the AWS SDK installed", () => {
    const result = importFromApp(PACKAGE + "/notify/aws-cloudwatch");
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.trim().split(",").includes("handler"));
});

test("the aws-codepipeline entry point exports handler without the AWS SDK installed", () => {
    const result = importFromApp(`${PACKAGE}/notify/aws-codepipeline`);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.trim().split(",").includes("handler"), result.stdout);
});

for (const internal of ["notify/config.mjs", "notify/deliver.mjs", "utils/redact.mjs", "utils/http.mjs", "release.mjs"]) {
    test(`${internal} cannot be imported through the package name`, () => {
        const result = importFromApp(`${PACKAGE}/${internal}`);
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /ERR_PACKAGE_PATH_NOT_EXPORTED/);
    });
}

test("package.json can be read through the package name", () => {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e",
        `import { createRequire } from "node:module"; console.log(createRequire(import.meta.url)(${JSON.stringify(`${PACKAGE}/package.json`)}).name);`], { cwd: app, encoding: "utf8" });
    assert.equal(result.stdout.trim(), PACKAGE);
});

// Every bin, run from the installed package with something that needs no network.
const stubs = path.join(temp, "stubs");
fs.mkdirSync(stubs);
fs.writeFileSync(path.join(stubs, "docker"), "#!/bin/sh\necho \"docker $*\"\n", { mode: 0o755 });
const binCases = [
    { bin: "release", args: ["bad"], status: 1, stderr: /Invalid Release Type/ },
    { bin: "aws-ecs-deploy", args: ["--help"], status: 0, stdout: /Usage: aws-ecs-deploy/ },
    { bin: "codebuild-export-git-env", args: [], status: 0, stdout: /^\{/ },
    { bin: "docker-build", args: [], status: 0, stdout: /Building docker\.io\// },
    { bin: "export-json-env", args: ["--help"], status: 0, stdout: /Usage: export-json-env/ },
    {
        bin: "telegram-notify-deploy", args: ["--dry-run", "--release-type=web"], status: 0, stdout: /"parse_mode": "HTML"/,
        env: { GITHUB_REPOSITORY: "example-org/example-api", GIT_COMMIT_MESSAGE: "fix: x", GIT_COMMIT_AUTHOR: "dev", GIT_COMMIT_URL: "https://github.com/example-org/example-api/commit/a1b2c3d" },
    },
];
for (const { bin, args, status, stdout, stderr, env } of binCases) {
    test(`the ${bin} bin runs from the installed package`, () => {
        const cwd = fs.mkdtempSync(path.join(temp, "run-"));
        const result = spawnSync(path.join(app, "node_modules", ".bin", bin), args, {
            cwd, encoding: "utf8", env: { PATH: `${stubs}:${process.env.PATH}`, ...env },
        });
        assert.equal(result.status, status, result.stderr);
        if (stdout) {
            assert.match(result.stdout, stdout);
        }
        if (stderr) {
            assert.match(result.stderr, stderr);
        }
    });
}
