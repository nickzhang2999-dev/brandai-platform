import { createHash, createPublicKey } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { OMNI_ORIGIN_HASH, omniDigest } from '../sol-omni-methods-protocol';
import { LIVE_LIBRARY, previewLiveStage } from './preview-libraries';

export type LivePublisher = {
  transport: 'live';
  libraryId: typeof LIVE_LIBRARY;
  baseUrl: string;
  keys: Record<string, string>;
  reader: { file: string; sha: string };
};

const digest = /^[0-9a-f]{64}$/;

// Configuration can be checked by Web without mounting the credential there.
// The key fingerprint is confirmed out of band, never supplied by the manifest.
export function livePublisher(): LivePublisher | null {
  const env = process.env;
  const baseUrl = env.INSPIRATION_LIVE_PUBLISHER_URL;
  const file = env.INSPIRATION_LIVE_READ_TOKEN_FILE;
  const sha = env.INSPIRATION_LIVE_READ_TOKEN_SHA256;
  const pin = env.INSPIRATION_LIVE_SPKI_SHA256;
  if (!previewLiveStage() || !baseUrl || !file || !isAbsolute(file) || !sha || !digest.test(sha) ||
      !pin || !digest.test(pin) || env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
      env.INSPIRATION_DAILY_RECEIPTS_ENABLED !== 'true' ||
      env.INSPIRATION_RECEIPT_OWNER_ID !== env.SOL_PILOT_USER_ID) return null;
  try {
    const { origin } = new URL(baseUrl);
    if (omniDigest(origin) !== OMNI_ORIGIN_HASH ||
        baseUrl !== origin + '/knowledge/v2/libraries/' + LIVE_LIBRARY) return null;
    const entries = Object.entries(JSON.parse(env.INSPIRATION_LIVE_TRUSTED_KEYS_JSON || '{}'));
    if (entries.length !== 1) return null;
    const [id, pem] = entries[0]!;
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id) || typeof pem !== 'string' ||
        !pem.startsWith('-----BEGIN PUBLIC KEY-----') || pem.length > 2048) return null;
    const key = createPublicKey(pem);
    if (key.asymmetricKeyType !== 'ed25519' ||
        createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex') !== pin) return null;
    return { transport: 'live', libraryId: LIVE_LIBRARY, baseUrl, reader: { file, sha }, keys: { [id]: pem } };
  } catch { return null; }
}
