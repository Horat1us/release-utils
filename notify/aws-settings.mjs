import { parseSilentMode, parseThreadId, parseThreadMap } from "./config.mjs";

const SETTINGS = ["TELEGRAM_BOT_API_KEY", "TELEGRAM_CHAT_ID", "TELEGRAM_THREAD_ID", "TELEGRAM_THREAD_MAP", "TELEGRAM_SILENT"];

export const trim = (value) => (typeof value === "string" ? value.trim() : "");

// An AWS call as `(operation, input) => output`; the SDK is imported on the first call only.
export const lazyClient = (load, clientName) => {
    let loaded;
    return async (operation, input) => {
        loaded ??= load().then((sdk) => ({ sdk, client: new sdk[clientName]() }));
        const { sdk, client } = await loaded;
        return client.send(new sdk[`${operation}Command`](input));
    };
};

export const createTelegramOptions = (ssm = lazyClient(() => import("@aws-sdk/client-ssm"), "SSMClient")) => {
    const parameters = new Map();
    // One Parameter Store read per name and container; a failed read is not cached.
    const parameter = (name) => {
        if (!parameters.has(name)) {
            const read = ssm("GetParameter", { Name: name, WithDecryption: true }).then(({ Parameter }) => trim(Parameter?.Value));
            read.catch(() => parameters.delete(name));
            parameters.set(name, read);
        }
        return parameters.get(name);
    };

    // A setting from `<NAME>` or from the Parameter Store parameter named by `<NAME>_PARAMETER`; never both.
    const setting = async (vars, name) => {
        const [value, parameterName] = [trim(vars[name]), trim(vars[`${name}_PARAMETER`])];
        if (value && parameterName) {
            throw new Error(`Error: Set either ${name} or ${name}_PARAMETER, not both`);
        }
        return parameterName ? (await parameter(parameterName)) || undefined : value || undefined;
    };

    return async (vars) => {
        const [botApiKey, chatId, threadId, threadMap, silent] = await Promise.all(SETTINGS.map((name) => setting(vars, name)));
        for (const [name, value] of [["TELEGRAM_BOT_API_KEY", botApiKey], ["TELEGRAM_CHAT_ID", chatId]]) {
            if (!value) {
                throw new Error(`Missing required setting ${name} or ${name}_PARAMETER`);
            }
        }
        // Lambda logs thrown errors, so never echo untrusted setting values.
        const validate = (name, parse) => {
            try {
                return parse();
            } catch {
                throw new Error("Invalid setting " + name);
            }
        };
        return {
            botApiKey, chatId,
            silent: silent && validate("TELEGRAM_SILENT", () => parseSilentMode(silent)),
            threadId: threadId && parseThreadId(threadId, "TELEGRAM_THREAD_ID"),
            threadMap: threadMap && validate("TELEGRAM_THREAD_MAP", () =>
                Object.fromEntries(parseThreadMap(threadMap, { hideKeys: true }))),
        };
    };
};

// A transient Telegram failure is logged and not thrown; omit response bodies and settings.
export const sendNotice = async (send, notice, options) => {
    try {
        await send(notice, options);
    } catch (error) {
        if (error?.transient !== true) {
            throw error;
        }
        console.warn("Telegram notice not delivered: retries exhausted");
    }
};
