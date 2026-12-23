import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARCHIVE_LIBRARY, LIVE_LIBRARY, previewLiveStage, setupPublisherId } from '@/lib/inspiration/preview-libraries';
import { syncConfig, syncConfigured } from '@/lib/inspiration/config';
import { readPublisherPath } from '@/lib/inspiration/publisher-fetch';
import { assertPublicationScope } from '@/lib/inspiration/publication-scope';
import { librarySchedule } from '@/lib/inspiration/sync-schedule';
import { endpoint, liveFixture, previewEnvironment, recipient } from './helpers/live-inspiration';
import { PublishedCase } from '@/lib/inspiration/protocol';
vi.mock('@/lib/api', async () => ({ ApiException: (await import('@/lib/api-exception')).ApiException }));

vi.mock('@/lib/sol-omni-methods-protocol', async importOriginal => {
  const actual=await importOriginal<typeof import('@/lib/sol-omni-methods-protocol')>();
  return {...actual,OMNI_ORIGIN_HASH:actual.omniDigest('https://omni.example.invalid')};
});
vi.mock('@/lib/sol-omni-reader',()=>({readOmniSecret:async()=> 'offline-reader',isCurrentOmniReader:()=>true}));
const send = vi.fn();
beforeEach(()=>{
  previewEnvironment('owner','ws');
  vi.stubGlobal('fetch',send.mockReset());
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});

describe('independent preview receiver selection',()=>{
  it('routes both libraries without changing the private feed or trying a fallback',()=>{
    vi.stubEnv('INSPIRATION_PUBLISHER_URL','https://private.example.invalid');
    expect(setupPublisherId()).toBe(LIVE_LIBRARY);
    expect(syncConfig('SHARED',ARCHIVE_LIBRARY)).toMatchObject({transport:'preview-archive',keys:{archive:'archive-only'}});
    expect(syncConfig('SHARED',LIVE_LIBRARY)).toMatchObject({transport:'live',baseUrl:endpoint});
    expect(syncConfig('WORKSPACE','ws')).toMatchObject({transport:'http',token:'private-library-only'});
    expect(syncConfigured('WORKSPACE',LIVE_LIBRARY)).toBe(false);
    expect(syncConfigured('SHARED','other')).toBe(false);
    vi.stubEnv('INSPIRATION_TRUSTED_KEYS_JSON','invalid');
    expect(syncConfigured('SHARED',LIVE_LIBRARY)).toBe(true);
    vi.stubEnv('INSPIRATION_LIVE_READ_TOKEN_SHA256','');
    expect(syncConfigured('SHARED',LIVE_LIBRARY)).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['VITE_GIT_BRANCH','main'],['BRANDAI_QUEUE_PREFIX','main'],['NOVART_DATA_SCOPE','another'],
    ['INSPIRATION_LIVE_SPKI_SHA256','0'.repeat(64)],['INSPIRATION_RECEIPT_OWNER_ID','other'],
    ['INSPIRATION_LIVE_PUBLISHER_URL',endpoint+'/other'],['INSPIRATION_LIVE_PUBLISHER_URL','https://unknown.example.invalid'],
    ['INSPIRATION_SHARED_PUBLISHER_URL',endpoint],['INSPIRATION_SHARED_SETUP_OWNER_ID','other'],
    ['INSPIRATION_LIVE_READ_TOKEN_FILE','relative'],['INSPIRATION_CONTENT_SYNC_MODE','automatic'],
    ['INSPIRATION_SNAPSHOT_V3_ENABLED','false'],['NODE_TLS_REJECT_UNAUTHORIZED','0'],
  ])('rejects invalid staged setting %s before a request',(key,value)=>{
    vi.stubEnv(key,value);
    expect(syncConfigured('SHARED',LIVE_LIBRARY)).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps private schedules off during incomplete setup even when the global switch is automatic',async()=>{
    vi.stubEnv('INSPIRATION_CONTENT_SYNC_MODE','automatic');
    expect(previewLiveStage()).toBeNull();
    expect((await librarySchedule({id:'ws',kind:'WORKSPACE'})).mode).toBe('manual');
    expect((await librarySchedule({id:LIVE_LIBRARY,kind:'SHARED'})).mode).toBe('manual');
    expect(send).not.toHaveBeenCalled();
  });

  it('restricts schedules to the active company feed and never a private workspace',async()=>{
    vi.stubEnv('INSPIRATION_SHARED_LIBRARY_ID',LIVE_LIBRARY);
    vi.stubEnv('INSPIRATION_CONTENT_SYNC_MODE','automatic');
    expect(previewLiveStage()).toBe('active');
    expect(setupPublisherId()).toBeNull();
    expect(syncConfig('SHARED',ARCHIVE_LIBRARY)?.transport).toBe('preview-archive');
    const prefs = {receiveEnabled:true,autoSync:true,intervalMinutes:30 as const};
    expect((await librarySchedule({id:LIVE_LIBRARY,kind:'SHARED'},prefs)).mode).toBe('automatic');
    expect((await librarySchedule({id:ARCHIVE_LIBRARY,kind:'SHARED'},prefs)).mode).toBe('manual');
    expect((await librarySchedule({id:'ws',kind:'WORKSPACE'},prefs)).mode).toBe('manual');
  });

  it('rejects switched credentials while reading, forbids path substitution and preserves only withdrawals on rollback',async()=>{
    const connection=syncConfig('SHARED',LIVE_LIBRARY)!;
    const get=(id=LIVE_LIBRARY as string,path='/snapshots/latest',phase:'withdrawals'|'discovery'='discovery')=>
      readPublisherPath(connection,id,path,100,AbortSignal.timeout(2000),phase);
    await expect(get(ARCHIVE_LIBRARY)).rejects.toThrow();
    await expect(get(LIVE_LIBRARY,'/latest')).rejects.toThrow();
    await expect(get(LIVE_LIBRARY,'/snapshots/latest?q=other')).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    send.mockImplementationOnce(async()=>{vi.stubEnv('INSPIRATION_LIVE_READ_TOKEN_FILE','/run/other');return new Response('old');});
    await expect(get()).rejects.toThrow();
    vi.stubEnv('INSPIRATION_LIVE_READ_TOKEN_FILE','/run/secrets/synthetic');
    vi.stubEnv('INSPIRATION_SHARED_SETUP_LIBRARY_ID',ARCHIVE_LIBRARY);
    await expect(get()).rejects.toThrow();
    send.mockResolvedValueOnce(new Response('ok'));
    expect(await get(LIVE_LIBRARY,'/withdrawals/latest','withdrawals')).toEqual(Buffer.from('ok'));
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(endpoint+'/withdrawals/latest',expect.objectContaining({
      headers:{Authorization:'Bearer offline-reader'},cache:'no-store',redirect:'error'}));
  });

  it('checks source scope, without interpreting internal viewing as external model permission',async()=>{
    const {parts}=await liveFixture();
    const c=PublishedCase.parse(parts[0]!.records[0]!.case);
    const library={id:LIVE_LIBRARY,kind:'SHARED' as const,ownerId:'owner',legacyWorkspaceId:null};
    const {card}=await import('@/lib/inspiration/service');
    expect(assertPublicationScope(c,library,recipient.origin)).toBeTruthy();
    expect(card('ws',c,ARCHIVE_LIBRARY).analysisAllowed).toBe(true);
    expect(card('ws',c,LIVE_LIBRARY).analysisAllowed).toBe(false);
    (c.editorial as {publication_use_basis:{source_id:string}}).publication_use_basis.source_id='unapproved';
    expect(()=>assertPublicationScope(c,library,recipient.origin)).toThrow('outside approved');
  });
});
