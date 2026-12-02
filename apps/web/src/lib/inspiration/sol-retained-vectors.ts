import { prisma } from "@brandai/db";
import { embeddingCacheKey, embeddingSpace, validCachedEmbedding, type CachedEmbedding, type EmbeddingProfile } from "./semantic";

const databaseRows = (workspaceId: string, keys: string[]) => prisma.inspirationEmbedding.findMany({
  where: { workspaceId, key: { in: keys } }, select: { key: true, payloadJson: true },
});

/** Callers resolve the authorized library and current case revisions before passing product text here. */
export async function readRetainedVectors(
  workspaceId: string, libraryId: string, profile: EmbeddingProfile,
  texts: ReadonlyMap<string, string>, fetchRows: (workspace: string, keys: string[]) => PromiseLike<{key: string; payloadJson: unknown}[]> = databaseRows,
): Promise<Map<string, CachedEmbedding>> {
  const idsByKey = new Map<string, string[]>();
  for (const [id, text] of texts) {
    const key = libraryId + ":" + embeddingCacheKey(workspaceId + ":" + libraryId, profile, text);
    const ids = idsByKey.get(key) ?? [];
    ids.push(id);
    idsByKey.set(key, ids);
  }
  const result = new Map<string, CachedEmbedding>();
  if (!idsByKey.size) return result;
  const space = embeddingSpace(profile);
  for (const { key, payloadJson } of await fetchRows(workspaceId, [...idsByKey.keys()])) {
    if (!validCachedEmbedding(payloadJson, space, profile.dimensions)) continue;
    for (const id of idsByKey.get(key) ?? []) result.set(id, payloadJson);
  }
  return result;
}
