import { createStudioBoundedQueue } from "./studio-bounded-queue";
const producer = createStudioBoundedQueue("studio-conversation", { waitForColdStart: true });
export function enqueueStudioConversation(messageId: string) {
  return producer.run(async (queue, assertCurrent) => {
    const previous = await queue.getJob(messageId); assertCurrent();
    if (previous) {
      const state = await previous.getState();
      assertCurrent();
      if (["completed", "failed"].includes(state)) {
        await previous.remove();
        assertCurrent();
      }
    }
    await queue.add("conversation", { messageId }, { jobId: messageId, attempts: 1, removeOnComplete: { age: 86400, count: 1000 }, removeOnFail: { age: 86400, count: 1000 } });
  });
}
