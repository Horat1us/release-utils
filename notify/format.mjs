import { groupChanges, readChanges, summary } from "./changes.mjs";
import { toHashtag } from "./hashtag.mjs";
import { RELEASE_TYPES, ENVIRONMENTS, NON_PRODUCTION } from "./config.mjs";

export { toHashtag };

/**
 * What a CI source reports about a deploy. Raw values only; HTML is rendered by `buildPayload`.
 * @typedef {Object} DeployContext
 * @property {'success'|'failed'|'cancelled'|'superseded'|'waiting'} status
 * @property {string} [organization]
 * @property {string} [project]
 * @property {string} [version] META_VERSION only
 * @property {string} [tag]
 * @property {string} [branch]
 * @property {string} [commitUrl]
 * @property {string} [author]
 * @property {string|object} [changes]
 * @property {string} [commitMessage]
 * @property {string} [shortCommit]
 * @property {string} [headCommit]
 * @property {string} [prevCommit]
 * @property {string} [repoUrl]
 * @property {{ provider?: string, label: string, url: string, number?: string, durationMs?: number }} [run]
 *   The CI run, the first item of the CI line; without a `url` there is no item.
 * @property {string} [failedStep] Alias for step.
 */

// The header emoji of each status; the hashtag is the status name.
const STATUS_EMOJI = { success: "✅", failed: "🛑", cancelled: "⏹️", superseded: "⏭️", waiting: "✋" };

const COMMIT_SHA_IN_URL = /\/commit\/([0-9a-f]{7,40})/i;

/**
 * Escapes HTML special characters to prevent formatting issues
 * @param {string} text
 * @returns {string}
 */
function escapeHtml(text) {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

// `42s`, `2m 14s` or `1h 5m`.
const formatDuration = (ms) => {
    const seconds = Math.floor(ms / 1000);
    if (seconds < 60) {
        return `${seconds}s`;
    }
    return seconds < 3600
        ? `${Math.floor(seconds / 60)}m ${seconds % 60}s`
        : `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m`;
};

// Telegram `disable_notification`: the message arrives without sound. Failures and waiting notices stay loud unless `always`;
// cancelled and superseded runs follow the success rules.
const isSilent = (mode, status, environment) => mode === 'always'
    || (status !== 'failed' && status !== 'waiting'
        && (mode === 'on-success' || (mode === 'non-prod' && NON_PRODUCTION.includes(environment))));

function classificationLines(identity, classification) {
    const seen = new Set();
    const line = (values) => {
        const tags = [];
        for (const value of values) {
            const tag = toHashtag(value);
            if (tag && !seen.has(tag)) {
                seen.add(tag);
                tags.push(tag);
            }
        }
        return tags.join(" · ");
    };
    return [line(identity), line(classification)].filter(Boolean).join("\n");
}

/**
 * @param {DeployContext} context
 * @param {{ chatId?: string, silentMode: string, releaseType?: string, environment?: string,
 *   threadId?: number, threadMap?: Map<string, number>,
 *   releaseUrl?: { url: string, style: string }, tags: string, organization?: string, project?: string, actor?: string,
 *   step?: string, note?: string }} config
 */
export function buildPayload(context, config) {
    const { releaseType, environment, releaseUrl, tags = "", actor, step = context.failedStep, note } = config;
    let {
        status, project, version, tag, branch, commitUrl: url, author, commitMessage, shortCommit,
        headCommit, prevCommit, repoUrl, run,
    } = context;

    project = config.project || project;
    const urlCommit = url?.match(COMMIT_SHA_IN_URL)?.[1];
    // The hash follows the link, so both name the same commit when GIT_COMMIT_URL is set explicitly.
    shortCommit = (urlCommit || shortCommit)?.slice(0, 7);
    headCommit = headCommit || urlCommit;

    const marker = ENVIRONMENTS[environment]?.emoji || "";
    const platform = RELEASE_TYPES[releaseType]?.platform;
    const title = [project && `<b>${escapeHtml(project)}</b>`, platform].filter(Boolean).join(" · ");
    const ref = version || tag || branch || shortCommit;
    const header = [STATUS_EMOJI[status] + marker, title, ref && `<code>${escapeHtml(String(ref))}</code>`].filter(Boolean).join(" ");
    const hashtags = classificationLines(
        [config.organization || context.organization, project],
        [status, releaseType, environment, ...tags.split(/[\s,]+/)],
    );

    const commitLine = [];
    if (branch) {
        commitLine.push(`<code>${escapeHtml(branch)}</code>`);
    }
    if (shortCommit && url) {
        commitLine.push(`<a href="${escapeHtml(url)}">${escapeHtml(shortCommit)}</a>`);
    }
    if (author) {
        commitLine.push(`👤 ${toHashtag(author) || escapeHtml(author)}`);
    }
    // Who started the release, when it is not the author.
    if (actor && (toHashtag(actor) || actor) !== (toHashtag(author) || author)) {
        commitLine.push(`▶️ ${toHashtag(actor) || escapeHtml(actor)}`);
    }

    const text = (commitMessage || "").replace(/\r\n/g, "\n").trimEnd();
    const shortenedText = text.length > 3000
        ? `${text.slice(0, 2999).replace(/[\uD800-\uDBFF]$/, '')}…`
        : text;

    const ciLine = [];
    if (run?.url) {
        const number = run.number ? ` #${escapeHtml(String(run.number))}` : "";
        ciLine.push((run.provider ? `${escapeHtml(run.provider)} ` : "")
            + `<a href="${escapeHtml(run.url)}">${escapeHtml(run.label)}${number}</a>`
            + (run.durationMs !== undefined ? ` (${formatDuration(run.durationMs)})` : ""));
    }
    const changes = readChanges(context.changes);
    if (changes && repoUrl) {
        const compare = `${repoUrl}/compare/${changes.fromSha}...${changes.toSha}`;
        ciLine.push(`<a href="${escapeHtml(compare)}">All changes</a>`);
    } else if (repoUrl && headCommit && prevCommit && !/^0+$/.test(prevCommit) && prevCommit !== headCommit) {
        ciLine.push(`<a href="${escapeHtml(`${repoUrl}/compare/${prevCommit}...${headCommit}`)}">Diff</a>`);
    }
    if (releaseUrl?.style === 'link') {
        ciLine.push(`<a href="${escapeHtml(releaseUrl.url)}">Open ↗</a>`);
    }

    const before = [
        header,
        status === "failed" && step && `Failed at <b>${escapeHtml(String(step))}</b>`,
        status === "waiting" && step && `Waiting at <b>${escapeHtml(String(step))}</b>`,
        note && `<blockquote>${escapeHtml(note)}</blockquote>`,
    ].filter(Boolean);
    const after = [
        commitLine.join(" · "),
        hashtags,
        ciLine.join(" · "),
    ].filter(Boolean);
    const fixed = [...before, ...after].join("\n\n").replace(/<[^>]+>/g, "").replace(/&\w+;|&#039;/g, "_");
    const content = changes ? releaseNotes(changes, 4096 - fixed.length - 2)
        : shortenedText && `<blockquote expandable>${escapeHtml(shortenedText)}</blockquote>`;
    const message = [...before, content, ...after].filter(Boolean).join("\n\n");
    return telegramPayload(message, status, config, resolveThread(config, status));
}

function shorten(text, limit) {
    return text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

function releaseNotes(changes, budget) {
    if (budget <= 0) return "";
    const sections = groupChanges(changes);
    const intro = shorten(summary(changes, sections), budget);
    let remaining = budget - intro.length - 1;
    const lines = [];
    function append(text, bold = false) {
        if (remaining < text.length) return false;
        remaining -= text.length + 1;
        lines.push(bold ? `<b>${escapeHtml(text)}</b>` : escapeHtml(text));
        return true;
    }
    for (const { title, items, label } of sections) {
        if (title === "Internal") {
            if (sections.length > 1) append(label(items.length));
            continue;
        }
        if (remaining < title.length + 4) break;
        append(title, true);
        for (const { description } of items.slice(0, 5)) {
            if (remaining < 3) break;
            append("• " + shorten(description, remaining - 2));
        }
        if (items.length > 5 && !append("  +" + label(items.length - 5).replace(" ", " more "))) break;
    }
    return escapeHtml(intro) + (lines.length ? `\n<blockquote expandable>${lines.join("\n")}</blockquote>` : "");
}

const ALARM_EMOJI = { alarm: "🔴", ok: "🟢", insufficient_data: "⚪" };

export function buildAlarmPayload({ name, state, previousState, organization, project, region, replyTo }, config) {
    const { environment, releaseUrl, tags } = config;
    const label = state === "ok" && previousState === "alarm" ? "resolved" : state;
    const title = project ? '<b>' + escapeHtml(project) + '</b> · ' : "";
    const header = ALARM_EMOJI[state] + (ENVIRONMENTS[environment]?.emoji || "") + " " + title + escapeHtml(name.trim());
    const hashtags = classificationLines([organization, project], [label, environment, region, ...tags.split(/[\s,]+/)]);
    const link = releaseUrl?.style === "link" && '<a href="' + escapeHtml(releaseUrl.url) + '">Open ↗</a>';
    const message = [header, hashtags, link].filter(Boolean).join("\n\n");
    const payload = telegramPayload(message, state === "alarm" ? "failed" : "success", config, resolveThread(config));
    const target = replyTo?.find(({ chatId, threadId }) =>
        String(chatId) === payload.chat_id && String(threadId ?? "") === String(payload.message_thread_id ?? ""));
    if (target) {
        payload.reply_parameters = { message_id: target.messageId, allow_sending_without_reply: true };
    }
    return payload;
}

function resolveThread({ threadId, threadMap, tags = "", releaseType, environment }, status) {
    if (threadId !== undefined || !threadMap) {
        return threadId;
    }
    const custom = new Set(tags.split(/[\s,]+/).map(toHashtag));
    for (const [key, id] of threadMap) {
        if (key.startsWith("tag.") && custom.has("#" + key.slice(4))) {
            return id;
        }
    }
    if (status && threadMap.has('status.' + status)) {
        return threadMap.get('status.' + status);
    }
    return threadMap.get('type.' + releaseType) ?? threadMap.get(environment) ?? threadMap.get('default');
}

function telegramPayload(message, status, config, threadId) {
    const { chatId, silentMode, environment, releaseUrl } = config;
    const replyMarkup = releaseUrl?.style === 'button'
        ? { "inline_keyboard": [[{ "text": "Open ↗", "url": releaseUrl.url }]] }
        : undefined;
    return {
        "chat_id": chatId,
        "message_thread_id": threadId,
        "parse_mode": "HTML",
        "text": message,
        "link_preview_options": { "is_disabled": true },
        "disable_notification": isSilent(silentMode, status, environment) || undefined,
        "reply_markup": replyMarkup,
    };
}
