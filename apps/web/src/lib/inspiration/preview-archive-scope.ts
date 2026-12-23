import { lookup } from 'node:dns/promises';
import { BlockList } from 'node:net';
import { dataScope } from '../../../runtime-data-scope.mjs';

import { ARCHIVE_LIBRARY as libraryId, PREVIEW_ORIGIN as origin, previewLiveStage } from './preview-libraries';
const hash = /^[a-f0-9]{64}$/;
const privateIPv4 = new BlockList();
privateIPv4.addSubnet('10.0.0.0', 8);
privateIPv4.addSubnet('172.16.0.0', 12);
privateIPv4.addSubnet('192.168.0.0', 16);

/** The scoped application's S3 gateway can live on the deployment's private network. */
export async function protectedPreviewArchiveEndpoint(value: string) {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash) throw new Error('Invalid archive storage endpoint');
  if (url.protocol === 'https:') return url;
  if (url.protocol === 'http:') {
    const addresses = await lookup(url.hostname, { all: true });
    if (addresses.length && addresses.every(({ address, family }) => family === 4 && privateIPv4.check(address))) return url;
  }
  throw new Error('Archive storage requires TLS or the deployment private network');
}

/** One immutable first publication, mounted only in the designated isolated preview. */
export function previewArchiveScope() {
  const env = process.env;
  const manifestSha256 = env.INSPIRATION_PREVIEW_ARCHIVE_MANIFEST_SHA256 ?? '';
  const planSha256 = env.INSPIRATION_PREVIEW_ARCHIVE_PLAN_SHA256 ?? '';
  const originalBinding = env.INSPIRATION_CONTENT_SYNC_MODE === 'manual' &&
    env.INSPIRATION_SHARED_LIBRARY_ID === libraryId && env.INSPIRATION_SHARED_SETUP_LIBRARY_ID === libraryId;
  if (env.VITE_GIT_BRANCH !== 'df-2-sol' || dataScope() !== 'novart_preview_df_2_sol' ||
      env.INSPIRATION_ENABLED !== 'true' || env.INSPIRATION_SNAPSHOT_V3_ENABLED !== 'true' ||
      (!originalBinding && !previewLiveStage()) ||
      env.INSPIRATION_SHARED_PUBLISHER_TRANSPORT !== 'preview-archive' ||
      !env.SOL_PILOT_USER_ID || env.INSPIRATION_SHARED_SETUP_OWNER_ID !== env.SOL_PILOT_USER_ID ||
      env.INSPIRATION_RECEIVER_ORIGIN !== origin ||
      !hash.test(manifestSha256) || !hash.test(planSha256)) {
    throw new Error('Invalid isolated preview archive configuration');
  }
  return { libraryId, releaseId: libraryId, manifestSha256, planSha256,
    bucket: `df-2-sol-archive-${manifestSha256.slice(0, 20)}`,
    objectPrefix: `inspiration-preview-bootstrap/${libraryId}/${manifestSha256}` };
}
