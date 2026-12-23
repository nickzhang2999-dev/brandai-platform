// The two publisher identities belong to this preview only. Never infer an
// upstream, credential or permission from a workspace or library supplied by a client.
export const ARCHIVE_LIBRARY = 'df-2-sol-open-design-201';
export const LIVE_LIBRARY = 'df-2-sol-omni-live';
export const PREVIEW_ORIGIN = 'https://df-2-sol-brandai-platform.geole.me';

// Even an incomplete rollout must not switch on private workspace timers
// or resolve an unknown company library with a fallback reader.
export function hasLivePublisherSettings() {
  return process.env.INSPIRATION_SHARED_LIBRARY_ID?.trim() === LIVE_LIBRARY ||
    process.env.INSPIRATION_SHARED_SETUP_LIBRARY_ID?.trim() === LIVE_LIBRARY ||
    !!process.env.INSPIRATION_LIVE_PUBLISHER_URL?.trim();
}

export function previewLiveStage() {
  const env = process.env;
  if (env.VITE_GIT_BRANCH !== 'df-2-sol' || env.NOVART_DATA_SCOPE !== 'novart_preview_df_2_sol' ||
      env.BRANDAI_QUEUE_PREFIX !== 'brandai-df-2-sol' || !env.SOL_PILOT_USER_ID ||
      env.SOL_PILOT_USER_ID !== env.INSPIRATION_SHARED_SETUP_OWNER_ID ||
      env.INSPIRATION_RECEIVER_ORIGIN !== PREVIEW_ORIGIN ||
      env.INSPIRATION_SHARED_PUBLISHER_TRANSPORT !== 'preview-archive' ||
      env.INSPIRATION_SHARED_PUBLISHER_URL?.trim() || env.INSPIRATION_SHARED_PUBLISHER_STORAGE_CONFIG?.trim() ||
      env.INSPIRATION_ENABLED !== 'true' || env.INSPIRATION_SNAPSHOT_V3_ENABLED !== 'true') return null;
  const active = env.INSPIRATION_SHARED_LIBRARY_ID;
  const setup = env.INSPIRATION_SHARED_SETUP_LIBRARY_ID;
  const mode = env.INSPIRATION_CONTENT_SYNC_MODE;
  if (active === LIVE_LIBRARY && setup === LIVE_LIBRARY && (mode === 'manual' || mode === 'automatic')) return 'active';
  if (active !== ARCHIVE_LIBRARY || mode !== 'manual') return null;
  if (setup === LIVE_LIBRARY) return 'staging';
  return setup === ARCHIVE_LIBRARY ? 'archive' : null;
}

export function setupPublisherId() {
  return previewLiveStage() === 'staging' ? LIVE_LIBRARY : null;
}

export function isLiveOwner(ownerId: string) {
  return !!ownerId && ownerId === process.env.SOL_PILOT_USER_ID &&
    ownerId === process.env.INSPIRATION_SHARED_SETUP_OWNER_ID;
}
