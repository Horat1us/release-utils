# AWS CodePipeline Notifications (`notify/aws-codepipeline`)

`handler(event)` is an AWS Lambda handler that sends a deploy notice to Telegram when a CodePipeline execution finishes or reaches a manual approval. An EventBridge rule on pipeline execution state changes sees every outcome, including a failure in an earlier stage, which a notice sent as the last stage never does. It needs no GitHub token: the commit data comes from the CodePipeline API. The notice is rendered and delivered by [`sendDeployNotice`](telegram-notify.md#api).

**Requirements:** the Node.js 22 or later Lambda runtime, which provides `@aws-sdk/client-codepipeline` and `@aws-sdk/client-ssm`. Both are optional peer dependencies, loaded when the handler first runs.

## Function

```js
// index.mjs
export { handler } from "@horat1us/release-utils/notify/aws-codepipeline";
```

Bundle `@horat1us/release-utils` into the function or install it in the deployment package. Set the handler to `index.handler`. Importing the module creates no client and reads no environment.

## EventBridge rule

```json
{
  "source": ["aws.codepipeline"],
  "detail-type": ["CodePipeline Pipeline Execution State Change"],
  "detail": {
    "state": ["SUCCEEDED", "FAILED", "CANCELED", "STOPPED", "SUPERSEDED"],
    "pipeline": ["example-api-pipeline"]
  }
}
```

Leave out `detail.pipeline` to cover every pipeline in the account. The handler ignores `STARTED`, `STOPPING`, `RESUMED` and any other state without calling AWS or Telegram, so listing them only costs invocations.

| State | Notice |
| --- | --- |
| `SUCCEEDED` | success |
| `FAILED` | failed, with `Failed at <stage> / <action>` |
| `CANCELED`, `STOPPED` | cancelled |
| `SUPERSEDED` | superseded |

## Manual approvals

For a [waiting notice](telegram-notify.md#waiting-for-approval), point a second EventBridge rule
at the same function and use the same pipeline filter as the outcome rule.

```json
{
  "source": ["aws.codepipeline"],
  "detail-type": ["CodePipeline Action Execution State Change"],
  "detail": {
    "state": ["STARTED"],
    "type": { "category": ["Approval"] },
    "pipeline": ["example-api-pipeline"]
  }
}
```

Only `STARTED` actions with category `Approval` and provider `Manual` trigger a notice.
Other action events make no AWS calls. The step is the event's `<stage> / <action>`.
The button opens the execution in the console without an approval token.

The handler matches `action-execution-id` in `ListActionExecutions`, using the same permissions
as outcome notices. It prefers the resolved configuration for the note, with `CustomData`
followed by `ExternalEntityLink` on its own line. An action missing from the list gets a notice
without a note. A finished approval gets no waiting notice.

Use `TELEGRAM_THREAD_MAP=status.waiting:55` for a topic in the usual chat.
With `TELEGRAM_WAITING_CHAT_ID`, the handler ignores `TELEGRAM_THREAD_ID` and `TELEGRAM_THREAD_MAP`.
Only waiting notices read the two waiting settings. A failed delivery stays in the selected chat.

## Settings

Environment variables of the function. Each Telegram setting can instead be given as `<NAME>_PARAMETER`, the name of a Parameter Store parameter; it is read with decryption once per container, so a key never sits in a template or function configuration. Setting both `<NAME>` and `<NAME>_PARAMETER` is a configuration error.

| Setting | Required | Default | Description |
| --- | --- | --- | --- |
| `TELEGRAM_BOT_API_KEY` / `TELEGRAM_BOT_API_KEY_PARAMETER` | Yes | — | Telegram bot token. |
| `TELEGRAM_CHAT_ID` / `TELEGRAM_CHAT_ID_PARAMETER` | Yes | — | Target chat or channel ID. |
| `TELEGRAM_THREAD_ID` / `TELEGRAM_THREAD_ID_PARAMETER` | No | — | Direct [forum topic](telegram-notify.md#forum-topics) ID. |
| `TELEGRAM_THREAD_MAP` / `TELEGRAM_THREAD_MAP_PARAMETER` | No | — | [Forum topic](telegram-notify.md#forum-topics) map by custom tag, status, release type, environment and default. |
| `TELEGRAM_WAITING_CHAT_ID` / `TELEGRAM_WAITING_CHAT_ID_PARAMETER` | No | Usual chat | Chat for manual approvals. |
| `TELEGRAM_WAITING_THREAD_ID` / `TELEGRAM_WAITING_THREAD_ID_PARAMETER` | No | Usual routing in the original chat, no topic in a separate chat | Direct topic for manual approvals. |
| `TELEGRAM_SILENT` / `TELEGRAM_SILENT_PARAMETER` | No | `non-prod` | [Silent mode](telegram-notify.md#silent-notifications). |
| `RELEASE_ORGANIZATION` | No | `ReleaseOrganization` tag, then repository owner | Organization hashtag override; links keep the repository owner. |
| `RELEASE_ENVIRONMENT_TAG` | No | `Environment` | Name of the pipeline tag that holds the environment. |
| `RELEASE_TYPE_TAG` | No | `ReleaseType` | Name of the pipeline tag that holds the release type. |
| `RELEASE_PROJECT_TAG` | No | `ReleaseProject` | Name of the pipeline tag that holds the project name. |
| `RELEASE_ORGANIZATION_TAG` | No | `ReleaseOrganization` | Name of the pipeline tag that holds the organization. |
| `GITHUB_SERVER_URL` | No | `https://github.com` | Base of repository and commit links, for GitHub Enterprise. |

## Where the notice comes from

- **Pipeline tags:** the `Environment` tag (`dev`, `test`, `staging`, `production`) and the `ReleaseType` tag (`android`, `ios`, `web`, `backend`, `internal`, `telegram`, `package`). A missing tag leaves the value unset; an invalid value is a configuration error that names the tag.
- **Project:** the `ReleaseProject` tag names the project in the header and its hashtag, so pipelines that build from one repository can be told apart. Without the tag, or with an empty value, the project is the repository name. The commit link and the repository link still come from the source action. The default is not `Project`, a tag often used for cost allocation with a wider name than one pipeline.
- **Organization:** `RELEASE_ORGANIZATION` on the function, then the `ReleaseOrganization` tag, then the repository owner. The tag names the organization of a run that fails at the source action, which has no repository, when one function serves pipelines of several organizations. An empty tag value falls back to the repository owner. Links keep the repository owner.
- **Source action** (the action of category `Source`): `CommitId`, `CommitMessage`, `AuthorDisplayName`, `BranchName` and `FullRepositoryName` (`owner/repo`, split into organization and project, unless the `ReleaseOrganization` and `ReleaseProject` tags name them). The commit link, the repository link and the Diff against the previous commit appear only when `ProviderType` is `GitHub`.
- **Version:** the `META_VERSION` output variable of any action. Without it the header shows the branch.
- **Release changes:** the `RELEASE_CHANGES` output variable of any action supplies
  [grouped changes](telegram-notify.md#release-changes). Without it the single commit stays.
  [Set the value during the build](release-changes.md) and export it alongside the version in `buildspec.yml`:

  ```yaml
  env:
    exported-variables:
      - META_VERSION
      - RELEASE_CHANGES
  ```

- **Failed step:** on a failed execution, the failed action that updated last, as `<stage> / <action>`, so a retried action is named once.
- **Previous commit:** the source revision of the most recent `Succeeded` execution that started before this one, on the first page of `ListPipelineExecutions`.
- **Run link:** the execution in the CodePipeline console, `AWS CodePipeline (5m 2s)`, with the duration of this execution.
- There is no actor: a pipeline trigger names an IAM identity, not a person.

## IAM

| Action | Resource |
| --- | --- |
| `codepipeline:ListActionExecutions`, `codepipeline:ListPipelineExecutions`, `codepipeline:ListTagsForResource` | the pipeline ARNs, `arn:aws:codepipeline:<region>:<account>:<pipeline>` |
| `ssm:GetParameter` | the parameters named by the `*_PARAMETER` settings |
| `kms:Decrypt` | the key of a `SecureString` parameter, only for a customer-managed key |

The function also needs the usual permission to write its CloudWatch logs.

## Errors

- Invalid settings or tags, missing Telegram settings and AWS API errors throw, so they show in the function's error metrics. Nothing has been sent at that point, so a retry cannot duplicate a notice.
- A transient Telegram failure (outage or rate limit after the retries) is logged with a warning and not thrown.
- Any other Telegram error throws.
- Logs and errors never contain the bot key, including a key read from Parameter Store.

## Routing by resource tag

Set the resource tag `NotificationTags` to whitespace-separated names such as `database migration`.
Use `NOTIFICATION_TAGS_TAG` to rename the key. These names become hashtags and can select a
[forum topic](telegram-notify.md#forum-topics) through `TELEGRAM_THREAD_MAP=tag.database:11,default:22`.
Leave `TELEGRAM_THREAD_ID` and `TELEGRAM_THREAD_ID_PARAMETER` unset because a direct ID wins.
