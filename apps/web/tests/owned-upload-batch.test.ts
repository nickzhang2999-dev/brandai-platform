import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { NovartApiError } from "../src/lib/novart-api-client";
import { importOwnedImages, MAX_BATCH_IMAGES, uploadRows, type UploadRow } from "../src/components/owned-canvas/owned-upload-batch";
import type { Material, UploadTask } from "../src/components/owned-canvas/owned-editor-api";

const file = (name: string, data = name) => new File([data], name, { type: "image/png" });
async function material(f: File): Promise<Material> {
  const sha = createHash("sha256").update(Buffer.from(await f.arrayBuffer())).digest("hex");
  return { id: sha, assetId: sha, assetSha256: sha, fileName: f.name, mimeType: "image/png", sizeBytes: f.size,
    width: 2, height: 3, url: "/api/workspaces/w/assets/" + sha + "/raw", kind: "image" };
}
const ticket = async (f: File, mutationId: string): Promise<UploadTask> => ({
  taskId: "task-" + mutationId, mutationId, projectId: "p", status: "SUCCEEDED", progress: 100,
  expiresAt: new Date(Date.now() + 10000).toISOString(), material: await material(f),
});
function fixture() {
  const api = {
    uploadFile: vi.fn(ticket),
    getUpload: vi.fn(async (_id: string): Promise<UploadTask> => { throw new Error("no receipt"); }),
    listUploads: vi.fn(async (): Promise<UploadTask[]> => []),
    listMaterials: vi.fn(async (): Promise<Material[]> => []),
    pollUpload: vi.fn(async (t: UploadTask, _cb: (task: UploadTask) => void) => t),
  };
  return { api, projectId: "p", active: vi.fn(() => true), onChange: vi.fn((_rows: UploadRow[]) => {}),
    onReceipt: vi.fn(), place: vi.fn(async (_m: Material): Promise<"placed" | "existing" | "hidden"> => "placed") };
}

it("distinguishes already placed and still-hidden images from new additions", async () => {
  const f = fixture();
  f.api.listMaterials.mockResolvedValue(await Promise.all([material(file("one")),material(file("two"))]));
  f.place.mockResolvedValueOnce("existing").mockResolvedValueOnce("hidden");
  const result = await importOwnedImages(uploadRows([file("one"),file("two")]), f);
  expect(result.map(row => row.state)).toEqual(["existing","hidden"]);
  expect(f.api.uploadFile).not.toHaveBeenCalled();
});

it("imports distinct bytes despite matching names and isolates invalid and duplicate files", async () => {
  const f = fixture();
  const reused = await material(file("saved"));
  f.api.listMaterials.mockResolvedValue([reused]);
  const rows = await importOwnedImages(uploadRows([file("a","1"), file("a","2"), file("x","1"), file("empty",""),file("saved")]), f);
  expect(rows.map(r => r.state)).toEqual(["placed", "placed", "duplicate", "invalid", "placed"]);
  expect(rows[4]?.reused).toBe(true);
  expect(f.api.uploadFile).toHaveBeenCalledTimes(2);
  expect(f.place).toHaveBeenCalledTimes(3);
  expect(rows.every(r => !r.file)).toBe(true);
  expect(f.onChange.mock.calls.some(([list]) => list.some(item => item.state === "saving"))).toBe(true);
  expect(() => uploadRows(Array(MAX_BATCH_IMAGES + 1).fill(file("a")))).toThrow();
});

it("retries a terminal failure alone and never POSTs to recover placement", async () => {
  const f = fixture();
  f.api.uploadFile.mockImplementationOnce(async (blob,id) => ({...await ticket(blob,id), status:"FAILED", material:undefined, error:"invalid"}));
  f.place.mockRejectedValueOnce(new Error("timeout"));
  let rows = await importOwnedImages(uploadRows([file("a"), file("b"), file("c")]), f);
  expect(rows.map(r => r.state)).toEqual(["failed","stored","placed"]);
  const first = rows[0]!.mutationId;
  f.api.listMaterials.mockResolvedValue([rows[1]!.material!]);
  rows = await importOwnedImages(rows,f,1);
  expect(rows[1]!.state).toBe("placed");
  expect(f.api.uploadFile).toHaveBeenCalledTimes(3);
  rows = await importOwnedImages(rows,f,0);
  expect(rows[0]!.mutationId).not.toBe(first);
  expect(rows.every(r => r.state === "placed")).toBe(true);
  await importOwnedImages(rows,f,2);
  expect(f.api.uploadFile).toHaveBeenCalledTimes(4);
});

it("resolves an unconfirmed POST with the original receipt and checks a pending task by ID", async () => {
  const f = fixture(), rows = uploadRows([file("a"),file("b")]);
  const receipts = await Promise.all(rows.map(r => ticket(r.file!, r.mutationId)));
  f.api.uploadFile.mockRejectedValueOnce(new NovartApiError("timeout", null, undefined, true))
    .mockResolvedValueOnce({...receipts[1]!, status:"RUNNING", material:undefined, progress:10});
  let done = await importOwnedImages(rows,f);
  expect(done.map(r => r.state)).toEqual(["unknown","pending"]);
  f.api.listUploads.mockResolvedValue(receipts);
  f.api.getUpload.mockResolvedValue(receipts[1]!);
  done = await importOwnedImages(done,f,0);
  done = await importOwnedImages(done,f,1);
  expect(f.api.getUpload).toHaveBeenCalledWith(receipts[1]!.taskId);
  expect(done.every(r => r.state === "placed")).toBe(true);
  expect(f.api.uploadFile).toHaveBeenCalledTimes(2);
});

it("keeps the original UUID when no receipt is listed after an ambiguous upload",async () => {
  const f = fixture(), rows = uploadRows([file("photo")]);
  f.api.uploadFile.mockRejectedValueOnce(new Error("timeout"));
  const done = await importOwnedImages(await importOwnedImages(rows,f),f,0);
  expect(done[0]!.state).toBe("placed");
  expect(f.api.uploadFile.mock.calls.map(call=>call[1])).toEqual([rows[0]!.mutationId,rows[0]!.mutationId]);
});

it("rejects wrong projects, mutation IDs or hashes and stops work when the editor scope changes", async () => {
  const f = fixture();
  f.api.uploadFile.mockImplementationOnce(async (blob,id) => ({...await ticket(blob,id), projectId:"other"}))
    .mockImplementationOnce(async (blob,id) => ({...await ticket(blob,id), mutationId:"other"}))
    .mockImplementationOnce(async (_,id) => ticket(file("wrong"),id));
  const result = await importOwnedImages(uploadRows([file("a"),file("b"),file("c")]),f);
  expect(result.every(r=>r.state==="unknown")).toBe(true);
  expect(f.place).not.toHaveBeenCalled(); expect(f.onReceipt).not.toHaveBeenCalled();
  const other = fixture();
  other.api.uploadFile.mockImplementation(async (blob,id) => {other.active.mockReturnValue(false);return ticket(blob,id);});
  await importOwnedImages(uploadRows([file("z"),file("y"),file("x")]),other);
  expect(other.api.uploadFile).toHaveBeenCalledTimes(1);
  expect(other.place).not.toHaveBeenCalled(); expect(other.onReceipt).not.toHaveBeenCalled();
});
