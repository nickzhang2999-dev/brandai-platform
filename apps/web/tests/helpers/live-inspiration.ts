import { createPublicKey } from "node:crypto";
import { vi } from "vitest";
import { ARCHIVE_LIBRARY, LIVE_LIBRARY, PREVIEW_ORIGIN } from "@/lib/inspiration/preview-libraries";
import { canonical, sha256 } from "@/lib/inspiration/protocol";
import { bytes, fixture, keys, replaceParts } from "./inspiration-snapshot-fixture";

export const endpoint = "https://omni.example.invalid/knowledge/v2/libraries/" + LIVE_LIBRARY;
export const recipient = {kind:"library" as const, library_id: LIVE_LIBRARY, origin:PREVIEW_ORIGIN};

export function previewEnvironment(owner: string, workspace: string) {
  const spki = createPublicKey(keys.synthetic).export({type:"spki",format:"der"});
  for (const [key,value] of Object.entries({
    VITE_GIT_BRANCH:"df-2-sol", NOVART_DATA_SCOPE:"novart_preview_df_2_sol",
    BRANDAI_QUEUE_PREFIX:"brandai-df-2-sol", INSPIRATION_ENABLED:"true",
    INSPIRATION_SHARED_PUBLISHER_TRANSPORT:"preview-archive", INSPIRATION_SHARED_PUBLISHER_URL:"",
    INSPIRATION_SHARED_PUBLISHER_STORAGE_CONFIG:"", INSPIRATION_SHARED_SETUP_OWNER_ID:owner,
    INSPIRATION_SNAPSHOT_V3_ENABLED:"true", INSPIRATION_DAILY_RECEIPTS_ENABLED:"true",
    INSPIRATION_RECEIPT_OWNER_ID:owner, INSPIRATION_SNAPSHOT_BOOTSTRAP:"",
    INSPIRATION_SHARED_LIBRARY_ID:ARCHIVE_LIBRARY, INSPIRATION_SHARED_SETUP_LIBRARY_ID:LIVE_LIBRARY,
    INSPIRATION_PREVIEW_ARCHIVE_PLAN_SHA256:"a".repeat(64),INSPIRATION_PREVIEW_ARCHIVE_MANIFEST_SHA256:"b".repeat(64),
    INSPIRATION_RECEIVER_ORIGIN:PREVIEW_ORIGIN, INSPIRATION_CONTENT_SYNC_MODE:"manual",
    INSPIRATION_TRUSTED_KEYS_JSON:'{"archive":"archive-only"}',INSPIRATION_READ_TOKEN:"private-library-only",
    INSPIRATION_LIVE_PUBLISHER_URL:endpoint, INSPIRATION_LIVE_READ_TOKEN_FILE:"/run/secrets/synthetic",
    INSPIRATION_LIVE_READ_TOKEN_SHA256:sha256("offline-reader"), INSPIRATION_LIVE_SPKI_SHA256:sha256(spki),
    INSPIRATION_LIVE_TRUSTED_KEYS_JSON:JSON.stringify(keys), SOL_PILOT_USER_ID:owner, DEEPFLARE_V2_WORKSPACE_IDS:workspace,
    SOL_OMNI_METHODS_ENABLED:"false",SOL_OMNI_METHODS_PROBE_ENABLED:"false", ADMIN_EMAILS:"",
  })) vi.stubEnv(key,value);
}

export async function liveFixture() {
  const sample=await fixture(2);
  const permissions={analysis:"allowed"};
  for(const part of sample.parts)for(const record of part.records){
    const c=record.case;
    const editorial=c.editorial as {publication_use_basis:{recipient:unknown;source_id:string}};
    Object.assign(editorial.publication_use_basis,{recipient,source_id:"potw"});
    for(const entity of [c,...c.sources,...c.images])Object.assign(entity,{permissions});
    record.content_hash=sha256(canonical(c));
  }
  const manifest=replaceParts({...sample.manifest,recipient},sample.parts);
  const base="/snapshots/releases/"+manifest.release_id;
  const files=new Map<string,Buffer>([
    ["/withdrawals/latest",bytes({schema_version:2,recipient,status:"empty"})],
    ["/snapshots/latest",bytes({schema_version:3,recipient,status:"published",release:{
      release_id:manifest.release_id,manifest_sha256:sha256(bytes(manifest)),sequence:manifest.sequence,
    }})],
    [base+"/manifest",bytes(manifest)], [base+"/objects/"+sample.object.sha256,sample.image],
  ]);
  for(const part of sample.parts)files.set(base+"/parts/"+sha256(bytes(part)),bytes(part));
  return { ...sample, manifest, files };
}
