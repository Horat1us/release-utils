import { sendDeployNoticeWith } from "./deliver.mjs";

/**
 * Sends one deploy notice to Telegram from explicit values. Reads no environment and no files.
 * Rejects with a plain `Error` for a bad value, and with `error.transient === true` when Telegram
 * stays unreachable after the retries.
 *
 * @param {{
 *   status: 'success'|'failed'|'cancelled'|'superseded',
 *   organization?: string, project?: string, environment?: string, releaseType?: string,
 *   version?: string, tag?: string, branch?: string,
 *   commit?: { sha?: string, url?: string, message?: string, author?: string },
 *   previousCommit?: string, repositoryUrl?: string, actor?: string, tags?: string[],
 *   releaseUrl?: { url: string, style?: 'link'|'button' },
 *   run?: { provider?: string, label: string, url: string, number?: string|number, durationMs?: number },
 *   failedStep?: string,
 * }} deployment
 * @param {{
 *   telegram: { botApiKey?: string, chatId?: string|number, threadId?: number,
 *     threadMap?: Object<string, number>, silent?: string },
 *   dryRun?: boolean,
 * }} options
 * @returns {Promise<object>} The Telegram message, or `{ dryRun: true, payload }` under `dryRun`.
 */
export const sendDeployNotice = (deployment, options) => sendDeployNoticeWith(deployment, options);
