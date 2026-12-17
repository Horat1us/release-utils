import { toHashtag } from "./hashtag.mjs";

export const RELEASE_TYPES = {
    android: { platform: 'Android' },
    ios: { platform: 'iOS' },
    web: {},
    backend: {},
    internal: {},
    telegram: {},
    package: {},
};

export const ENVIRONMENTS = {
    'dev': { emoji: '🛠️' },
    'test': { emoji: '🧪' },
    'staging': { emoji: '🔬' },
    'production': {}
};

const SILENT_MODES = ['non-prod', 'never', 'on-success', 'always'];
const SILENT_ALIASES = { 'false': 'never', '0': 'never', 'true': 'always', '1': 'always' };
export const NON_PRODUCTION = ['dev', 'test', 'staging'];
const URL_STYLES = ['link', 'button'];
// Accepted `--status` / `RELEASE_STATUS` values (case-insensitive) and the status each one means. `skipped` sends nothing.
export const STATUSES = ["success", "failed", "cancelled", "superseded", "waiting"];
const STATUS_VALUES = {
    success: 'success', succeeded: 'success',
    failed: 'failed', failure: 'failed',
    cancelled: 'cancelled', canceled: 'cancelled',
    superseded: 'superseded',
    waiting: 'waiting',
    skipped: 'skipped',
};

export const collectSecrets = (env = process.env) => {
    const candidates = new Set();

    const add = (value) => {
        if (typeof value === "string" && value.length > 0) {
            candidates.add(value);
        }
    };

    // BOT_API_KEY is not read as a credential, but a stale token left in the environment must still be redacted.
    for (const botApiKey of [env.TELEGRAM_BOT_API_KEY, env.BOT_API_KEY]) {
        if (typeof botApiKey === "string" && botApiKey.trim().length > 0) {
            const trimmed = botApiKey.trim();
            add(botApiKey);
            add(trimmed);
            add(encodeURIComponent(trimmed));
        }
    }

    // GITHUB_AUTH_TOKEN is not read, but a token left in a build must still be redacted.
    const githubToken = env.GITHUB_AUTH_TOKEN;
    if (typeof githubToken === "string" && githubToken.trim().length > 0) {
        const trimmed = githubToken.trim();
        add(githubToken);
        add(trimmed);
        add(Buffer.from(githubToken, "utf-8").toString("base64"));
        add(Buffer.from(trimmed, "utf-8").toString("base64"));
    }

    return Array.from(candidates).sort((a, b) => b.length - a.length);
};

export const parseArguments = (argv = process.argv) => {
    const args = argv.slice(2);
    const parsed = {};
    
    for (const arg of args) {
        if (arg.startsWith('--release-type=')) {
            parsed.releaseType = arg.split('=')[1];
        }
        if (arg.startsWith('--environment=')) {
            parsed.environment = arg.split('=')[1];
        }
        if (arg === '--thread-id' || arg.startsWith('--thread-id=')) {
            parsed.threadId = arg.slice('--thread-id='.length);
        }
        if (arg.startsWith('--tags=')) {
            parsed.tags = arg.split('=')[1];
        }
        if (arg.startsWith('--organization=')) {
            parsed.organization = arg.slice('--organization='.length);
        }
        if (arg.startsWith('--project=')) {
            parsed.project = arg.slice('--project='.length);
        }
        if (arg.startsWith('--url=')) {
            parsed.url = arg.slice('--url='.length);
        }
        if (arg.startsWith('--commit=')) {
            parsed.commit = arg.slice('--commit='.length);
        }
        if (arg.startsWith('--step=')) {
            parsed.step = arg.slice('--step='.length);
        }
        if (arg.startsWith('--note=')) {
            parsed.note = arg.slice('--note='.length);
        }
        if (arg.startsWith('--actor=')) {
            parsed.actor = arg.slice('--actor='.length);
        }
        if (arg.startsWith('--status=')) {
            parsed.status = arg.slice('--status='.length);
        }
        if (arg.startsWith('--url-style=')) {
            parsed.urlStyle = arg.split('=')[1];
        }
        if (arg === '--silent' || arg.startsWith('--silent=')) {
            parsed.silent = arg.split('=')[1] ?? 'always';
        }
        if (arg === '--dry-run') {
            parsed.dryRun = true;
        } else if (arg.startsWith('--dry-run=')) {
            throw new Error('Error: --dry-run does not take a value');
        }
    }
    
    return parsed;
};

// Reads a TELEGRAM_* variable. An empty or whitespace-only value counts as unset.
const readTelegramVariable = (env, name, required = true) => {
    const value = (env[name] || "").trim();
    if (!value && required) {
        throw new Error(`Missing required environment variable ${name}`);
    }
    return value || undefined;
};

export const checkReleaseType = (releaseType) => {
    if (!(releaseType in RELEASE_TYPES)) {
        throw new Error(`Error: Invalid release type "${releaseType}". Valid types: ${Object.keys(RELEASE_TYPES).join(', ')}`);
    }
};

export const checkEnvironment = (environment) => {
    if (!Object.hasOwn(ENVIRONMENTS, environment)) {
        throw new Error(`Error: Invalid environment "${environment}". Valid environments: ${Object.keys(ENVIRONMENTS).join(', ')}`);
    }
};

export const parseThreadId = (value, source) => {
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
        throw new Error(`Error: Invalid ${source}: expected a positive integer thread ID`);
    }
    return Number(value);
};

export const parseThreadMap = (value) => {
    const topics = new Map();
    const seen = new Set();
    for (const entry of value.split(/\s*,\s*|\s+/)) {
        const match = /^([\w-]+(?:\.[\w-]+)*):([^:]+)$/.exec(entry);
        if (!match) {
            throw new Error("Error: Invalid TELEGRAM_THREAD_MAP entry: expected key:id");
        }
        const [, rawKey, rawId] = match;
        let key = rawKey;
        if (key.startsWith("tag.")) {
            const tag = toHashtag(rawKey.slice(4));
            if (!tag) {
                throw new Error("Error: Invalid TELEGRAM_THREAD_MAP tag name");
            }
            key = "tag." + tag.slice(1);
        }
        if (seen.has(key)) {
            throw new Error(`Error: Duplicate TELEGRAM_THREAD_MAP key "${key}"`);
        }
        seen.add(key);
        const id = parseThreadId(rawId, `TELEGRAM_THREAD_MAP entry for "${key}"`);
        if (key.startsWith('tag.') || key === 'default' || Object.hasOwn(ENVIRONMENTS, key)
            || (key.startsWith('status.') && STATUSES.includes(key.slice(7)))
            || (key.startsWith('type.') && Object.hasOwn(RELEASE_TYPES, key.slice(5)))) {
            topics.set(key, id);
        } else {
            console.warn(`Warning: ignoring unknown TELEGRAM_THREAD_MAP key "${key}"`);
        }
    }
    return topics;
};

export const parseSilentMode = (value) => {
    const silentMode = SILENT_ALIASES[value] || value;
    if (!SILENT_MODES.includes(silentMode)) {
        throw new Error(`Error: Invalid silent mode "${value}". Valid modes: ${SILENT_MODES.join(', ')}, true, false, 1, 0`);
    }
    return silentMode;
};

// Under --dry-run nothing is sent: no bot key is needed, and a missing chat ID is left out of the payload.
export const resolveTelegramConfig = (args, env) => {
    const apiKey = readTelegramVariable(env, "TELEGRAM_BOT_API_KEY", !args.dryRun);
    const chatId = readTelegramVariable(env, "TELEGRAM_CHAT_ID", !args.dryRun);

    // CLI, then the process environment (never env.json), then `non-prod`. An empty value counts as unset.
    const silentMode = parseSilentMode(args.silent || (env.TELEGRAM_SILENT || "").trim() || "non-prod");

    const config = { apiKey, chatId, silentMode, dryRun: args.dryRun };
    const threadId = (env.TELEGRAM_THREAD_ID || "").trim();
    const threadMap = (env.TELEGRAM_THREAD_MAP || "").trim();
    if (args.threadId !== undefined) {
        config.threadId = parseThreadId(args.threadId, "--thread-id");
    } else if (threadId) {
        config.threadId = parseThreadId(threadId, "TELEGRAM_THREAD_ID");
    }
    if (threadMap) {
        config.threadMap = parseThreadMap(threadMap);
    }
    return config;
};

const resolveReleaseType = (args, env, fromEnvJson) => {
    const validTypesList = Object.keys(RELEASE_TYPES).join('|');
    const type = fromEnvJson || args.releaseType || env.RELEASE_TYPE;
    if (!type) {
        console.warn(`Warning: --release-type argument is available. Usage: --release-type=${validTypesList}`);
    } else {
        checkReleaseType(type);
    }
    return type;
};

const resolveEnvironment = (args, env, fromEnvJson) => {
    const resolvedEnv = fromEnvJson || args.environment || env.RELEASE_ENVIRONMENT;
    if (resolvedEnv) {
        checkEnvironment(resolvedEnv);
    }
    return resolvedEnv;
};

// The release URL as `link` or `button`, from env.json, then the flag, then the variable.
const resolveReleaseUrl = (args, env, fromEnvJson = {}) => {
    const url = fromEnvJson.RELEASE_URL || args.url || env.RELEASE_URL;
    const style = fromEnvJson.RELEASE_URL_STYLE || args.urlStyle || env.RELEASE_URL_STYLE || 'link';
    return checkReleaseUrl(url, style);
};

// The URL must be http(s) and the style `link` or `button`; the style is checked even without a URL.
export const checkReleaseUrl = (url, style) => {
    if (!URL_STYLES.includes(style)) {
        throw new Error(`Error: Invalid release URL style "${style}". Valid styles: ${URL_STYLES.join(', ')}`);
    }
    let protocol;
    try {
        protocol = url && new URL(url).protocol;
    } catch {}
    if (url && protocol !== 'http:' && protocol !== 'https:') {
        throw new Error('Error: Invalid release URL: use an http:// or https:// URL');
    }
    return url ? { url, style } : undefined;
};

// The release status from env.json, then the flag, then the variable; undefined when unset, so the source decides.
// The deprecated FAILURE only triggers a warning here. Warnings name variables, never values.
const resolveStatus = (args, env, fromEnvJson = "") => {
    const value = (fromEnvJson || args.status || env.RELEASE_STATUS || "").trim();
    if ((env.FAILURE || "").trim()) {
        console.warn(value
            ? "Warning: both RELEASE_STATUS and deprecated FAILURE are set; using RELEASE_STATUS. Remove FAILURE."
            : "Warning: FAILURE is deprecated; use RELEASE_STATUS instead.");
    }
    if (!value) {
        return undefined;
    }
    const status = STATUS_VALUES[value.toLowerCase()];
    if (!status) {
        throw new Error(`Error: Invalid release status "${value}". Valid statuses: ${Object.keys(STATUS_VALUES).join(', ')}`);
    }
    return status;
};

export const resolveReleaseConfig = (args, env, variables = {}) => {
    const releaseType = resolveReleaseType(args, env, variables.RELEASE_TYPE);
    const environment = resolveEnvironment(args, env, variables.RELEASE_ENVIRONMENT);
    const releaseUrl = resolveReleaseUrl(args, env, variables);
    const status = resolveStatus(args, env, variables.RELEASE_STATUS);
    const tags = variables.RELEASE_TAGS || args.tags || env.RELEASE_TAGS || "";
    const organization = variables.RELEASE_ORGANIZATION || args.organization || env.RELEASE_ORGANIZATION;
    const project = variables.RELEASE_PROJECT || args.project || env.RELEASE_PROJECT;
    const actor = variables.RELEASE_ACTOR || args.actor || env.RELEASE_ACTOR;
    const step = variables.RELEASE_STEP || args.step || env.RELEASE_STEP;
    const note = variables.RELEASE_NOTE || args.note || env.RELEASE_NOTE;
    return { releaseType, environment, releaseUrl, status, tags, organization, project, actor, step, note };
};
