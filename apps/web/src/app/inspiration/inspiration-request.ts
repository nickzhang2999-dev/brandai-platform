"use client";

import { useQuery } from "@tanstack/react-query";
import { InspirationChatReceipt } from "@brandai/contracts";
import { apiFetch, ApiFetchError } from "@/lib/client";

// An inactive query should stop immediately, even during a slow body read.
// Only the reader times out. No server-side task is cancelled or resubmitted.
export async function inspirationRead<T>(url: string, signal: AbortSignal, headers?: HeadersInit) {
  const timeout = AbortSignal.timeout(12_000);
  try {
    return await apiFetch<T>(url, { headers, cache: "no-store", signal: AbortSignal.any([signal, timeout]) });
  } catch (error) {
    if (timeout.aborted && !signal.aborted) {
      const expired = new ApiFetchError("读取时间较长，请重新读取。", 0);
      expired.name = "TimeoutError";
      throw expired;
    }
    if (error instanceof SyntaxError) throw new ApiFetchError("返回内容不完整，请重新读取。", 502);
    throw error;
  }
}

// Keep just the opaque request number in the current URL while the acknowledgement
// is outstanding. The question, selected references and answer stay out of it.
export function useQuestionReceipt(wsId: string, userId: string | undefined, id: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ["inspiration-question-receipt",wsId,userId,id],
    enabled: enabled && !!id,
    networkMode: "always",
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: true,
    retry: (failures, error) => failures < 2 && error instanceof ApiFetchError &&
      (error.status === 0 || error.status === 404 || error.status === 408 || error.status >= 500),
    retryDelay: attempt => (attempt + 1) * 1000,
    queryFn: async ({signal}) => {
      const url = `/api/workspaces/${encodeURIComponent(wsId)}/inspiration/chat?requestId=${encodeURIComponent(id!)}`;
      const result = InspirationChatReceipt.parse(await inspirationRead(url, signal,
        userId ? { "X-Novart-User":userId } : undefined));
      if (result.requestId !== id) throw new Error("未找到本次提问的回执。");
      return result;
    },
  });
}
