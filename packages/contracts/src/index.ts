export * from "./enums";
export * from "./entities";
export * from "./ai";
export * from "./api";
export * from "./admin";
export * from "./rule-snapshot";
export * from "./collab";
export * from "./async-task";
export * from "./queue";
export * from "./notifications";
export * from "./quota-policy";
export * from "./release-policy";
export * from "./generation-defaults";
export * from "./generation-size";
export * from "./resource-usage";
// VI strong-typed modules (P1.1). Namespace-exported to avoid colliding with
// existing top-level names; consumers do `import { VI } from "@brandai/contracts"`.
export * as VI from "./vi/index";
export * from "./canvas";
export * from "./layer-set";
export * from "./editor-document";
export * from "./workbench-session";
export * from "./brand-deletion";
export * from "./native-project";
export * from "./workbench-shell";
export * from "./studio-materials";
export * from "./studio-workflow";

export * from "./studio-generation";
export * from "./studio-edit-review";
export * from "./studio-compliance";
export * from "./studio-edit";
export * from "./studio-decomposition";
export * from "./studio-layer-assessment";
export * from "./studio-layer-quality";
export * from "./studio-generated-psd";
export * from "./studio-conversation";
export * from "./studio-conversation-model";
export * from "./studio-brand-materials";
export * from "./studio-image-tools";
export * from "./studio-project-context";
export * from "./ai-failure";
export * from "./studio-copywriting";
export * from "./studio-writing";
export * from "./brand-kit-import";
export * from "./inspiration";
export * from "./inspiration-board";
export * from "./omni-analysis";
export * from "./omni-center";
export * from "./omni-asset-workflow";
export * from "./omni-workflow-evidence";

export * from "./visual-fidelity";
export * from "./inspiration-receipts";
export * from "./inspiration-snapshot";

export * from "./deepflare-v2";
export * from "./sol-design-memory";
export * from "./sol-case-research";
export * from "./sol-poster-brief";
export * from "./sol-edit-region";

export * from "./sol-canvas";
