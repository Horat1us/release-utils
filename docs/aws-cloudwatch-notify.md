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

With a broader filter the handler also accepts `INSUFFICIENT_DATA` and any `OK`.
Only an OK after ALARM gets `#resolved`. Unknown states and unrelated events are ignored.
The Open button uses the event region and URL-encoded alarm name in the standard AWS partition.
Other partitions receive the notice without a button because their console domains differ. No SNS wrapper is supported.

## Settings and permissions

Set `TELEGRAM_BOT_API_KEY` and `TELEGRAM_CHAT_ID`. Optional settings are `TELEGRAM_THREAD_ID`,
`TELEGRAM_THREAD_MAP` and `TELEGRAM_SILENT`. See [topics and sound](telegram-notify.md#forum-topics).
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
