import { sendAlarmNoticeWith, sendDeployNoticeWith } from "./deliver.mjs";

/**
 * Sends one deploy notice to Telegram from explicit values. Reads no environment and no files.
 * Rejects with a plain `Error` for a bad value, and with `error.transient === true` when Telegram
 * stays unreachable after the retries.
 *
 * @param {{
 *   status: 'success'|'failed'|'cancelled'|'superseded'|'waiting',
 *   organization?: string, project?: string, environment?: string, releaseType?: string,
 *   version?: string, tag?: string, branch?: string,
 *   commit?: { sha?: string, url?: string, message?: string, author?: string },
 *   changes?: { from: string, fromSha: string, toSha: string, total: number, truncated: boolean, commits: object[] },
 *   previousCommit?: string, repositoryUrl?: string, actor?: string, tags?: string[],
 *   releaseUrl?: { url: string, style?: 'link'|'button' },
 *   run?: { provider?: string, label: string, url: string, number?: string|number, durationMs?: number },
 *   step?: string, failedStep?: string, note?: string,
 * }} deployment
 * @param {{
 *   telegram: { botApiKey?: string, chatId?: string|number, threadId?: number,
 *     threadMap?: Object<string, number>, silent?: string },
 *   dryRun?: boolean,
 * }} options
 * @returns {Promise<object>} The Telegram message, or `{ dryRun: true, payload }` under `dryRun`.
 */
export const sendDeployNotice = (deployment, options) => sendDeployNoticeWith(deployment, options);

/** @typedef {'alarm'|'ok'|'insufficient_data'} AlarmState */

/**
 * Send an alarm from explicit values with the same delivery options as sendDeployNotice.
 * @param {{ name: string, state: AlarmState, previousState?: AlarmState,
 *   organization?: string, project?: string, environment?: string, region?: string,
 *   tags?: string[], alarmUrl?: { url: string, style?: 'link'|'button' } }} alarm
 * @param {Parameters<typeof sendDeployNotice>[1] & {
 *   replyTo?: Array<{ chatId: string|number, threadId?: string|number, messageId: number }>
 * }} options
 */
export const sendAlarmNotice = (alarm, options) => sendAlarmNoticeWith(alarm, options);
