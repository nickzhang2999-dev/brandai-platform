import { assertProductionAuthSecret } from "../runtime-security";
import { assertRuntimeDataScope } from "../../../runtime-data-scope.mjs";
import { assertSolPreviewRuntime } from "../../../sol-preview-runtime.mjs";

// This module must be the first entrypoint dependency. Reject invalid production
// configuration before any worker import creates a Redis connection or consumer.
assertProductionAuthSecret();
assertRuntimeDataScope();
assertSolPreviewRuntime();
