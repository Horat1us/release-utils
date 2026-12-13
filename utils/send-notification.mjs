#!/usr/bin/env node

// This path keeps the 5.x CLI path and named exports; it is removed in 6.0.0. The CLI lives in `notify/index.mjs`.

import { redactSecrets as redact, createSafeHttpError as createError, formatErrorForLog as formatError } from "./redact.mjs";
import { withRetry as retry } from "./http.mjs";
import { collectSecrets } from "../notify/config.mjs";
import { isDirectExecution, runCli } from "../notify/index.mjs";

export { collectSecrets } from "../notify/config.mjs";
export { toHashtag } from "../notify/format.mjs";
export { sendNotification } from "../notify/index.mjs";

// Keep the 5.x import path with the default secrets; removed in 6.0.0.
export const redactSecrets = (input, secrets = collectSecrets()) => redact(input, secrets);
export const createSafeHttpError = (context, error, secrets = collectSecrets()) => createError(context, error, secrets);
export const formatErrorForLog = (error, secrets = collectSecrets()) => formatError(error, secrets);
export const withRetry = (context, request, options = {}) => retry(context, request, { ...options, secrets: options.secrets ?? collectSecrets() });

if (isDirectExecution(import.meta.url)) {
    runCli();
}
