# CloudWatch alarm notifications

On Node.js 22 or later, install the package and use this entry point in `index.mjs` with Lambda handler `index.handler`.

~~~js
export { handler } from "@horat1us/release-utils/notify/aws-cloudwatch";
~~~

Provide optional peers `@aws-sdk/client-cloudwatch` and, for Parameter Store, `@aws-sdk/client-ssm`
from the runtime or bundle. Both load on first use. Run the function in the alarm's region.

## EventBridge rule

Use the native [alarm state change event](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/cloudwatch-and-eventbridge.html).
This filter sends alarms and recoveries while excluding initial OK and insufficient data.

~~~json
{
  "source": ["aws.cloudwatch"],
  "detail-type": ["CloudWatch Alarm State Change"],
  "detail": {
    "$or": [
      { "state": { "value": ["ALARM"] } },
      { "state": { "value": ["OK"] }, "previousState": { "value": ["ALARM"] } }
    ]
  }
}
~~~

The example matches every alarm in the account and region. Limit the rule to the intended
alarms with `resources` (alarm ARNs) or a prefix filter on `detail.alarmName`.

With a broader filter the handler also accepts `INSUFFICIENT_DATA` and any `OK`.
Only an OK after ALARM gets `#resolved`. Unknown states and unrelated events are ignored.
The Open button uses the event region and URL-encoded alarm name. No SNS wrapper is supported.

## Settings and permissions

| Setting | Required | Purpose |
|---|---|---|
| `TELEGRAM_BOT_API_KEY` | Yes | Bot token |
| `TELEGRAM_CHAT_ID` | Yes | Destination chat |
| `TELEGRAM_THREAD_ID` | No | Explicit forum topic |
| `TELEGRAM_THREAD_MAP` | No | [Forum topic map](telegram-notify.md#forum-topics) |
| `TELEGRAM_SILENT` | No | [Silent mode](telegram-notify.md#silent-notifications), default `non-prod` |
| `TELEGRAM_MESSAGE_TAG` | No | Alarm tag key for [recovery replies](#recovery-replies), direct value only |

Except for `TELEGRAM_MESSAGE_TAG`, set each value directly or supply a parameter name in its `_PARAMETER` variant.
Grant `ssm:GetParameter` on those parameters and `kms:Decrypt` for a customer-managed key.
Successful reads are cached per function container.

Grant `cloudwatch:ListTagsForResource` on the alarm ARNs. The handler
[reads the tags](https://docs.aws.amazon.com/AmazonCloudWatch/latest/APIReference/API_ListTagsForResource.html)
on each invocation. Missing tags are optional. An explicit `RELEASE_ORGANIZATION` takes precedence.

| Alarm tag | Override setting | Notice field |
|---|---|---|
| ReleaseOrganization | RELEASE_ORGANIZATION_TAG | Organization |
| ReleaseProject | RELEASE_PROJECT_TAG | Project |
| Environment | RELEASE_ENVIRONMENT_TAG | dev, test, staging or production |
| NotificationTags | NOTIFICATION_TAGS_TAG | Space-separated custom hashtags |

Malformed supported events, configuration errors, AWS errors and permanent delivery errors fail the invocation.
Exhausted transient delivery errors produce a warning and return. The handler does not forward state reasons.

## Routing by resource tag

Use the [same tag routing settings as CodePipeline](aws-codepipeline-notify.md#routing-by-resource-tag).
Leave `TELEGRAM_THREAD_ID` and its parameter alternative unset because an explicit topic wins.

## Recovery replies

Set `TELEGRAM_MESSAGE_TAG=TelegramMessage` to reply to the original alarm on recovery.
Leave it unset to keep plain notices and read-only access. Reserve a distinct tag key
for each function notifying on the same alarm. Avoid keys used for other metadata.

After delivering ALARM, the handler saves the configured chat, the returned topic
(only for a topic message) and message ID in one [alarm tag](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-Tagging.html).

~~~text
1 2026-01-15T09:30:12.345+0000 -1001234567890:42:5678
~~~

Version 1 uses spaces between the version, exact ALARM `detail.state.timestamp` and
one or more `chat:topic:message` entries. The writer emits one entry. An empty topic
means no topic, as in `@channel::5678`. Readers ignore trailing entry fields, skip
malformed entries and leave unknown versions untouched.

For OK after ALARM, the existing tag lookup supplies the record. The start must equal
`detail.previousState.timestamp` exactly. Only the matching chat and resolved topic
receive a reply. After delivery the handler removes the matching version 1 record.
Other transitions leave it alone. Failed delivery never changes the tag.

If recovery arrives before the write or another tool removes the tag, the handler
sends a plain recovery. A new ALARM overwrites the previous record regardless of version.
If recovery cleanup overlaps the next ALARM, it can remove the newer record, leaving the next recovery unthreaded. Tools that
manage tags may report drift. Values over 256 characters are skipped with a warning.
Tag write and removal failures warn without retrying an already delivered notice.

Add these permissions only when enabled. Scope the resource and key to the function.
The [Null condition](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_elements_condition_operators.html)
requires the tag keys to be present because `ForAllValues` alone also matches an absent key set.

~~~json
{
  "Effect": "Allow",
  "Action": ["cloudwatch:TagResource", "cloudwatch:UntagResource"],
  "Resource": "arn:aws:cloudwatch:us-east-1:123456789012:alarm:example-api-*",
  "Condition": {
    "ForAllValues:StringEquals": { "aws:TagKeys": ["TelegramMessage"] },
    "Null": { "aws:TagKeys": "false" }
  }
}
~~~
