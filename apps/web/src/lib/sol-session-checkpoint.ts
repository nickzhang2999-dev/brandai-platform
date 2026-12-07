import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { gzip, gunzip } from "node:zlib";
import { z } from "zod";
import { findSolSessionLog, SolSessionReplyError, solSessionHome } from "./sol-brief-session";

export type SolCheckpointScope = {
  sessionId: string;
  taskId: string;
  workspaceId: string;
  projectId: string;
  userId: string;
  bindingId: string;
};

const maxStoredLogBytes = 2 * 1024 * 1024;
const maxRawLogBytes = 8 * 1024 * 1024;
const compress = promisify(gzip);
const decompress = promisify(gunzip);
const maxMetadataBytes = 8192;
const rawFormat = Buffer.from("SOL1");
const gzipFormat = Buffer.from("SOL2");
const nonceBytes = 12;
const tagBytes = 16;
const headerBytes = rawFormat.length + nonceBytes + tagBytes;
const metadata = z.object({
  home: z.string().min(1).max(4096),
  project: z.string().regex(/^(?:_no-cwd|--[a-zA-Z0-9._~-]{1,251}--)$/),
  filename: z.string().regex(/^session(?:\.v[1-4])?\.jsonl$/),
}).strict();

function checkpointKey() {
  const secret = process.env.SETTINGS_ENC_KEY || process.env.AUTH_SECRET;
  if (!secret?.trim()) throw new SolSessionReplyError("会话保存所需的服务端加密配置缺失，请联系管理员");
  return createHash("sha256").update("sol-session-checkpoint-key-v1\0").update(secret).digest();
}

export function requireSolCheckpointKey(): void {
  checkpointKey();
}

function authenticatedScope(scope: SolCheckpointScope, compressed: boolean) {
  const { sessionId, taskId, workspaceId, projectId, userId, bindingId } = scope;
  const fields = [sessionId, taskId, workspaceId, projectId, userId, bindingId];
  if (fields.some(value => typeof value !== "string" || !value || value.length > 128)) throw new Error("Invalid checkpoint scope");
  const version = compressed ? "sol-session-checkpoint-v2-gzip" : "sol-session-checkpoint-v1";
  return Buffer.from(JSON.stringify([version, ...fields]));
}

async function readLog(path: string) {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = await handle.stat();
    if (!before.isFile() || !before.size || before.size > maxRawLogBytes) throw new Error("Invalid checkpoint size");

    // Limit the read even if the native log changes after stat.
    const bytes = Buffer.alloc(before.size + 1);
    let total = 0;
    while (total < bytes.length) {
      const { bytesRead } = await handle.read(bytes, total, bytes.length - total, total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    const after = await handle.stat();
    if (total !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      throw new Error("Checkpoint log changed");
    }
    return bytes.subarray(0, total);
  } finally {
    await handle.close();
  }
}

export async function captureSolCheckpoint(scope: SolCheckpointScope): Promise<Buffer> {
  const key = checkpointKey();
  try {
    const log = await findSolSessionLog(scope.sessionId);
    if (!log || !(await lstat(log.path)).isFile()) throw new Error("Missing checkpoint log");
    const { home, project, filename } = log;
    const header = Buffer.from(JSON.stringify(metadata.parse({ home, project, filename })));
    if (header.length > maxMetadataBytes) throw new Error("Checkpoint metadata too long");
    const raw = await readLog(log.path);
    // Small checkpoints stay readable by earlier Workers during a rolling deploy.
    const compressed = raw.length > maxStoredLogBytes;
    const payload = compressed ? await compress(raw, { maxOutputLength: maxStoredLogBytes }) : raw;
    const nonce = randomBytes(nonceBytes);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(authenticatedScope(scope, compressed));
    const encrypted = Buffer.concat([cipher.update(header), cipher.update("\n"), cipher.update(payload), cipher.final()]);
    return Buffer.concat([compressed ? gzipFormat : rawFormat, nonce, cipher.getAuthTag(), encrypted]);
  } catch {
    throw new SolSessionReplyError("本轮对话记录暂时无法安全保存。已保存的方案和作品仍可查看");
  }
}

async function restoreLog(home: string, sessionId: string, project: string, filename: string, raw: Buffer) {
  const target = join(home, sessionId, "sessions", project, sessionId, filename);
  const existing = await findSolSessionLog(sessionId);
  if (existing && (existing.path !== target || !(await lstat(target)).isFile())) throw new Error("Conflicting local session");

  await mkdir(home, { recursive: true, mode: 0o700 });
  if (!(await lstat(home)).isDirectory()) throw new Error("Invalid session home");
  let directory = home;
  for (const part of [sessionId, "sessions", project, sessionId]) {
    directory = join(directory, part);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (!(await lstat(directory)).isDirectory()) throw new Error("Invalid session directory");
  }

  const temporary = join(directory, `.sol-checkpoint-${randomUUID()}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    try {
      await handle.writeFile(raw);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, target);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

export async function restoreSolCheckpoint(scope: SolCheckpointScope, ciphertext: Uint8Array): Promise<void> {
  const key = checkpointKey();
  try {
    const home = solSessionHome(scope.sessionId);
    if (ciphertext.byteLength <= headerBytes ||
        ciphertext.byteLength > headerBytes + maxMetadataBytes + 1 + maxStoredLogBytes) {
      throw new Error("Invalid sealed checkpoint size");
    }
    const sealed = Buffer.from(ciphertext);
    const format = sealed.subarray(0, rawFormat.length);
    const compressed = format.equals(gzipFormat);
    if (!compressed && !format.equals(rawFormat)) throw new Error("Unknown checkpoint format");
    const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(rawFormat.length, rawFormat.length + nonceBytes));
    decipher.setAAD(authenticatedScope(scope, compressed));
    decipher.setAuthTag(sealed.subarray(rawFormat.length + nonceBytes, headerBytes));
    const clear = Buffer.concat([decipher.update(sealed.subarray(headerBytes)), decipher.final()]);
    const separator = clear.subarray(0, maxMetadataBytes + 1).indexOf(10);
    if (separator < 1) throw new Error("Invalid checkpoint metadata");
    const stored = metadata.parse(JSON.parse(clear.toString("utf8", 0, separator)));
    const payload = clear.subarray(separator + 1);
    if (stored.home !== home || !payload.length || payload.length > maxStoredLogBytes) throw new Error("Invalid checkpoint contents");
    const raw = compressed ? await decompress(payload, { maxOutputLength: maxRawLogBytes }) : payload;
    if (!raw.length) throw new Error("Empty checkpoint log");
    await restoreLog(home, scope.sessionId, stored.project, stored.filename, raw);
  } catch {
    throw new SolSessionReplyError("原对话记录暂不可用。已保存的方案和作品仍可查看，也可以开始新需求");
  }
}
