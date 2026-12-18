# Protect ECS images in Amazon ECR

A push-count lifecycle rule can expire an image while a service still runs it.
This Lambda handler moves a fixed set of tags per service and repository to
keep active images and recent rollback candidates available.

Use Node.js 22 or later with `@horat1us/release-utils` and AWS SDK v3 peers
`@aws-sdk/client-ecs` and `@aws-sdk/client-ecr`. Use an ECS client with service
revision support. In `index.mjs`, export the Lambda entry point as follows.

```js
export { handler } from "@horat1us/release-utils/aws/ecr-protect-images";
```

## Settings and permissions

| Variable | Value |
|---|---|
| `PROTECTED_IMAGES` | Required integer from 2 through 20 per service per repository. Allow room for all simultaneous deployments. |
| `PROTECTED_IMAGE_TAG` | Optional prefix, default `ProtectedImage`. The complete tag must fit in 128 characters. |

Grant `ecs:DescribeServices`, `ecs:ListServices`, `ecs:DescribeTaskDefinition`,
`ecs:ListServiceDeployments`, `ecs:DescribeServiceRevisions`, `ecr:BatchGetImage`
and `ecr:PutImage`. The handler never deletes tags or images.

## Repository setup

1. Allow tags matching `ProtectedImage-*` to move with
   `IMMUTABLE_WITH_EXCLUSION` and a wildcard exclusion, or use a mutable repository.
2. Put a rule with `tagStatus: tagged`, `tagPatternList: ["ProtectedImage-*"]`
   and `countType: imageCountMoreThan` first in the lifecycle policy. Set
   `countNumber` above the total number of protection tags across all services
   sharing the repository. For example, with three services keeping four images
   each, use at least 13. Include any leftover tags in that calculation.
   This rule should expire nothing and shield matching images from later rules.
3. Place the normal counting rule after it. Adjust both wildcard patterns for
   a custom prefix. Preview the policy before enabling expiration.

## Events

Use an EventBridge rule like this one. The handler reads the long service ARN
from `resources[0]` and gets the account, region, cluster and service from it.

```json
{
  "source": ["aws.ecs"],
  "detail-type": ["ECS Deployment State Change"],
  "resources": [{ "prefix": "arn:aws:ecs:eu-central-1:123456789012:service/example-cluster/" }]
}
```

Also invoke with constant input `{"clusters":["example-cluster"]}` initially
and on a schedule to cover every service and repair missed events. Cluster
ARNs work too. Alarm on Lambda `Errors`. The handler skips missing and inactive
services, continues after individual failures and reports them together.

## Selection and limits

- Only private ECR repositories in the service's account and region qualify.
  Services sharing a repository must have distinct names.
- Tags such as `ProtectedImage-api-1` start with the primary deployment, then
  other active deployments, then distinct images from successful deployments
  by finish time. Spare slots repeat the first digest.
- The handler examines up to 60 deployments within ECS's 90-day history.
  It uses the newest matching revision for a task definition. Reusing the
  same definition for different images can make that match ambiguous.
  Without a revision it reads the task definition. If only a source tag
  is available, ECR resolves it as of today. Keep source tags immutable.
- Missing historical images are skipped. Unreadable active images, too many
  active digests or other lookup errors block writes to that repository.
- Priority order is best effort. A needed digest keeps its last tag until
  another tag protects it, so a swap may stay in its existing order.
  Concurrent invocations have no lock. A later run repairs partial updates.
- Remove obsolete tags manually after deleting a service, reducing the count
  or changing the prefix. Repositories with no selected images are left alone.
