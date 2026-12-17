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

For each setting, use either a direct value or the parameter name in its `_PARAMETER` variant.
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
