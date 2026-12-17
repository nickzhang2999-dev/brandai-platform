import { open } from "node:fs/promises";
import { vi } from "vitest";
import { omniDigest } from "@/lib/sol-omni-methods-protocol";

// Synthetic Omni wire examples from the 2026-12-17 handoff. No real service,
// application data, access token or model is used by these tests.
export const search = {
  "items": [
    {
      "method_id": "em_00000000000000000000000000000001",
      "version": 1,
      "problem": "更换颜色怎样保持系列感",
      "principle": "维持容器与标题的距离",
      "design_move": {
        "keep": "维持容器与标题的距离",
        "vary": [
          "主色",
          "主体"
        ]
      },
      "validation": "hypothesis",
      "new_inference": "元素间距也可作为系列识别线索",
      "test": "遮住品牌后检查归组与标题可读性",
      "match_reason": "关联词 · 系列"
    }
  ],
  "has_more": false
};
export const detail = {
  "method_id": "em_00000000000000000000000000000001",
  "version": 1,
  "current_version": 1,
  "superseded": false,
  "lifecycle": "active",
  "successors": [],
  "problem": "更换颜色怎样保持系列感",
  "principle": "维持容器与标题的距离",
  "design_move": {
    "keep": "维持容器与标题的距离",
    "vary": [
      "主色",
      "主体"
    ]
  },
  "known_before": "包装改变主色",
  "new_inference": "元素间距也可作为系列识别线索",
  "applies_when": [
    "可辨认边缘"
  ],
  "fails_when": [
    "横幅裁切"
  ],
  "transfer_example": "在展览海报中保留该距离",
  "test": "遮住品牌后检查归组与标题可读性",
  "validation": "hypothesis",
  "reason": "夹具模拟操作比较",
  "evidence": [
    {
      "role": "observation",
      "claim": "容器主色可辨认",
      "observation": "画面使用绿色和白色两块主色形成明确对照。",
      "ref": "o1",
      "revision": 3,
      "title": "合成测试包装"
    }
  ],
  "applications": [],
  "application_evidence_count": 0
};

export const scope = { workspaceId: "workspace", userId: "pilot", projectId: "project" };
export const library = { kind: "library", origin: "https://df-2-sol-brandai-platform.geole.me", library_id: "deepflare-sol-methods-preview" };
export const url = "https://omni.invalid/knowledge/emergence/v1/methods";
export const token = "synthetic-read-only-test-placeholder";
export const tokenPath = "/run/secrets/synthetic_omni_reader";
export const http = vi.fn<typeof fetch>();
export const originalArgv = process.argv;

export function fakeFile(text: string, mode = 0o400, regular = true) {
  const close = vi.fn();
  vi.mocked(open).mockResolvedValue({
    stat: async () => ({ mode, size: Buffer.byteLength(text), isFile: () => regular }),
    read: async (buffer: Buffer) => ({ bytesRead: Buffer.from(text).copy(buffer) }),
    close,
  } as unknown as Awaited<ReturnType<typeof open>>);
  return close;
}

export function stubReader(auth = scope, bindingId = "test-binding") {
  process.argv = [originalArgv[0]!, "/app/apps/web/src/lib/workers/index.ts"];
  for (const [key, value] of Object.entries({
    SOL_OMNI_METHODS_ENABLED: "true", SOL_OMNI_METHODS_ORIGIN: "https://omni.invalid",
    SOL_OMNI_METHODS_READ_TOKEN_FILE: tokenPath, SOL_OMNI_METHODS_READ_TOKEN_SHA256: omniDigest(token),
    SOL_OMNI_METHODS_RECIPIENT: JSON.stringify(library),
    VITE_GIT_BRANCH: "df-2-sol", NOVART_DATA_SCOPE: "novart_preview_df_2_sol", BRANDAI_QUEUE_PREFIX: "brandai-df-2-sol",
    SOL_PILOT_USER_ID: auth.userId, SOL_PILOT_BINDING_ID: bindingId, SOL_DSH_ENABLED: "1",
    DEEPFLARE_V2_ENABLED: "1", DEEPFLARE_V2_WORKSPACE_IDS: auth.workspaceId, DF_WORKER_ROLE: "all",
    NODE_TLS_REJECT_UNAUTHORIZED: "1",
  })) vi.stubEnv(key, value);
  fakeFile(token + "\n");
  vi.stubGlobal("fetch", http);
  return http;
}

export function resetReader() {
  process.argv = originalArgv;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.mocked(open).mockReset();
  http.mockReset();
}

export function response(value: unknown, status = 200, headers?: Record<string, string>) {
  return new Response(typeof value === "string" ? value : JSON.stringify(value), {
    status, headers: { "Cache-Control": "private, no-store", "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}
