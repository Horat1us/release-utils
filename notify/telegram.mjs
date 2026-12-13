import { redactSecrets as redact } from "../utils/redact.mjs";
import { requestJson, withRetry as retry } from "../utils/http.mjs";

function validateResponse(data, secrets) {
    if (data && data.ok) {
        return Promise.resolve(data.result);
    }
    const description = data && typeof data.description === "string"
        ? data.description
        : "Unknown Telegram API error";
    return Promise.reject(
        new Error(redact(`Telegram sendMessage failed: ${description}`, secrets))
    );
}

export async function sendMessage(payload, { apiKey, dryRun, telegramApiBaseUrl, sleep, secrets }) {
    if (dryRun) {
        console.log(redact(JSON.stringify(payload, null, 2), secrets));
        return { dryRun: true, payload };
    }

    const url = `${telegramApiBaseUrl.replace(/\/+$/, "")}/bot${apiKey}/sendMessage`;

    const data = await retry("Telegram sendMessage", () => requestJson(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
    }), { sleep, secrets });

    return validateResponse(data, secrets);
}
