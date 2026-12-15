import { createStudioBoundedQueue } from "./studio-bounded-queue";

const producer = createStudioBoundedQueue("studio-decomposition", { waitForColdStart: true });

/** Wake an existing ticket at its persisted due time. A delayed read is a
 * different job from the active submission. Missing Redis delivery is safe:
 * the existing recovery sweep reads the same PostgreSQL receipt. */
export async function enqueueStudioLayerPoll(requestId: string, pollAfter: string): Promise<boolean> {
  const due = Date.parse(pollAfter);
  if (!Number.isFinite(due)) return false;
  return producer.run(async (queue, assertCurrent) => {
    assertCurrent();
    await queue.add("decompose-poll", { requestId, pollAfter }, {
      jobId: `poll-${requestId}-${due}`, delay: Math.max(0, due - Date.now()), attempts: 1,
      removeOnComplete: true, removeOnFail: { age: 86400, count: 1000 },
    });
  });
}

/** Only the authoritative PENDING/private-archive outbox may call this helper.
 * A terminal Redis delivery can be replaced without resetting the durable
 * provider claim, so queue recovery never authorizes a second paid request. */
export async function enqueueStudioDecomposition(requestId: string): Promise<boolean> {
  return producer.run(async (queue, assertCurrent) => {
    const old = await queue.getJob(requestId);
    assertCurrent();
    if (old) {
      const state = await old.getState();
      assertCurrent();
      if (["completed", "failed"].includes(state)) {
        await old.remove();
        assertCurrent();
      }
    }
    await queue.add("decompose", { requestId }, {
      jobId: requestId, attempts: 1,
      removeOnComplete: { age: 86400, count: 1000 }, removeOnFail: { age: 86400, count: 1000 },
    });
  });
}
