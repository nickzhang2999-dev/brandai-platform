import { ApiFetchError } from "@/lib/client";

export const inputClass = "w-full rounded-xl border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring";
export const errorText = (error: unknown) => {
  if (error instanceof ApiFetchError) {
    if (error.status === 0) return "网络连接中断，请检查网络后重试。";
    if (error.status >= 500) return "服务暂时不可用，请稍后重试。";
    return error.message;
  }
  // Anything else that reached the browser as a raw transport message would leak
  // an untranslated string like "Failed to fetch" into the page.
  if (error instanceof Error && /failed to fetch|networkerror|load failed|network request failed/i.test(error.message)) return "网络连接中断，请检查网络后重试。";
  return error instanceof Error ? error.message : "暂时无法读取，请重试。";
};
export const accessError = (error: unknown) => error instanceof ApiFetchError && [401, 403, 404].includes(error.status);
export type CaseSelection = { caseId: string; libraryId?: string; revision?: string };
export type SelectedImage = { caseId: string; libraryId?: string; imageId: string; revision: number; title: string };
