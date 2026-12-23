import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, normalize } from "node:path";
import { omniDigest } from "./sol-omni-methods-protocol";

type Mount = { file: string; sha: string };

export function isOmniReaderWorker() {
  return process.env.DF_WORKER_ROLE === "all" && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0" &&
    /(?:^|[\\/])src[\\/]lib[\\/]workers[\\/]index\.ts$/.test(process.argv[1] ?? "");
}

function mountPath(file: string) {
  const path = normalize(file);
  return process.platform === "win32" ? path.toLowerCase() : path;
}

// Match an entire configured pair, never a filename from one channel and a
// fingerprint from the other. An absent channel does not disable the other.
export function isCurrentOmniReader({ file, sha }: Mount) {
  if (!isOmniReaderWorker() || !isAbsolute(file) || !/^[0-9a-f]{64}$/.test(sha)) return false;
  const e = process.env;
  const methods = e.SOL_OMNI_METHODS_READ_TOKEN_FILE, cases = e.INSPIRATION_LIVE_READ_TOKEN_FILE;
  const methodHash = e.SOL_OMNI_METHODS_READ_TOKEN_SHA256, caseHash = e.INSPIRATION_LIVE_READ_TOKEN_SHA256;
  if (methods && cases && mountPath(methods) === mountPath(cases)) return false;
  if (methodHash && caseHash && methodHash.toLowerCase() === caseHash.toLowerCase()) return false;
  return (file === methods && sha === methodHash) || (file === cases && sha === caseHash);
}

export async function readOmniSecret(mount: Mount): Promise<string | null> {
  if (!isCurrentOmniReader(mount)) return null;
  try {
    const handle = await open(mount.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let token: string;
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || (stat.mode & 0o7777) !== 0o400 || stat.size < 32 || stat.size > 514) return null;
      const data = Buffer.alloc(515);
      const { bytesRead } = await handle.read(data);
      if (bytesRead !== stat.size) return null;
      token = data.toString("utf8", 0, bytesRead).replace(/\r?\n$/, "");
    } finally { await handle.close(); }
    return isCurrentOmniReader(mount) && /^[!-~]{32,512}$/.test(token) && omniDigest(token) === mount.sha ? token : null;
  } catch {
    return null;
  }
}
