import { inspirationEnabled, receiverOrigin } from "./config";
import { sharedLibraryId } from "./library";
import { sha256 } from "./protocol";
import { snapshotV3Enabled } from "./snapshot-import";
import { claimSnapshotImageMeasurement, finishSnapshotImageMeasurement, readClaimedSnapshotImage } from "./snapshot-image-measurements";
import { measureDesignImage } from "./sol-image-measurements";

async function runBatch(libraryId: string, origin: string, signal: AbortSignal) {
  const deadline = Date.now() + 3_000;
  let processed = 0;
  while (processed < 4 && Date.now() < deadline && !signal.aborted) {
    const lease = await claimSnapshotImageMeasurement(libraryId, origin);
    if (!lease) break;
    const asset = await readClaimedSnapshotImage(libraryId, origin, lease);
    if (asset) {
      const bytes = Buffer.from(asset.bytes);
      const pixels = bytes.length === asset.size && sha256(bytes) === lease.sha256
        ? await measureDesignImage(bytes, 2) : null;
      await finishSnapshotImageMeasurement(libraryId, origin, lease, pixels);
    } else {
      await finishSnapshotImageMeasurement(libraryId, origin, lease, undefined);
    }
    processed++;
  }
  return processed;
}

/** Independent of reception, discovers incomplete work from the current release after a restart. */
export function startSnapshotImageMeasurementWorker() {
  if (!inspirationEnabled() || !snapshotV3Enabled()) return undefined;
  const libraryId = sharedLibraryId(), origin = receiverOrigin();
  if (!libraryId || !origin) return undefined;
  const shutdown = new AbortController();
  let timer: NodeJS.Timeout;
  let current: Promise<void> | undefined;
  const schedule = (delay: number) => {
    timer = setTimeout(() => { current = run(); }, delay).unref();
  };
  async function run() {
    let delay = 5_000;
    try {
      delay = await runBatch(libraryId!, origin!, shutdown.signal) ? 200 : 5_000;
    } catch {
      console.error("[inspiration-pixels] preparation unavailable");
      delay = 10_000;
    }
    if (!shutdown.signal.aborted) schedule(delay);
  }
  schedule(0);
  return { async close() {
    shutdown.abort();
    clearTimeout(timer);
    await current;
  } };
}
