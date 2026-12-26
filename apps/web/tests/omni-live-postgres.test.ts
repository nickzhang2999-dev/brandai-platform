import { randomUUID } from 'node:crypto';
import { Prisma, prisma } from '@brandai/db';
import { expect, it, vi } from 'vitest';
import { ARCHIVE_LIBRARY, LIVE_LIBRARY } from '@/lib/inspiration/preview-libraries';
import { createInspirationWorker } from '@/lib/inspiration/worker';
import { dispatchOmniProbe } from '@/lib/inspiration/omni-probe';
import { initializeDailyPolicy } from '@/lib/inspiration/daily-receipts';
import { initializeSharedLibrary } from '@/lib/inspiration/library-setup';
import { resolveLibrary } from '@/lib/inspiration/library';
import { getOmniCenter } from '@/lib/inspiration/omni-center';
import { queueOmniAction } from '@/lib/inspiration/omni-admin-actions';
import { queueDueCompanySync } from '@/lib/inspiration/sync-schedule';
import { listCases } from '@/lib/inspiration/service';
import { readOmniSettings, saveOmniSettings } from '@/lib/omni-policy';
import { endpoint, liveFixture, previewEnvironment } from './helpers/live-inspiration';

vi.mock('@/lib/api',async () => ({ApiException:(await import('@/lib/api-exception')).ApiException}));
vi.mock('@/lib/sol-omni-methods-protocol', async importOriginal => {
  const actual=await importOriginal<typeof import('@/lib/sol-omni-methods-protocol')>();
  return {...actual,OMNI_ORIGIN_HASH:actual.omniDigest('https://omni.example.invalid')};
});
vi.mock('@/lib/sol-omni-reader',()=>({readOmniSecret:async()=> 'offline-reader',isCurrentOmniReader:()=>true}));

const db = process.env.SOL_AGENT_TEST_DB;
it.skipIf(!db)('stages a signed V3 feed in the admin worker, preserves the archive, activates once, and rolls back without leaking staged references',async()=>{
  if(db!==process.env.DATABASE_URL || new URL(db!).hostname!=='127.0.0.1' || new URL(db!).pathname!=='/sol_agent_test')
    throw Error('Dedicated loopback Sol database required');
  const owner=randomUUID(), workspaceId=randomUUID(), outside=randomUUID();
  const ids=[ARCHIVE_LIBRARY,LIVE_LIBRARY];
  if(await prisma.inspirationLibraryIdentity.count({where:{id:{in:ids}}}) ||
      await prisma.inspirationLibrary.count({where:{id:{in:ids}}}) ||
      await prisma.inspirationLibraryTask.count({where:{status:{in:['PENDING','RUNNING']}}}))
    throw Error('Disposable empty preview libraries required');
  const previous=await prisma.appSetting.findUnique({where:{id:'singleton'}});
  const sample=await liveFixture();
  const calls:string[]=[];
  const ranges:(string|null)[]=[];
  let replaceAfterDownload=false;
  let worker: ReturnType<typeof createInspirationWorker>;
  try {
    previewEnvironment(owner,workspaceId);
    vi.stubGlobal('fetch',vi.fn(async(url:string,options:RequestInit)=>{
      if(!url.startsWith(endpoint+'/') || new Headers(options.headers).get('Authorization')!=='Bearer offline-reader')
        throw Error('Unapproved test transport');
      const path=url.slice(endpoint.length);
      calls.push(path);
      const body=sample.files.get(path);
      if(body && replaceAfterDownload && ranges.length && path==='/snapshots/latest') {
        const stale=JSON.parse(body.toString());
        stale.release.manifest_sha256='d'.repeat(64);
        return Response.json(stale);
      }
      if(body && path.includes('/objects/')) {
        ranges.push(new Headers(options.headers).get('Range'));
        // The first transfer ends early. This publisher ignores Range, so
        // the worker must replace the prefix, then verify the complete file.
        if(ranges.length===1)return new Response(new Uint8Array(body.subarray(0,16)));
      }
      return body ? new Response(new Uint8Array(body)) : new Response(null,{status:404});
    }));
    await prisma.user.createMany({data:[owner,outside].map(id=>({id,email:id+'@example.invalid',isAdmin:true}))});
    await prisma.brandWorkspace.create({data:{id:workspaceId,ownerId:owner,name:'隔离双库'}});
    await initializeDailyPolicy(owner);
    await prisma.inspirationLibraryIdentity.create({data:{id:ARCHIVE_LIBRARY,ownerId:owner}});
    await prisma.inspirationLibrary.create({data:{id:ARCHIVE_LIBRARY,kind:'SHARED',ownerId:owner}});
    const create=(ownerId:string)=>initializeSharedLibrary({libraryId:LIVE_LIBRARY,ownerId,workspaceId});
    await expect(create(outside)).rejects.toMatchObject({status:403});
    expect((await create(owner)).created).toBe(true);
    await expect(resolveLibrary(workspaceId,LIVE_LIBRARY)).rejects.toMatchObject({status:404});
    const settings=await readOmniSettings();
    await expect(queueOmniAction(outside,'sync',settings.revision,true)).rejects.toMatchObject({status:403});
    await expect(saveOmniSettings(owner,{...settings,policy:{...settings.policy,allowRead:false,allowPlan:false}},undefined,true))
      .rejects.toMatchObject({status:409});
    const paused=await saveOmniSettings(owner,{...settings,policy:{...settings.policy,receiveEnabled:false}},undefined,true);
    await expect(queueOmniAction(owner,'sync',paused.revision,true)).rejects.toMatchObject({status:409});
    const {revision}=await saveOmniSettings(owner,{revision:paused.revision,policy:settings.policy},undefined,true);
    const probe=await queueOmniAction(owner,'probe',revision,true);
    await dispatchOmniProbe(new AbortController().signal);
    const view=()=>getOmniCenter(owner,undefined,true);
    expect((await view()).probe).toMatchObject({id:probe.id,publisher:true,methods:null});
    expect((await getOmniCenter(owner)).probe).toBeNull();
    expect(calls).toEqual(['/snapshots/latest','/snapshots/releases/'+sample.manifest.release_id+'/manifest']);
    expect(await prisma.inspirationRelease.count({where:{libraryId:LIVE_LIBRARY}})).toBe(0);
    const grant={ownerId:owner,libraryId:LIVE_LIBRARY,releaseId:sample.manifest.release_id,maxImages:1};
    const stopped=async(reason:string)=>{
      const {id}=await queueOmniAction(owner,'sync',revision,true);
      worker=createInspirationWorker();
      await vi.waitFor(async()=>expect((await view()).sync).toMatchObject({id,status:'FAILED',message:expect.stringContaining(reason)}),{timeout:5000});
      await worker.close();
      expect(await prisma.inspirationRelease.count({where:{libraryId:LIVE_LIBRARY}})).toBe(0);
      expect(await prisma.inspirationImageReceipt.count({where:{ownerId:owner}})).toBe(0);
    };
    vi.stubEnv('INSPIRATION_SNAPSHOT_BOOTSTRAP',JSON.stringify({...grant,libraryId:ARCHIVE_LIBRARY}));
    await stopped('首批接收');
    expect(calls.some(x=>x.includes('/parts/') || x.includes('/objects/'))).toBe(false);
    vi.stubEnv('INSPIRATION_SNAPSHOT_BOOTSTRAP',JSON.stringify(grant));
    vi.stubEnv('INSPIRATION_SNAPSHOT_STAGING_BYTES','1024');
    await stopped('MiB');
    expect(calls.some(x=>x.includes('/parts/') || x.includes('/objects/'))).toBe(false);
    vi.stubEnv('INSPIRATION_SNAPSHOT_STAGING_BYTES',String(2**31));
    replaceAfterDownload=true;
    await stopped('最新清单');
    replaceAfterDownload=false;
    expect(ranges).toEqual([null,'bytes=16-']);
    // Fully checked objects survive an aborted activation. A new task
    // re-verifies discovery and activates the same root without a third GET.
    const run=async()=>{
      const {id}=await queueOmniAction(owner,'sync',revision,true);
      worker=createInspirationWorker();
      await vi.waitFor(async()=>expect((await view()).sync).toMatchObject({id,status:'SUCCEEDED'}),{timeout:7800});
      await worker.close();
      return (await view()).publisher.lastReceipt;
    };
    expect(await run()).toEqual({added:2,unchanged:0,updated:0,removed:0});
    vi.stubEnv('INSPIRATION_SNAPSHOT_BOOTSTRAP','');
    expect(await run()).toEqual({added:0,unchanged:2,updated:0,removed:0});
    expect(ranges).toEqual([null,'bytes=16-']);
    expect(new Set(calls.filter(x=>x.includes('/objects/'))).size).toBe(1);
    expect(await prisma.inspirationImageReceipt.count({where:{ownerId:owner,receivedDay:null}})).toBe(1);
    expect((await resolveLibrary(workspaceId)).id).toBe(ARCHIVE_LIBRARY);
    expect((await getOmniCenter(owner)).sync).toBeNull();
    vi.stubEnv('INSPIRATION_SHARED_LIBRARY_ID',LIVE_LIBRARY);
    vi.stubEnv('INSPIRATION_CONTENT_SYNC_MODE','automatic');
    expect((await listCases(workspaceId)).cases.map(c=>c.analysisAllowed)).toEqual([false,false]);
    await expect(queueOmniAction(owner,'sync',revision,true)).rejects.toMatchObject({status:403});
    expect((await resolveLibrary(workspaceId,ARCHIVE_LIBRARY)).id).toBe(ARCHIVE_LIBRARY);
    await queueDueCompanySync();
    expect(await prisma.inspirationLibraryTask.count({where:{inspirationLibraryId:LIVE_LIBRARY,status:'PENDING'}})).toBe(0);
    vi.stubEnv('INSPIRATION_CONTENT_SYNC_MODE','manual');
    vi.stubEnv('INSPIRATION_SHARED_LIBRARY_ID',ARCHIVE_LIBRARY);
    vi.stubEnv('INSPIRATION_SHARED_SETUP_LIBRARY_ID',ARCHIVE_LIBRARY);
    await expect(resolveLibrary(workspaceId,LIVE_LIBRARY)).rejects.toMatchObject({status:404});
    expect((await resolveLibrary(workspaceId)).id).toBe(ARCHIVE_LIBRARY);
    expect(await prisma.inspirationImageReceipt.count({where:{ownerId:owner}})).toBe(1);
  } finally {
    await worker?.close();
    vi.unstubAllEnvs();vi.unstubAllGlobals();
    await prisma.inspirationLibraryTask.deleteMany({where:{workspaceId}});
    if(previous)await prisma.appSetting.updateMany({where:{id:'singleton',updatedById:owner},data:{
      updatedById:previous.updatedById,omniPolicy:previous.omniPolicy===null?Prisma.DbNull:previous.omniPolicy as Prisma.InputJsonValue}});
    else await prisma.appSetting.deleteMany({where:{id:'singleton',updatedById:owner}});
    await prisma.inspirationSnapshotReleasePart.deleteMany({where:{libraryId:LIVE_LIBRARY}});
    await prisma.inspirationSnapshotImport.deleteMany({where:{libraryId:LIVE_LIBRARY}});
    await prisma.inspirationSnapshotCatalogPart.deleteMany({where:{libraryId:LIVE_LIBRARY}});
    await prisma.inspirationImageReceipt.deleteMany({where:{ownerId:owner}});
    await prisma.inspirationDailyPolicy.deleteMany({where:{ownerId:owner}});
    await prisma.inspirationLibrary.deleteMany({where:{ownerId:owner}});
    await prisma.inspirationLibraryIdentity.deleteMany({where:{ownerId:owner}});
    await prisma.user.deleteMany({where:{id:{in:[owner,outside]}}});
  }
},25000);
