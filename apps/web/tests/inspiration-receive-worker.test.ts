import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({chatUpdate:vi.fn(),chatFind:vi.fn(),taskUpdate:vi.fn(),taskFind:vi.fn(),taskCurrent:vi.fn(),states:vi.fn(),sync:vi.fn(),withdrawals:vi.fn(),transaction:vi.fn(),library:vi.fn(),receiver:vi.fn()}));
vi.mock('@brandai/db',()=>({Prisma:{AnyNull:'synthetic-json-null'},prisma:{inspirationLibrary:{findUnique:mocks.library},inspirationChat:{updateMany:mocks.chatUpdate,findFirst:mocks.chatFind},inspirationLibraryTask:{findFirst:mocks.taskFind,findUnique:mocks.taskCurrent,updateMany:mocks.taskUpdate},inspirationState:{findMany:mocks.states},$transaction:mocks.transaction}}));
vi.mock('@/lib/inspiration/service',()=>({currentCases:vi.fn()}));vi.mock('@/lib/inspiration/provider',()=>({answerEvidence:vi.fn()}));
vi.mock('@/lib/inspiration/selected-images',()=>({loadSelectedImages:vi.fn()}));vi.mock('@/lib/inspiration/access',()=>({requireActiveEditor:vi.fn(),requireCurrentEvidence:vi.fn(),requireLibraryReceiver:mocks.receiver}));vi.mock('@/lib/inspiration/retrieval',()=>({retrieveInspirationCases:vi.fn()}));
vi.mock('@/lib/inspiration/replica',()=>({syncReplica:mocks.sync,syncWithdrawals:mocks.withdrawals,lockWorkspace:vi.fn()}));
vi.mock('@/lib/inspiration/snapshot-receipt',()=>({
  startReceipt: async()=>({libraryId:'workspace-a',releaseId:'before',source:'publisher',visible:2,withdrawalSequence:0,daily:1,initialized:0}),
  finishReceipt: async()=>({source:'publisher',fromReleaseId:'before',toReleaseId:'after',added:2,updated:1,removed:1,unchanged:0,newImages:1,initializedImages:0}),
}));
import { createInspirationWorker } from '../src/lib/inspiration/worker';
import { contentSyncMode, receiverOrigin } from '../src/lib/inspiration/config';
import {DailyReceiptLimit} from '../src/lib/inspiration/daily-receipts';
import {DAILY_IMAGE_LIMIT_CODE,DAILY_IMAGE_LIMIT_MANUAL} from '../src/lib/inspiration/sync-status';
let worker:ReturnType<typeof createInspirationWorker>|undefined;
beforeEach(()=>{
  vi.clearAllMocks();vi.useFakeTimers();vi.setSystemTime(new Date('2026-11-02T06:00:00Z'));
  vi.stubEnv('INSPIRATION_ENABLED','true');vi.stubEnv('INSPIRATION_CONTENT_SYNC_MODE','manual');vi.stubEnv('INSPIRATION_PUBLISHER_URL','https://publisher.invalid/knowledge/v1');vi.stubEnv('INSPIRATION_READ_TOKEN','synthetic');vi.stubEnv('INSPIRATION_TRUSTED_KEYS_JSON','{"test":"synthetic"}');
  mocks.chatUpdate.mockResolvedValue({count:0});mocks.chatFind.mockResolvedValue(null);mocks.taskFind.mockResolvedValue(null);mocks.taskUpdate.mockResolvedValue({count:1});mocks.states.mockResolvedValue([{libraryId:'workspace-a',library:{id:'workspace-a',kind:'WORKSPACE',ownerId:'user',legacyWorkspaceId:'workspace-a'}}]);mocks.library.mockResolvedValue({id:'workspace-a',kind:'WORKSPACE',ownerId:'user',legacyWorkspaceId:'workspace-a'});mocks.receiver.mockResolvedValue(undefined);mocks.sync.mockResolvedValue(undefined);mocks.withdrawals.mockResolvedValue(undefined);
  mocks.taskCurrent.mockImplementation(async()=>{const claim=[...mocks.taskUpdate.mock.calls].reverse().find(([call])=>call.data.inputJson?.syncClaimId)?.[0];return claim?{status:'RUNNING',expiresAt:claim.where.expiresAt,inputJson:claim.data.inputJson}:null;});
});
afterEach(async()=>{await worker?.close();worker=undefined;vi.useRealTimers();vi.unstubAllEnvs();});
describe('manual content reception preserves automatic withdrawals',()=>{
  it('never recommends waiting another day for an oversized release and excludes it from automatic discovery',async()=>{
    vi.stubEnv('INSPIRATION_CONTENT_SYNC_MODE','automatic');
    mocks.states.mockResolvedValue([]);
    mocks.taskFind.mockResolvedValueOnce({id:'task',workspaceId:'workspace-a',inspirationLibraryId:'workspace-a',inputJson:{trigger:'manual',userId:'user',workspaceId:'workspace-a'},expiresAt:new Date(Date.now()+360000)});
    mocks.sync.mockRejectedValue(new DailyReceiptLimit(120,100,100));worker=createInspirationWorker();await vi.advanceTimersByTimeAsync(1);
    const failure=mocks.taskUpdate.mock.calls.find(([arg])=>arg.data.resultJson?.failureCode)?.[0].data;
    expect(failure.resultJson.failureCode).toBe('IMAGE_BATCH_EXCEEDS_DAY');
    expect(failure.error).toContain('拆分并重新签发');expect(failure.error).not.toContain('自动再次检查');
    expect(mocks.states.mock.calls.some(([arg])=>arg.where?.AND[0].OR[1].syncError.notIn.includes('IMAGE_BATCH_EXCEEDS_DAY'))).toBe(true);
  });
  it('records a safe quota terminal reason without promising automatic retry in manual mode',async()=>{
    mocks.taskFind.mockResolvedValueOnce({id:'task',workspaceId:'workspace-a',inspirationLibraryId:'workspace-a',inputJson:{trigger:'manual',userId:'user',workspaceId:'workspace-a'},expiresAt:new Date(Date.now()+360000)});
    mocks.sync.mockRejectedValue(new DailyReceiptLimit(25,10));worker=createInspirationWorker();await vi.advanceTimersByTimeAsync(10001);
    expect(mocks.sync).toHaveBeenCalledOnce();expect(mocks.taskUpdate).toHaveBeenCalledWith(expect.objectContaining({data:{status:'FAILED',error:DAILY_IMAGE_LIMIT_MANUAL,resultJson:{failureCode:DAILY_IMAGE_LIMIT_CODE}}}));
  });
  it('does not discover or enqueue content while withdrawals run immediately and every minute',async()=>{
    worker=createInspirationWorker();await vi.advanceTimersByTimeAsync(1);
    expect(mocks.taskFind.mock.calls[0]![0].where.inputJson).toEqual({path:['trigger'],equals:'manual'});expect(mocks.transaction).not.toHaveBeenCalled();expect(mocks.sync).not.toHaveBeenCalled();expect(mocks.withdrawals).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60000);expect(mocks.withdrawals).toHaveBeenCalledTimes(2);expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.states.mock.calls.every(([arg])=>arg.include?.library===true)).toBe(true);
  });
  it('runs an explicitly received task once and records terminal success',async()=>{
    mocks.taskFind.mockResolvedValueOnce({id:'task',workspaceId:'workspace-a',inspirationLibraryId:'workspace-a',inputJson:{trigger:'manual',userId:'user',workspaceId:'workspace-a'},expiresAt:new Date(Date.now()+360000)});
    worker=createInspirationWorker();await vi.advanceTimersByTimeAsync(1);
    expect(mocks.sync).toHaveBeenCalledOnce();expect(mocks.sync.mock.calls[0]![0]).toMatchObject({id:'workspace-a',kind:'WORKSPACE'});expect(mocks.receiver).toHaveBeenCalledOnce();
    expect(mocks.taskUpdate).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({id:'task',status:'RUNNING'}),data:{status:'SUCCEEDED',progress:100,error:null,resultJson:{libraryId:'workspace-a',receipt:expect.objectContaining({added:2,updated:1,removed:1,unchanged:0,newImages:1})}}}));
    await vi.advanceTimersByTimeAsync(5000);expect(mocks.sync).toHaveBeenCalledOnce();
  });
  it('records safe failure without retrying a failed manual task',async()=>{
    mocks.taskFind.mockResolvedValueOnce({id:'task',workspaceId:'workspace-a',inspirationLibraryId:'workspace-a',inputJson:{trigger:'manual',userId:'user',workspaceId:'workspace-a'},expiresAt:new Date(Date.now()+360000)});mocks.sync.mockRejectedValue(new Error('private-token'));
    worker=createInspirationWorker();await vi.advanceTimersByTimeAsync(10001);expect(mocks.sync).toHaveBeenCalledOnce();
    expect(JSON.stringify(mocks.taskUpdate.mock.calls)).not.toContain('private-token');expect(mocks.taskUpdate.mock.calls.some(([arg])=>arg.data.status==='FAILED')).toBe(true);
  });
  it('rejects revoked receiver authority before network work and exposes only its safe failure code',async()=>{
    mocks.taskFind.mockResolvedValueOnce({id:'task',workspaceId:'workspace-a',inspirationLibraryId:'workspace-a',inputJson:{trigger:'manual',userId:'user',workspaceId:'workspace-a'},expiresAt:new Date(Date.now()+360000)});
    mocks.receiver.mockRejectedValue(new Error('Library receiver access changed'));
    worker=createInspirationWorker();await vi.advanceTimersByTimeAsync(1);
    expect(mocks.sync).not.toHaveBeenCalled();expect(mocks.taskUpdate).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({status:'FAILED',resultJson:{failureCode:'RECEIVER_ACCESS_CHANGED'}})}));
  });
  it('preserves automatic default but treats unknown explicit modes as manual',()=>{
    vi.stubEnv('INSPIRATION_CONTENT_SYNC_MODE','');expect(contentSyncMode()).toBe('automatic');vi.stubEnv('INSPIRATION_CONTENT_SYNC_MODE','automatic');expect(contentSyncMode()).toBe('automatic');vi.stubEnv('INSPIRATION_CONTENT_SYNC_MODE','typo');expect(contentSyncMode()).toBe('manual');
  });
  it.each(['','http://app.invalid','https://app.invalid/','https://secret@app.invalid','https://app.invalid/path','https://app.invalid?x=1'])('rejects noncanonical receiver origin %s',value=>{vi.stubEnv('INSPIRATION_RECEIVER_ORIGIN',value);expect(receiverOrigin()).toBeNull();});
  it('accepts a configured exact HTTPS origin',()=>{vi.stubEnv('INSPIRATION_RECEIVER_ORIGIN','https://app.invalid');expect(receiverOrigin()).toBe('https://app.invalid');});
});
