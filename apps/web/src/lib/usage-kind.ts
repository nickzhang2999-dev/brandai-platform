// COMPLIANCE also covers visual calls. Never infer a local scan from
// missing cost, token or provider metadata on historical activity.
export const LOCAL_TEXT_PRECHECK = { kind: "COMPLIANCE", provider: "local-lexicon" } as const;

export function isLocalTextPrecheck(row: { kind: string; provider?: string | null; imageCount: number }) {
  return row.kind === LOCAL_TEXT_PRECHECK.kind &&
    row.provider === LOCAL_TEXT_PRECHECK.provider && row.imageCount === 0;
}
