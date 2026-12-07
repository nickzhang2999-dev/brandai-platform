import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureSolCheckpoint, restoreSolCheckpoint } from "../src/lib/sol-session-checkpoint";

const scope = {
  sessionId: "b".repeat(64), workspaceId: "workspace", projectId: "project",
  taskId: "task", userId: "designer", bindingId: "pilot",
};
const mib = 1024 * 1024;
let home: string;
let path: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "sol-checkpoint-"));
  vi.stubEnv("SETTINGS_ENC_KEY", randomBytes(32).toString("hex"));
  vi.stubEnv("SOL_DSH_HOME", home);
  const directory = join(home, scope.sessionId, "sessions", "_no-cwd", scope.sessionId);
  await mkdir(directory, { recursive: true });
  path = join(directory, "session.v4.jsonl");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

describe("recovering a Sol session on a fresh Worker", () => {
  it("round trips ordinary logs in the original checkpoint format", async () => {
    const original = Buffer.from('{"event":"session.created"}\n');
    await writeFile(path, original);
    const sealed = await captureSolCheckpoint(scope);
    expect(sealed.subarray(0, 4).toString()).toBe("SOL1");
    await rm(home, { recursive: true });
    await restoreSolCheckpoint(scope, sealed);
    expect((await readFile(path)).equals(original)).toBe(true);
  });

  it("recovers every event of a long log, only for the original scope and authenticated format", async () => {
    const event = JSON.stringify({ type: "tool_result", value: "archived design reference ".repeat(20) }) + "\n";
    const original = Buffer.from(event.repeat(Math.ceil(3 * mib / event.length)) + '{"event":"last"}\n');
    await writeFile(path, original);
    const sealed = await captureSolCheckpoint(scope);
    expect(sealed.subarray(0, 4).toString()).toBe("SOL2");
    expect(sealed.length).toBeLessThan(2 * mib);
    await rm(home, { recursive: true });
    const alteredFormat = Buffer.from(sealed);
    alteredFormat.write("SOL1");
    await expect(restoreSolCheckpoint(scope, alteredFormat)).rejects.toThrow();
    await expect(restoreSolCheckpoint({ ...scope, userId: "other" }, sealed)).rejects.toThrow();
    await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
    await restoreSolCheckpoint(scope, sealed);
    expect((await readFile(path)).equals(original)).toBe(true);
  });

  it("enforces both the raw memory bound and the stored payload bound", async () => {
    await writeFile(path, Buffer.alloc(8 * mib + 1));
    await expect(captureSolCheckpoint(scope)).rejects.toThrow();
    await writeFile(path, randomBytes(2 * mib + 1));
    await expect(captureSolCheckpoint(scope)).rejects.toThrow();
  });
});
