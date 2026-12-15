import { STUDIO_MATERIAL_MAX_BYTES } from "@brandai/contracts";
import { NovartApiError } from "../../lib/novart-api-client";
import type { createOwnedEditorApi, Material, UploadTask } from "./owned-editor-api";

type UploadApi = Pick<ReturnType<typeof createOwnedEditorApi>, "uploadFile" | "getUpload" | "listUploads" | "listMaterials" | "pollUpload">;
type Status = "queued" | "uploading" | "saving" | "placed" | "existing" | "hidden" | "duplicate" | "invalid" | "failed" | "unknown" | "pending" | "stored";
export type UploadRow = {
  name: string;
  file?: File;
  mutationId: string;
  sha?: string;
  state: Status;
  note?: string;
  task?: UploadTask;
  material?: Material;
  reused?: boolean;
};
type Options = {
  api: UploadApi;
  projectId: string;
  active(): boolean;
  onChange(rows: UploadRow[]): void;
  onReceipt(task: UploadTask): void;
  place(material: Material): Promise<"placed" | "existing" | "hidden" | undefined>;
};

export const MAX_BATCH_IMAGES = 20;
export const canResume = (row: UploadRow) => ["unknown", "pending", "failed", "stored"].includes(row.state);
export function uploadRows(files: File[]): UploadRow[] {
  if (!files.length || files.length > MAX_BATCH_IMAGES) throw new Error(`每批最多导入 ${MAX_BATCH_IMAGES} 张图片，请分批选择。`);
  return files.map(file => ({ name: file.name || "图片", file, mutationId: crypto.randomUUID(), state: "queued" }));
}

async function fingerprint(file: File) {
  const bytes = await file.arrayBuffer();
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

// Files stay in memory only. Once a task ID is known recovery reads that exact
// receipt. A lost POST response may only be reconciled with its original UUID.
export async function importOwnedImages(batch: UploadRow[], options: Options, retry?: number) {
  const { api, active, onChange, onReceipt, place, projectId } = options;
  const rows = batch.map(row => ({ ...row }));
  const publish = () => { if (active()) onChange(rows.map(row => ({ ...row }))); };
  const jobs: UploadRow[] = [];
  if (retry !== undefined) {
    const row = rows[retry];
    if (!row || !canResume(row)) return rows;
    if (row.state === "failed") {
      row.mutationId = crypto.randomUUID();
      row.task = undefined;
    }
    jobs.push(row);
  } else {
    const seen = new Map<string, string>();
    // Hash in selection order, one file buffer at a time, before any writes.
    for (const row of rows) {
      if (!active()) return rows;
      if (row.state !== "queued" || !row.file) continue;
      const file = row.file;
      if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || !file.size || file.size > STUDIO_MATERIAL_MAX_BYTES) {
        row.state = "invalid"; row.file = undefined; row.note = "请选择 10 MB 以内的 PNG、JPEG 或 WebP 图片。";
      } else {
        try {
          row.sha = await fingerprint(file);
          const first = seen.get(row.sha);
          if (first) {
            row.state = "duplicate"; row.file = undefined; row.note = "与「" + first + "」相同，已跳过";
          } else {
            seen.set(row.sha, row.name); jobs.push(row);
          }
        } catch {
          row.state = "invalid"; row.file = undefined; row.note = "无法读取或校验图片，请重新选择。";
        }
      }
      publish();
    }
  }
  if (!jobs.length || !active()) return rows;
  let materials: Material[];
  try {
    materials = await api.listMaterials();
  } catch {
    for (const row of jobs) {
      if (row.state === "queued") row.state = "failed";
      row.note = "项目素材暂时无法核对，请稍后再试。";
    }
    publish(); return rows;
  }
  let cursor = 0, denied = false;
  async function worker() {
    while (active() && !denied) {
      const row = jobs[cursor++];
      if (!row) return;
      const uncertain = row.state === "unknown";
      const check = (task: UploadTask) => {
        if (task.projectId !== projectId || task.mutationId !== row.mutationId || task.attachToProject === false
          || row.task && row.task.taskId !== task.taskId || task.material && task.material.assetSha256 !== row.sha)
          throw new Error("图片与原上传记录不一致，请到项目素材核对。");
        row.task = task;
        if (active()) { onReceipt(task); publish(); }
      };
      row.note = undefined;
      try {
        // Never reuse outside the project response or pick arbitrarily among
        // distinct versions of the same content.
        const matches = materials.filter(m => m.assetSha256 === row.sha);
        if (row.material) {
          const exact = matches.find(m => m.assetId === row.material!.assetId);
          if (!exact) throw new Error("素材已撤回或来源已变化，请重新核对。");
          row.material = exact;
        } else if (!uncertain && !row.task && matches.length === 1 && !matches[0]!.versionId) {
          row.material = matches[0]!; row.reused = true;
        }
        if (!row.material) {
          row.state = row.task ? "saving" : "uploading"; publish();
          let receipt = row.task ? await api.getUpload(row.task.taskId)
            : uncertain ? (await api.listUploads()).find(t => t.mutationId === row.mutationId) : undefined;
          if (!active()) return;
          if (!receipt) receipt = await api.uploadFile(row.file!, row.mutationId);
          if (!active()) return;
          row.state = "saving"; check(receipt);
          if (receipt.status === "RUNNING" || receipt.status === "PENDING") {
            receipt = await api.pollUpload(receipt, check, 25_000);
            if (!active()) return;
            check(receipt);
          }
          if (receipt.status === "FAILED") {
            row.state = "failed"; row.note = receipt.error || "图片保存失败"; publish(); continue;
          }
          if (!receipt.material) {
            row.state = "pending"; row.note = "服务器保存中，可稍后检查原任务"; publish(); continue;
          }
          row.material = receipt.material;
        }
        row.file = undefined;
        if (!active()) return;
        const result = await place(row.material);
        if (!active()) return;
        if (!result) throw new Error("图片未加入画布，请检查后重试。");
        row.state = result;
      } catch (error) {
        if (error instanceof NovartApiError && (error.status === 401 || error.status === 403)) denied = true;
        row.state = row.material ? "stored" : row.task ? "pending"
          : !uncertain && error instanceof NovartApiError && !error.uncertain ? "failed" : "unknown";
        row.note = error instanceof Error ? error.message : "请稍后检查这张图片的状态。";
      }
      publish();
    }
  }
  await Promise.all([worker(), worker()]);
  if (denied) {
    for (const row of jobs) if (row.state === "queued") {
      row.state = "failed"; row.note = "登录或编辑权限已变化，图片未提交";
    }
    publish();
  }
  return rows;
}
