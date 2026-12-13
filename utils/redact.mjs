const TELEGRAM_BOT_PATH_PATTERN = /(\/bot)(\d+:[A-Za-z0-9_-]+)/g;
const AUTH_HEADER_PATTERN = /((?:proxy-)?authorization\s*[:=]\s*(?:basic|bearer|token)\s+)([^\s'"\\,;]+)/gi;

export const redactSecrets = (input, secrets = []) => {
    let text = typeof input === "string" ? input : String(input);

    for (const secret of secrets) {
        if (secret) {
            text = text.split(secret).join("[REDACTED]");
        }
    }

    return text
        .replace(TELEGRAM_BOT_PATH_PATTERN, "$1[REDACTED]")
        .replace(AUTH_HEADER_PATTERN, "$1[REDACTED]");
};

export const createSafeHttpError = (context, error, secrets = []) => {
    let message;

    if (error && error.response) {
        const { status, statusText, data } = error.response;
        const detail = data && typeof data === "object"
            ? (typeof data.description === "string" ? data.description
                : (typeof data.message === "string" ? data.message : ""))
            : "";
        const statusPart = `HTTP ${status}${statusText ? ` ${statusText}` : ""}`;
        message = `${context} failed (${statusPart})${detail ? `: ${detail}` : ""}`;
    } else {
        const code = error && typeof error.code === "string" ? error.code : "";
        const detail = error && typeof error.message === "string" && error.message.length > 0
            ? error.message
            : "Unknown error";
        message = `${context} failed${code ? ` (${code})` : ""}: ${detail}`;
    }

    return new Error(redactSecrets(message, secrets));
};

export const formatErrorForLog = (error, secrets = []) => {
    if (error instanceof Error) {
        const summary = error.stack || `${error.name}: ${error.message}`;
        return redactSecrets(summary, secrets);
    }
    return redactSecrets(String(error), secrets);
};
