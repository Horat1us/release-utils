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
        "--url=https://example.com/?a=1&b=2", "--url-style=button", "--actor=j=doe", "--commit=v1.2", "--dry-run"
    ), {
        releaseType: "web", environment: "staging", tags: "a,b", project: "site",
        url: "https://example.com/?a=1&b=2", urlStyle: "button", actor: "j=doe", commit: "v1.2", dryRun: true,
    });
    assert.deepEqual(parse(), {});
    for (const [args, silent] of [[["--silent"], "always"], [["--silent=never"], "never"]]) {
        assert.equal(parse(...args).silent, silent);
    }
    assert.throws(() => parse("--dry-run=true"), /--dry-run does not take a value/);
});

test("resolveTelegramConfig prefers TELEGRAM_* variables and falls back to the deprecated names with a warning", () => {
    const key = FAKE_BOT_TOKEN;
    const legacyKey = "987654321:Legacy+Secret_Token";
    const deprecated = [/^Warning: BOT_API_KEY is deprecated .* use TELEGRAM_BOT_API_KEY/, /^Warning: CHAT_ID is deprecated .* use TELEGRAM_CHAT_ID/];
    const cases = [
        { env: { TELEGRAM_BOT_API_KEY: key, TELEGRAM_CHAT_ID: "-1" }, warnings: [] },
        { env: { BOT_API_KEY: key, CHAT_ID: "-1" }, warnings: deprecated },
        {
            env: { TELEGRAM_BOT_API_KEY: ` ${key} `, BOT_API_KEY: ` ${legacyKey} `, TELEGRAM_CHAT_ID: "-1", CHAT_ID: "-2" },
            warnings: [/^Warning: both TELEGRAM_BOT_API_KEY and deprecated BOT_API_KEY are set; using TELEGRAM_BOT_API_KEY\./, /^Warning: both TELEGRAM_CHAT_ID and deprecated CHAT_ID are set/],
        },
        { env: { TELEGRAM_BOT_API_KEY: "  ", BOT_API_KEY: key, TELEGRAM_CHAT_ID: "", CHAT_ID: "-1" }, warnings: deprecated },
    ];
    for (const { env, warnings: expected } of cases) {
        const { result, warnings } = withWarnings(() => resolveTelegramConfig({}, env));
        assert.equal(result.apiKey, key);
        assert.equal(result.chatId, "-1");
        assert.equal(warnings.length, expected.length, warnings.join("\n"));
        expected.forEach((pattern, i) => assert.match(warnings[i], pattern));
        for (const value of Object.values(env).map((v) => v.trim()).filter(Boolean)) {
            assert.ok(!warnings.join("\n").includes(value), "A warning printed a value");
        }
    }
    assert.throws(() => resolveTelegramConfig({}, { TELEGRAM_CHAT_ID: "-1" }), /^Error: Missing required environment variable TELEGRAM_BOT_API_KEY$/);
    assert.throws(() => resolveTelegramConfig({}, { TELEGRAM_BOT_API_KEY: key }), /^Error: Missing required environment variable TELEGRAM_CHAT_ID$/);
    assert.deepEqual(resolveTelegramConfig({ dryRun: true }, {}), { apiKey: undefined, chatId: undefined, silentMode: "non-prod", dryRun: true });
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
