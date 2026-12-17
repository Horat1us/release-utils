import { sendAlarmNotice } from "./api.mjs";
import { createTelegramOptions, lazyClient, sendNotice, trim } from "./aws-settings.mjs";
import { checkEnvironment } from "./config.mjs";

const states = new Set(["ALARM", "OK", "INSUFFICIENT_DATA"]);

// Read only the fields we know. Later writers may append fields or destinations.
function recoveryTargets(record, start) {
    if (!start || !record?.startsWith("1 " + start + " ")) {
        return [];
    }
    const targets = [];
    for (const entry of record.split(" ").slice(2)) {
        const [chatId, threadId, id] = entry.split(":");
        if (chatId && (!threadId || /^[1-9]\d*$/.test(threadId)) && /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id))) {
            targets.push({ chatId, threadId: threadId || undefined, messageId: Number(id) });
        }
    }
    return targets;
}

export const createHandler = ({
    cloudwatch = lazyClient(() => import("@aws-sdk/client-cloudwatch"), "CloudWatchClient"),
    ssm, send = sendAlarmNotice, env,
} = {}) => {
    const telegramOptions = createTelegramOptions(ssm);
    return async (event) => {
        if (event?.source !== "aws.cloudwatch" || event["detail-type"] !== "CloudWatch Alarm State Change") {
            return;
        }
        const { detail, region, resources } = event;
        const state = detail?.state?.value;
        if (!trim(state)) {
            throw new Error("Missing alarm state");
        }
        if (!states.has(state)) {
            return;
        }
        const { alarmName: name, previousState } = detail;
        const previous = previousState?.value;
        if (previousState !== undefined && !states.has(previous)) {
            throw new Error("Invalid previous alarm state");
        }
        if (!trim(name) || !/^[a-z][a-z0-9-]+-\d+$/.test(trim(region)) || region !== trim(region)) {
            throw new Error("Invalid alarm name or region");
        }
        const arn = Array.isArray(resources) && resources.find(value => {
            const match = /^arn:aws[a-z-]*:cloudwatch:([a-z0-9-]+):\d{12}:alarm:([\s\S]+)$/.exec(typeof value === "string" ? value : "");
            return match && match[1] === region && match[2] === name;
        });
        if (!arn) {
            throw new Error("Missing matching CloudWatch alarm ARN");
        }

        const vars = env ?? process.env;
        const telegram = await telegramOptions(vars);
        const { Tags = [] } = await cloudwatch("ListTagsForResource", { ResourceARN: arn });
        const read = (key, fallback) => {
            const tag = trim(vars[key]) || fallback;
            return trim(Tags.find(item => item.Key === tag)?.Value) || undefined;
        };
        const environment = read("RELEASE_ENVIRONMENT_TAG", "Environment");
        if (environment) {
            checkEnvironment(environment);
        }
        const url = "https://" + region + ".console.aws.amazon.com/cloudwatch/home?region=" + region
            + "#alarmsV2:alarm/" + encodeURIComponent(name);
        const key = trim(vars.TELEGRAM_MESSAGE_TAG);
        const record = key && Tags.find(tag => tag.Key === key)?.Value;
        const options = { telegram };
        if (key && state === "OK" && previous === "ALARM") {
            options.replyTo = recoveryTargets(record, previousState.timestamp);
        }
        const message = await sendNotice(send, {
            name, region, state: state.toLowerCase(), previousState: previous?.toLowerCase(),
            organization: trim(vars.RELEASE_ORGANIZATION) || read("RELEASE_ORGANIZATION_TAG", "ReleaseOrganization"),
            project: read("RELEASE_PROJECT_TAG", "ReleaseProject"),
            environment, tags: read("NOTIFICATION_TAGS_TAG", "NotificationTags")?.split(/\s+/),
            alarmUrl: { url, style: "button" },
        }, options);

        // A post-delivery failure must never trigger a second notification.
        if (!key || !message) {
            return;
        }
        try {
            if (state === "ALARM" && detail.state.timestamp && message.message_id) {
                const topic = message.is_topic_message ? message.message_thread_id : "";
                const value = `1 ${detail.state.timestamp} ${telegram.chatId}:${topic}:${message.message_id}`;
                if (value.length > 256) {
                    console.warn("Skipping CloudWatch message tag longer than 256 characters");
                    return;
                }
                await cloudwatch("TagResource", { ResourceARN: arn, Tags: [{ Key: key, Value: value }] });
            } else if (options.replyTo?.length) {
                await cloudwatch("UntagResource", { ResourceARN: arn, TagKeys: [key] });
            }
        } catch (error) {
            const operation = state === "ALARM" ? "TagResource" : "UntagResource";
            console.warn(`CloudWatch ${operation} failed after Telegram delivery: ${error.name}: ${error.message}`);
        }
    };
};

export const handler = createHandler();
