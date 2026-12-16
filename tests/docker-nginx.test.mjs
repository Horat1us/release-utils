import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NGINX_BUILD_SCRIPT = path.resolve(__dirname, "../docker/nginx/build.sh");
const DEFAULT_BASE_IMAGE = "docker.io/bobra/nginx:1.31.4.4@sha256:66aef2a3ddd4028eaa78fa333ca384943a99e92aa43c0e8eeffc3e8aa483afea";

// Runs docker/nginx/build.sh from <tmp>/project (build directory "dist") with stub aws and docker
// that record their argv; docker also records the Dockerfile from stdin and the static-conf context.
function runNginxBuild({ args = ["dist"], env = {}, files = {} } = {}) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-utils-docker-nginx-"));
    const stubBin = path.join(tmpDir, "bin");
    const projectDir = path.join(tmpDir, "project");
    const out = (name) => path.join(tmpDir, name);
    fs.mkdirSync(stubBin);
    fs.mkdirSync(path.join(projectDir, "dist"), { recursive: true });

    try {
        fs.writeFileSync(path.join(projectDir, "package.json"), JSON.stringify({ name: "example-app", version: "1.2.3" }));
        fs.writeFileSync(path.join(projectDir, "dist/index.html"), "<html></html>\n");
        for (const [name, content] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(projectDir, name)), { recursive: true });
            fs.writeFileSync(path.join(projectDir, name), content);
        }
        fs.writeFileSync(
            path.join(stubBin, "docker"),
            `#!/bin/sh
printf '%s\\n' "$*" >> "${out("argv.log")}"
if [ "$1" = "build" ]; then
  cat > "${out("Dockerfile")}"
  for arg in "$@"; do
    case "$arg" in nginx-static-conf=*) cp "\${arg#nginx-static-conf=}/static.conf" "${out("static.conf")}" ;; esac
  done
fi
`,
            { mode: 0o755 }
        );
        fs.writeFileSync(path.join(stubBin, "aws"), `#!/bin/sh\nprintf 'aws %s\\n' "$*" >> "${out("argv.log")}"\necho 123456789012\n`, { mode: 0o755 });

        const before = fs.readdirSync(projectDir, { recursive: true }).sort();
        const result = spawnSync("bash", [NGINX_BUILD_SCRIPT, ...args], {
            cwd: projectDir,
            encoding: "utf8",
            env: { PATH: `${stubBin}:${process.env.PATH}`, ...env },
        });
        const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
        return {
            result,
            argv: read(out("argv.log")),
            dockerfile: read(out("Dockerfile")),
            staticConf: read(out("static.conf")),
            imageDefs: read(path.join(projectDir, "imagedefinitions.json")),
            before,
            after: fs.readdirSync(projectDir, { recursive: true }).filter((f) => f !== "imagedefinitions.json").sort(),
        };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

test("docker/nginx/build.sh prints one deprecation warning and still builds", () => {
    const { result, argv } = runNginxBuild();

    assert.equal(result.status, 0, `stderr: ${result.stderr}`);
    assert.equal(result.stderr.match(/docker-build-nginx is deprecated/g)?.length, 1, result.stderr);
    assert.match(result.stderr, /CONTAINER_NAME=nginx docker-build <directory> Dockerfile/);
    assert.ok(argv.includes("push docker.io/exampleapp:1.2.3"), argv);
});

test("docker/nginx/build.sh root mode replaces /index.html with the fallback file", () => {
    for (const [args, fallback] of [[["dist"], "index.html"], [["dist", "404.html"], "404.html"]]) {
        const { result, argv, dockerfile } = runNginxBuild({ args });

        assert.equal(result.status, 0, `stderr: ${result.stderr}`);
        assert.equal(argv, "build -t docker.io/exampleapp:1.2.3 --rm --compress -f- dist\npush docker.io/exampleapp:1.2.3\n");
        assert.ok(dockerfile.includes(`sed -i "s|/index.html|/${fallback}|g" /etc/nginx/static.conf`), dockerfile);
    }
});

test("docker/nginx/build.sh NGINX_BASE_PATH writes locations for the path without its trailing slash", () => {
    const { result, dockerfile } = runNginxBuild({ args: ["dist", "app.html"], env: { NGINX_BASE_PATH: "/cabinet/" } });

    assert.equal(result.status, 0, `stderr: ${result.stderr}`);
    assert.ok(dockerfile.includes("location = /cabinet {\\n  root /static;\\n  try_files /app.html =404;"), dockerfile);
    assert.ok(dockerfile.includes("try_files $uri /cabinet/app.html;"), dockerfile);
    assert.ok(!dockerfile.includes("/cabinet//"), dockerfile);
});

test("docker/nginx/build.sh NGINX_BASE_PATH revalidates the fallback file, HTML and unversioned JSON", () => {
    const { result, dockerfile } = runNginxBuild({ args: ["dist", "app.txt"], env: { NGINX_BASE_PATH: "/cabinet" } });
    const noCache = '\\n  add_header Cache-Control "no-cache";';

    assert.equal(result.status, 0, `stderr: ${result.stderr}`);
    assert.ok(dockerfile.includes(`try_files /app.txt =404;${noCache}`), dockerfile);
    assert.ok(dockerfile.includes(`location = /cabinet/app.txt {\\n  alias /static/app.txt;${noCache}`), dockerfile);
    assert.ok(dockerfile.includes(`location ~* ^/cabinet/(.+\\.html)$ {\\n  alias /static/$1;${noCache}`), dockerfile);
    assert.ok(dockerfile.includes("location ~* ^/cabinet/(.+\\.json)$ {\\n  alias /static/$1;\\n  access_log off;\\n  add_header Cache-Control $json_cache_control;"), dockerfile);
});

test("docker/nginx/build.sh uses the digest-pinned base image unless NGINX_BASE_IMAGE is set", () => {
    for (const [env, image] of [[{}, DEFAULT_BASE_IMAGE], [{ NGINX_BASE_IMAGE: "example.org/nginx:test" }, "example.org/nginx:test"]]) {
        const { result, dockerfile } = runNginxBuild({ env });

        assert.equal(result.status, 0, `stderr: ${result.stderr}`);
        assert.equal(dockerfile.split("\n")[0], `FROM ${image}`);
    }
});

test("docker/nginx/build.sh installs NGINX_STATIC_CONF without writing into the caller's directory", () => {
    const conf = "location / { return 204; }\n";
    const { result, argv, dockerfile, staticConf, before, after } = runNginxBuild({
        env: { NGINX_STATIC_CONF: "nginx/static.conf" },
        files: { "nginx/static.conf": conf },
    });

    assert.equal(result.status, 0, `stderr: ${result.stderr}`);
    assert.match(argv, /^build -t docker\.io\/exampleapp:1\.2\.3 --rm --compress --build-context nginx-static-conf=\S+ -f- dist$/m);
    assert.ok(dockerfile.includes("COPY --from=nginx-static-conf static.conf /etc/nginx/static.conf\n"), dockerfile);
    assert.equal(staticConf, conf);
    assert.deepEqual(after, before);
});

test("docker/nginx/build.sh rejects invalid configuration before calling aws or docker", () => {
    const cases = [
        [{ NGINX_STATIC_CONF: "missing.conf" }, ["dist"], /NGINX_STATIC_CONF file not found: missing\.conf/],
        [{ NGINX_STATIC_CONF: "package.json", NGINX_BASE_PATH: "/app" }, ["dist"], /cannot be used together/],
        [{}, ["dist", "a|b.html"], /may contain only/],
        [{ NGINX_BASE_PATH: "/app\n}" }, ["dist"], /may contain only/],
    ];
    for (const [env, args, error] of cases) {
        const { result, argv } = runNginxBuild({ args, env: { CODEBUILD_BUILD_ID: "example:1", ...env } });

        assert.equal(result.status, 1);
        assert.match(result.stderr, error);
        assert.equal(argv, "");
    }
});

test("docker/nginx/build.sh writes CONTAINER_NAME and the image to imagedefinitions.json", () => {
    for (const [env, name] of [[{}, "nginx"], [{ CONTAINER_NAME: "web" }, "web"]]) {
        const { result, imageDefs } = runNginxBuild({ env: { IMAGE_REPOSITORY: "example/site", IMAGE_TAG: "7", ...env } });

        assert.equal(result.status, 0, `stderr: ${result.stderr}`);
        assert.deepEqual(JSON.parse(imageDefs), [{ name, imageUri: "docker.io/example/site:7" }]);
    }
});
