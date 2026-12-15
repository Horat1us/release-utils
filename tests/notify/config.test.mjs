import test from "node:test";
import assert from "node:assert/strict";

import { collectSecrets, parseArguments, resolveTelegramConfig, resolveReleaseConfig } from "../../notify/config.mjs";
import { captureWarnings, FAKE_BOT_TOKEN, FAKE_GH_TOKEN, FAKE_GH_TOKEN_B64 } from "./helpers.mjs";

const parse = (...args) => parseArguments(["node", "telegram-notify-deploy", ...args]);

// Runs fn and returns its result together with the warnings it printed.
const withWarnings = (fn) => {
    const { warnings, restore } = captureWarnings();
    try {
        return { result: fn(), warnings };
    } finally {
        restore();
    }
};

test("collectSecrets lists the bot key and the GitHub token in every form they could be printed", () => {
    const secrets = collectSecrets({
        TELEGRAM_BOT_API_KEY: ` ${FAKE_BOT_TOKEN} `,
        BOT_API_KEY: "987654321:Legacy+Secret_Token",
        GITHUB_AUTH_TOKEN: FAKE_GH_TOKEN,
    });
    for (const form of [
        ` ${FAKE_BOT_TOKEN} `, FAKE_BOT_TOKEN, encodeURIComponent(FAKE_BOT_TOKEN), "987654321:Legacy+Secret_Token",
        FAKE_GH_TOKEN, FAKE_GH_TOKEN_B64, encodeURIComponent("987654321:Legacy+Secret_Token"),
    ]) {
        assert.ok(secrets.includes(form), `Missing ${form}`);
    }
    assert.deepEqual(collectSecrets({ TELEGRAM_BOT_API_KEY: "  " }), []);
});

test("parseArguments reads every flag, and rejects --dry-run with a value", () => {
    assert.deepEqual(parse(
        "--release-type=web", "--environment=staging", "--tags=a,b", "--project=site",
        "--url=https://example.com/?a=1&b=2", "--url-style=button", "--actor=j=doe", "--commit=v1.2", "--status=Cancelled", "--dry-run"
    ), {
        releaseType: "web", environment: "staging", tags: "a,b", project: "site",
        url: "https://example.com/?a=1&b=2", urlStyle: "button", actor: "j=doe", commit: "v1.2", status: "Cancelled", dryRun: true,
    });
    assert.deepEqual(parse(), {});
    for (const [args, silent] of [[["--silent"], "always"], [["--silent=never"], "never"]]) {
        assert.equal(parse(...args).silent, silent);
    }
    assert.throws(() => parse("--dry-run=true"), /--dry-run does not take a value/);
});

const TELEGRAM_CASES = [
    { name: "TELEGRAM_* variables work without warnings", env: { TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN, TELEGRAM_CHAT_ID: "-1" } },
    { name: "TELEGRAM_* variables are trimmed", env: { TELEGRAM_BOT_API_KEY: ` ${FAKE_BOT_TOKEN} `, TELEGRAM_CHAT_ID: " -1 " } },
    { name: "only BOT_API_KEY fails naming TELEGRAM_BOT_API_KEY", env: { BOT_API_KEY: FAKE_BOT_TOKEN, TELEGRAM_CHAT_ID: "-1" }, error: /^Error: Missing required environment variable TELEGRAM_BOT_API_KEY$/ },
    { name: "only CHAT_ID fails naming TELEGRAM_CHAT_ID", env: { TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN, CHAT_ID: "-1" }, error: /^Error: Missing required environment variable TELEGRAM_CHAT_ID$/ },
    { name: "blank TELEGRAM_* variables count as unset even when the old names are set", env: { TELEGRAM_BOT_API_KEY: "  ", BOT_API_KEY: FAKE_BOT_TOKEN, TELEGRAM_CHAT_ID: "", CHAT_ID: "-1" }, error: /^Error: Missing required environment variable TELEGRAM_BOT_API_KEY$/ },
];

for (const { name, env, error } of TELEGRAM_CASES) {
    test(`resolveTelegramConfig: ${name}`, () => {
        const { result, warnings } = withWarnings(() => (error ? assert.throws(() => resolveTelegramConfig({}, env), error) : resolveTelegramConfig({}, env)));
        assert.deepEqual(warnings, []);
        if (!error) {
            assert.equal(result.apiKey, FAKE_BOT_TOKEN);
            assert.equal(result.chatId, "-1");
        }
    });
}

test("resolveTelegramConfig under --dry-run needs no key and leaves out a missing chat ID", () => {
    assert.deepEqual(resolveTelegramConfig({ dryRun: true }, { BOT_API_KEY: FAKE_BOT_TOKEN, CHAT_ID: "-1" }), { apiKey: undefined, chatId: undefined, silentMode: "non-prod", dryRun: true });
});

test("collectSecrets still redacts a leftover BOT_API_KEY that is no longer read", () => {
    const secrets = collectSecrets({ BOT_API_KEY: ` ${FAKE_BOT_TOKEN}+x ` });
    for (const form of [` ${FAKE_BOT_TOKEN}+x `, `${FAKE_BOT_TOKEN}+x`, encodeURIComponent(`${FAKE_BOT_TOKEN}+x`)]) {
        assert.ok(secrets.includes(form), `Missing ${form}`);
    }
});

test("resolveTelegramConfig takes the silent mode from --silent, then TELEGRAM_SILENT, then non-prod", () => {
    const base = { TELEGRAM_BOT_API_KEY: FAKE_BOT_TOKEN, TELEGRAM_CHAT_ID: "-1" };
    const cases = [
        [{}, {}, "non-prod"],
        [{}, { TELEGRAM_SILENT: "  " }, "non-prod"],
        [{}, { TELEGRAM_SILENT: "on-success" }, "on-success"],
        [{ silent: "never" }, { TELEGRAM_SILENT: "always" }, "never"],
        [{ silent: "always" }, { TELEGRAM_SILENT: "never" }, "always"],
        [{ silent: "false" }, {}, "never"], [{ silent: "0" }, {}, "never"],
        [{ silent: "true" }, {}, "always"], [{ silent: "1" }, {}, "always"],
    ];
    for (const [args, env, expected] of cases) {
        assert.equal(resolveTelegramConfig(args, { ...base, ...env }).silentMode, expected, JSON.stringify([args, env]));
    }
    assert.throws(() => resolveTelegramConfig({}, { ...base, TELEGRAM_SILENT: "sometimes" }), /Invalid silent mode "sometimes"/);
});

test("resolveReleaseConfig validates the release type and environment, and takes the type from variables, then --release-type, then RELEASE_TYPE", () => {
    const resolve = (args, env, variables) => withWarnings(() => resolveReleaseConfig(args, env, variables));
    assert.equal(resolve({ releaseType: "package" }, {}).result.releaseType, "package");
    assert.equal(resolve({ releaseType: "web" }, { RELEASE_TYPE: "ios" }, { RELEASE_TYPE: "android" }).result.releaseType, "android");
    assert.equal(resolve({ releaseType: "web" }, { RELEASE_TYPE: "ios" }).result.releaseType, "web");
    assert.equal(resolve({}, { RELEASE_TYPE: "ios" }).result.releaseType, "ios");
    assert.equal(resolve({}, { RELEASE_ENVIRONMENT: "test" }, { RELEASE_ENVIRONMENT: "staging" }).result.environment, "staging");

    const missing = resolve({}, {});
    assert.equal(missing.result.releaseType, undefined);
    assert.match(missing.warnings.join("\n"), /--release-type/);
    assert.throws(() => resolve({ releaseType: "mobile" }, {}), /Invalid release type "mobile"/);
    assert.throws(() => resolve({ environment: "moon" }, {}), /Invalid environment "moon"/);
});

test("resolveReleaseConfig takes the organization, project, tags and actor from variables, then the flag, then the environment", () => {
    const resolve = (args, env, variables) => withWarnings(() => resolveReleaseConfig({ releaseType: "web", ...args }, env, variables)).result;
    const cli = { organization: "cli", project: "cli", tags: "cli", actor: "cli" };
    const fromEnv = { RELEASE_ORGANIZATION: "env", RELEASE_PROJECT: "env", RELEASE_TAGS: "env", RELEASE_ACTOR: "env" };
    const cases = [
        [cli, fromEnv, { RELEASE_ORGANIZATION: "json", RELEASE_PROJECT: "json", RELEASE_TAGS: "json", RELEASE_ACTOR: "json" }, "json", "json", "json"],
        [cli, fromEnv, undefined, "cli", "cli", "cli"],
        [{}, fromEnv, undefined, "env", "env", "env"],
        [{}, {}, undefined, undefined, "", undefined],
    ];
    for (const [args, env, variables, project, tags, actor] of cases) {
        const config = resolve(args, env, variables);
        assert.equal(config.organization, project);
        assert.equal(config.project, project);
        assert.equal(config.tags, tags);
        assert.equal(config.actor, actor);
    }
});

test("resolveReleaseConfig takes the release URL and style from variables, then the flags, then the environment", () => {
    const resolve = (args, env, variables) => withWarnings(() => resolveReleaseConfig({ releaseType: "web", ...args }, env, variables)).result.releaseUrl;
    const url = (u, style = "link") => ({ url: u, style });
    assert.equal(resolve({}, { RELEASE_URL_STYLE: "button" }), undefined);
    assert.deepEqual(resolve({}, { RELEASE_URL: "https://env.example.com" }), url("https://env.example.com"));
    assert.deepEqual(
        resolve({ url: "https://cli.example.com", urlStyle: "button" }, { RELEASE_URL: "https://env.example.com", RELEASE_URL_STYLE: "link" }),
        url("https://cli.example.com", "button")
    );
    assert.deepEqual(
        resolve({ url: "https://cli.example.com", urlStyle: "link" }, {}, { RELEASE_URL: "https://json.example.com", RELEASE_URL_STYLE: "button" }),
        url("https://json.example.com", "button")
    );
    for (const bad of ["ftp://example.com/release", "javascript:alert(1)", "not a url"]) {
        assert.throws(() => resolve({}, { RELEASE_URL: bad }), /Invalid release URL: use an http/);
    }
    assert.throws(() => resolve({}, { RELEASE_URL: "https://example.com", RELEASE_URL_STYLE: "banner" }), /Invalid release URL style "banner"/);
});

test("thread IDs are positive integers and malformed or duplicate map entries fail", () => {
    const resolve = (env, ...args) => resolveTelegramConfig(parse("--dry-run", ...args), env);
    for (const id of ["0", "01", "-1", "1.5", "1e2", "abc", "9007199254740993"]) {
        assert.throws(() => resolve({}, `--thread-id=${id}`), /Invalid --thread-id/);
        assert.throws(() => resolve({ TELEGRAM_THREAD_ID: id }), /Invalid TELEGRAM_THREAD_ID/);
        assert.throws(() => resolve({ TELEGRAM_THREAD_MAP: `test:${id}` }), /Invalid TELEGRAM_THREAD_MAP/);
    }
    for (const flag of ["--thread-id", "--thread-id=", "--thread-id=2=3"]) {
        assert.throws(() => resolve({}, flag), /Invalid --thread-id/);
    }
    for (const map of [
        "test", "test:", ":1", "test:1:2", "type.:1", ".type:1", "type..android:1",
        "test:1,", "test:1,,dev:2", "test:1 test:2", "type.web:1,type.web:2",
    ]) {
        assert.throws(() => resolve({ TELEGRAM_THREAD_MAP: map }), /TELEGRAM_THREAD_MAP/, map);
    }
});

test("shared maps warn about unknown keys and keep the supported routes", () => {
    const { warnings, result } = withWarnings(() => resolveTelegramConfig({ dryRun: true }, {
        TELEGRAM_THREAD_MAP: " preview:2, type.desktop:4 production:7,type.android.production:5 ",
    }));
    assert.deepEqual(result.threadMap, new Map([["production", 7]]));
    assert.equal(warnings.length, 3);
    assert.match(warnings[0], /TELEGRAM_THREAD_MAP.*preview/);
    assert.match(warnings[1], /TELEGRAM_THREAD_MAP.*type\.desktop/);
    assert.match(warnings[2], /TELEGRAM_THREAD_MAP.*type\.android\.production/);
});

// Every accepted status value, in any case, and the status it means.
const statusValueCases = [
    ["success", "success"], ["Succeeded", "success"],
    ["failed", "failed"], ["FAILURE", "failed"],
    ["cancelled", "cancelled"], ["Canceled", "cancelled"],
    ["superseded", "superseded"],
    ["skipped", "skipped"],
];
for (const [value, status] of statusValueCases) {
    test(`resolveReleaseConfig reads the status "${value}" as ${status}`, () => {
        const { result, warnings } = withWarnings(() => resolveReleaseConfig({ releaseType: "web", status: value }, {}));
        assert.equal(result.status, status);
        assert.deepEqual(warnings, []);
    });
}

test("resolveReleaseConfig takes the status from variables, then the flag, then the environment", () => {
    const resolve = (args, env, variables) => withWarnings(() => resolveReleaseConfig({ releaseType: "web", ...args }, env, variables)).result.status;
    assert.equal(resolve({ status: "failed" }, { RELEASE_STATUS: "canceled" }, { RELEASE_STATUS: "superseded" }), "superseded");
    assert.equal(resolve({ status: "failed" }, { RELEASE_STATUS: "canceled" }), "failed");
    assert.equal(resolve({}, { RELEASE_STATUS: "canceled" }), "cancelled");
    assert.equal(resolve({}, { RELEASE_STATUS: "  " }), undefined);
    assert.equal(resolve({}, {}), undefined);
});

test("resolveReleaseConfig rejects an unknown status", () => {
    assert.throws(() => resolveReleaseConfig({ releaseType: "web", status: "done" }, {}), /Invalid release status "done"/);
});

const failureWarningCases = [
    { name: "FAILURE alone", args: {}, env: { FAILURE: "1" }, warnings: [/^Warning: FAILURE is deprecated; use RELEASE_STATUS instead\.$/] },
    { name: "FAILURE with --status", args: { status: "failed" }, env: { FAILURE: "0" }, warnings: [/^Warning: both RELEASE_STATUS and deprecated FAILURE are set; using RELEASE_STATUS\./] },
    { name: "FAILURE with RELEASE_STATUS", args: {}, env: { FAILURE: "0", RELEASE_STATUS: "cancelled" }, warnings: [/^Warning: both RELEASE_STATUS and deprecated FAILURE are set/] },
    { name: "an empty FAILURE", args: {}, env: { FAILURE: "" }, warnings: [] },
];
for (const { name, args, env, warnings } of failureWarningCases) {
    test(`resolveReleaseConfig warns about ${name} without printing a value`, () => {
        const result = withWarnings(() => resolveReleaseConfig({ releaseType: "web", ...args }, env));
        assert.equal(result.warnings.length, warnings.length);
        warnings.forEach((pattern, i) => assert.match(result.warnings[i], pattern));
        assert.ok(!result.warnings.join("\n").includes("cancelled"));
    });
}
