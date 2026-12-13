import { createSafeHttpError } from "./redact.mjs";

const REQUEST_TIMEOUT_MS = 10_000;
const TRANSIENT_CODES = [
    "ECONNRESET", "ECONNABORTED", "ETIMEDOUT", "ECONNREFUSED", "EAI_AGAIN", "ENOTFOUND", "EPIPE",
    "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT",
];
const BACKOFF_MS = [1000, 3000];
const MAX_SERVER_WAIT_MS = 30_000;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// fetch reports network failures as "fetch failed" with the real code on `cause`, and a timeout as a
// TimeoutError. Keep only the code and message, so no URL, header or cause reaches the caller.
const toNetworkError = (error) => {
    if (error && error.name === "TimeoutError") {
        return Object.assign(new Error(`timeout of ${REQUEST_TIMEOUT_MS}ms exceeded`), { code: "ETIMEDOUT" });
    }
    const source = error && error.cause instanceof Error ? error.cause : error;
    const message = source && typeof source.message === "string" ? source.message : "Unknown error";
    return Object.assign(new Error(message), { code: source ? source.code : undefined });
};

// Resolves with the parsed JSON body; a non-2xx status rejects with a plain `response` for retries and logs.
export const requestJson = async (url, init) => {
    let response;
    let text;
    try {
        response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        text = await response.text();
    } catch (error) {
        throw toNetworkError(error);
    }

    let data = text;
    try {
        data = JSON.parse(text);
    } catch {}

    if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`);
        error.response = {
            status: response.status,
            statusText: response.statusText,
            headers: Object.fromEntries(response.headers),
            data,
        };
        throw error;
    }
    return data;
};

const isTransientError = (error) => {
    const status = error && error.response && error.response.status;
    if (status) {
        return status === 429 || status >= 500;
    }
    return Boolean(error) && TRANSIENT_CODES.includes(error.code);
};

const getServerWaitMs = (error) => {
    const response = error && error.response;
    const seconds = Number.parseInt(
        response?.data?.parameters?.retry_after ?? response?.headers?.["retry-after"],
        10
    );
    return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
};

export const withRetry = async (context, request, { attempts = 3, sleep = defaultSleep, secrets = [] } = {}) => {
    for (let attempt = 1; ; attempt++) {
        try {
            return await request();
        } catch (error) {
            if (!isTransientError(error)) {
                throw createSafeHttpError(context, error, secrets);
            }
            const delay = getServerWaitMs(error) ?? BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length) - 1];
            if (attempt >= attempts || delay > MAX_SERVER_WAIT_MS) {
                const wrapped = createSafeHttpError(context, error, secrets);
                wrapped.transient = true;
                throw wrapped;
            }
            const reason = error.response ? `HTTP ${error.response.status}` : error.code;
            console.warn(`${context}: attempt ${attempt}/${attempts} failed (${reason}), retrying in ${delay / 1000}s`);
            await sleep(delay);
        }
    }
};

export { defaultSleep as sleep };
