import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReceiveProgress, ReceiveSummary, receiveTime } from '../src/app/inspiration/inspiration-receive-summary';
import {DAILY_IMAGE_LIMIT_AUTOMATIC,DAILY_IMAGE_LIMIT_MANUAL} from '../src/lib/inspiration/sync-status';
import { InspirationReceiveStatus } from '@brandai/contracts';
const mocks=vi.hoisted(()=>({ user:vi.fn(), role:vi.fn(), find:vi.fn(), create:vi.fn(), update:vi.fn(), upsert:vi.fn(), lock:vi.fn(), transaction:vi.fn(), enabled:vi.fn(), configured:vi.fn(), resolve:vi.fn(), ownerSetupReady:vi.fn() }));
vi.mock('@brandai/db',()=>({prisma:{$transaction:mocks.transaction,inspirationLibraryTask:{findFirst:mocks.find}}}));
vi.mock('@/lib/api',()=>({ApiException:class extends Error{constructor(public status:number,message:string){super(message);}},requireUser:mocks.user,ok:(data:unknown,init?:ResponseInit)=>Response.json(data,init),handleError:(error:{status?:number;message:string})=>Response.json({error:error.message},{status:error.status??500})}));
vi.mock('@/lib/workspace',()=>({requireWorkspaceRole:mocks.role}));
vi.mock('@/lib/inspiration/service',()=>({chatQuota:async()=>({tenantLimit:100,tenantRemaining:20,userLimit:10,userRemaining:3,resetAt:'2026-11-03T00:00:00Z'}),requireEnabled:()=>{if(!mocks.enabled())throw Object.assign(new Error('disabled'),{status:503});}}));
vi.mock('@/lib/inspiration/config',()=>({contentSyncMode:()=> 'manual',inspirationEnabled:mocks.enabled,syncConfigured:mocks.configured,
  receiveSource:(kind:string)=>!mocks.configured()?'unconfigured':kind==='SHARED'?'archive':'publisher'}));
vi.mock('@/lib/inspiration/replica',()=>({lockWorkspace:mocks.lock}));
vi.mock('@/lib/inspiration/library',()=>({sharedLibraryId:()=>null,resolveLibrary:mocks.resolve,ensureLibrary:vi.fn(),sourceLibrary:(x:{id:string;kind:string})=>({id:x.id,kind:x.kind}),canReceiveLibrary:async(_library:unknown,_user:unknown,role:string)=>role==='OWNER'}));
vi.mock('@/lib/inspiration/library-setup',()=>({ownerCanInitializeSharedLibrary:mocks.ownerSetupReady}));
import { InspirationLibraryNotReady } from '../src/lib/inspiration/library-scope';
import { GET, POST } from '../src/app/api/workspaces/[wsId]/inspiration/sync/route';

type Task={id:string;workspaceId:string;inspirationLibraryId:string;status:'PENDING'|'RUNNING'|'SUCCEEDED'|'FAILED';createdAt:Date;updatedAt:Date;expiresAt:Date|null;inputJson:unknown;error?:string};
let task:Task|null, nextId:number, tail:Promise<unknown>;
const context=(wsId='workspace-a')=>({params:Promise.resolve({wsId})});
const req=(query='')=>new Request('https://example.invalid/api/workspaces/workspace-a/inspiration/sync'+query,{method:'POST',headers:{'X-Novart-User':'user'}});
const now=()=>new Date('2026-11-02T06:00:00Z');
beforeEach(()=>{
  vi.resetAllMocks();vi.useFakeTimers();vi.setSystemTime(now());task=null;nextId=0;tail=Promise.resolve();
  mocks.enabled.mockReturnValue(true);mocks.configured.mockReturnValue(true);mocks.user.mockResolvedValue({id:'user'});mocks.role.mockResolvedValue({role:'OWNER',workspace:{ownerId:'user'}});
  mocks.resolve.mockImplementation(async(id:string)=>({id,kind:'WORKSPACE',ownerId:'user',legacyWorkspaceId:id}));
  mocks.find.mockImplementation(async({where})=>task && task.inspirationLibraryId===where.inspirationLibraryId
    && (!where.OR || task.status!=='PENDING' || (task.inputJson as {trigger?:string})?.trigger==='manual')
    && (!where.status || (where.status.in.includes(task.status)&&!!task.expiresAt&&task.expiresAt>now()))?task:null);
  mocks.create.mockImplementation(async({data})=>task={...data,id:`task-${++nextId}`,status:'PENDING',createdAt:now(),updatedAt:now()});
  mocks.update.mockImplementation(async({where,data})=>{expect(where.id).toBe(task?.id);if(where.status&&where.status!==task!.status)return {count:0};Object.assign(task!,data);return {count:1};});
  mocks.transaction.mockImplementation((fn)=>{const next=tail.then(()=>fn({inspirationState:{upsert:mocks.upsert},inspirationLibraryTask:{findFirst:mocks.find,create:mocks.create,updateMany:mocks.update}}));tail=next.catch(()=>{});return next;});
});
afterEach(()=>vi.useRealTimers());

describe('gallery reception evidence', () => {
  const checked = '2026-11-02T05:45:00Z', changed = '2026-11-02T05:10:00Z';
  const estimate = '2026-11-02T06:15:00Z';
  function publisher() {
    const receipt = { source: 'publisher', fromReleaseId: 'a', toReleaseId: 'a',
      added: 0, updated: 0, removed: 0, unchanged: 7, newImages: 0, initializedImages: 0 };
    const current = { id: 'current', status: 'SUCCEEDED', updatedAt: checked, error: null, receipt };
    return InspirationReceiveStatus.parse({
      enabled: true, configured: true, source: 'publisher', mode: 'automatic', canReceive: false,
      sourceLibrary: { kind: 'SHARED', id: 'company' },
      task: { ...current, createdAt: checked, expiresAt: null },
      reception: { revision: 1, receiveEnabled: true, autoSync: true, intervalMinutes: 30,
        canManage: false, automaticAllowed: true, lastSyncAt: checked, lastReceipt: receipt,
        history: [current, { ...current, id: 'older', updatedAt: changed,
          receipt: { ...receipt, removed: 1 } }] },
    });
  }
  const render = (data: InspirationReceiveStatus, awaiting = false, needsAttention = false) =>
    renderToStaticMarkup(createElement(ReceiveSummary, { data, awaiting, needsAttention }));

  it('distinguishes a successful no-change check from the most recent removal and an estimated check for a viewer', () => {
    const html = render(publisher());
    for (const text of ['Omni 发布源', '0 个案例', receiveTime(checked), receiveTime(changed), receiveTime(estimate)])
      expect(html).toContain(text);
    expect(html).not.toContain('<button');
  });

  it('does not turn old, failed or other-source receipts into current counts or changes', () => {
    const data = publisher(), config = data.reception!;
    config.lastReceipt = null;
    config.history[1]!.receipt!.source = 'archive';
    expect(render(data)).toContain('暂无统计');
    expect(render(data)).toContain('暂无可核实记录');
    config.history[1]!.receipt!.source = 'publisher';
    config.history[1]!.status = 'FAILED';
    expect(render(data)).not.toContain(receiveTime(changed));
    config.history = [];
    config.lastSyncAt = null;
    expect(render(data)).toContain('暂无记录');
    expect(render(data)).not.toContain('0 个案例');
  });

  it('keeps schedule preferences separate from an active automatic publisher', () => {
    const data = publisher();
    data.mode = 'manual';
    data.reception!.automaticAllowed = false;
    expect(render(data)).toContain('仅预设');
    expect(render(data)).not.toContain('预计下次检查');
    data.source = 'archive';
    expect(render(data)).toContain('固定归档');
    expect(render(data)).not.toMatch(/仅预设|预计下次检查|Omni 发布源|0 个案例/);
    data.source = 'publisher';
    data.reception!.receiveEnabled = false;
    expect(render(data)).not.toMatch(/仅预设|预计下次检查/);
  });

  it('withholds next-check estimates on unresolved, failed or overdue work', () => {
    const data = publisher();
    expect(render(data, true)).not.toContain(receiveTime(estimate));
    expect(render(data, false, true)).not.toContain(receiveTime(estimate));
    data.task!.status = 'FAILED';
    expect(render(data)).toContain('待后台确认');
    vi.setSystemTime(new Date('2026-11-02T06:20:00Z'));
    expect(render(publisher())).not.toContain(receiveTime(estimate));
  });

  it('uses elapsed time and never shows a renewable batch deadline as a completion time', () => {
    const task = publisher().task!;
    task.status = 'RUNNING';
    task.expiresAt = '2026-11-02T06:06:00Z';
    const html = renderToStaticMarkup(createElement(ReceiveProgress, { task }));
    expect(html).toContain('已提交 15 分钟');
    expect(html).toContain('可离开页面');
    expect(html).not.toContain('最迟');
  });
});

describe('one-click workspace-scoped inspiration reception',()=>{
  it('renders library-bound verified progress on reopen, without implying the release is visible',async()=>{
    await POST(req(),context());
    const resultJson={libraryId:task!.inspirationLibraryId,phase:'DOWNLOADING',secret:'internal-path',
      progress:{parts:4,totalParts:4,images:11,totalImages:23}};
    Object.assign(task!,{resultJson});
    const status=InspirationReceiveStatus.parse(await (await GET(req(),context())).json());
    expect(status.task?.status).toBe('PENDING');
    expect(JSON.stringify(status)).not.toContain('internal-path');
    const html=renderToStaticMarkup(createElement(ReceiveProgress,{task:status.task!}));
    expect(html).toContain('已核对 11 / 23 张图片');
    expect(html).toContain('role="progressbar"');
    expect(status.task?.progress).toEqual({stage:'images',completed:11,total:23});
    expect(html).not.toContain('等待后台处理');
    resultJson.progress.images=24;
    expect((await (await GET(req(),context())).json()).task.progress).toBeUndefined();
    resultJson.progress.images=11;
    resultJson.progress.parts=2;
    expect((await (await GET(req(),context())).json()).task.progress).toBeUndefined();
    resultJson.phase='VALIDATING';
    expect((await (await GET(req(),context())).json()).task.progress).toEqual({stage:'parts',completed:2,total:4});
    resultJson.libraryId='unrelated';
    expect((await (await GET(req(),context())).json()).task.progress).toBeUndefined();
    expect((await (await GET(req(),context())).json()).task.progressMessage).toBeUndefined();
  });
  it('rejects a stale tab on read and requires the authenticated page identity before every queue write',async()=>{
    const url=req().url;
    for(const headers of [{},{'X-Novart-User':'someone-else'}] as HeadersInit[]) {
      expect((await POST(new Request(url,{method:'POST',headers}),context())).status).toBe(409);
    }
    expect((await GET(new Request(url,{headers:{'X-Novart-User':'someone-else'}}),context())).status).toBe(409);
    expect(mocks.role).not.toHaveBeenCalled();expect(mocks.transaction).not.toHaveBeenCalled();
    expect((await GET(new Request(url),context())).status).toBe(200);
  });
  it('returns sanitized counts only for a successful matching library, and quota only to editors',async()=>{
    mocks.resolve.mockResolvedValue({id:'shared-company',kind:'SHARED',ownerId:'user'});
    await POST(req(),context());
    const receipt={source:'archive',fromReleaseId:null,toReleaseId:'current',added:1,updated:0,removed:0,unchanged:0,newImages:null,initializedImages:null};
    const resultJson={libraryId:'shared-company',receipt,diagnostics:'private-secret'};
    Object.assign(task!,{status:'SUCCEEDED',resultJson});
    const ok=await (await GET(req(),context())).json();
    expect(ok).toMatchObject({source:'archive',task:{receipt},chatQuota:{tenantRemaining:20,userRemaining:3}});
    expect(JSON.stringify(ok)).not.toContain('private-secret');
    mocks.role.mockResolvedValue({role:'VIEWER'});
    resultJson.libraryId='foreign';
    const viewer=await (await GET(req(),context())).json();
    expect(viewer).not.toHaveProperty('chatQuota');expect(viewer.task.receipt).toBeNull();
    resultJson.libraryId='shared-company';Object.assign(receipt,{extra:'private-secret'});
    expect((await (await GET(req(),context())).json()).task.receipt).toBeNull();
  });
  it('only advertises first-time setup before reception and never reads tasks for a missing library',async()=>{
    mocks.resolve.mockRejectedValueOnce(new InspirationLibraryNotReady());
    mocks.ownerSetupReady.mockResolvedValue(true);
    const response=await GET(req(),context());
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({enabled:true,configured:true,mode:'manual',canReceive:false,
      canInitializeSharedLibrary:true,canReceiveReason:'公司灵感库尚未初始化。',sourceLibrary:null,task:null});
    expect(mocks.ownerSetupReady).toHaveBeenCalledWith('user',undefined);
    expect(mocks.find).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
    mocks.resolve.mockResolvedValue({id:'shared-company',kind:'SHARED',ownerId:'user'});
    const initialized=await (await GET(req(),context())).json();
    expect(initialized).toMatchObject({canReceive:true,sourceLibrary:{id:'shared-company',kind:'SHARED'},task:null});
    expect(initialized).not.toHaveProperty('canInitializeSharedLibrary');
  });
  it.each(['VIEWER','OWNER'])('never advertises setup to a %s membership of another actual owner',async role=>{
    mocks.resolve.mockRejectedValue(new InspirationLibraryNotReady());
    mocks.ownerSetupReady.mockResolvedValue(true);
    mocks.role.mockResolvedValue({role,workspace:{ownerId:'actual-owner'}});
    const unavailable=await GET(req(),context());
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).not.toHaveProperty('canInitializeSharedLibrary');
    expect(mocks.ownerSetupReady).not.toHaveBeenCalled();
    expect(mocks.find).not.toHaveBeenCalled();
  });
  it('preserves default selection without a library parameter',async()=>{
    await POST(req(),context());await GET(req(),context());expect(mocks.resolve.mock.calls).toEqual([['workspace-a',undefined],['workspace-a',undefined]]);
  });
  it('receives an explicitly resolved shared library without switching the default',async()=>{
    mocks.resolve.mockResolvedValue({id:'shared-company',kind:'SHARED',ownerId:'user'});
    const request=()=>req('?libraryId=shared-company');
    expect((await POST(request(),context())).status).toBe(202);
    expect(task?.inspirationLibraryId).toBe('shared-company');expect(task?.workspaceId).toBe('workspace-a');
    const response=await GET(request(),context());expect((await response.json()).sourceLibrary).toEqual({id:'shared-company',kind:'SHARED'});
    expect(mocks.resolve.mock.calls).toEqual([['workspace-a','shared-company'],['workspace-a','shared-company']]);
  });
  it('preserves resolver cross-owner denial before queue/read access',async()=>{
    mocks.resolve.mockRejectedValue(Object.assign(new Error('not accessible'),{status:404}));
    const request=()=>req('?libraryId=foreign-library');
    expect((await POST(request(),context())).status).toBe(404);expect((await GET(request(),context())).status).toBe(404);
    expect(mocks.transaction).not.toHaveBeenCalled();expect(mocks.find).not.toHaveBeenCalled();
  });
  it('does not grant receive capability to a viewer through explicit selection',async()=>{
    mocks.resolve.mockResolvedValue({id:'shared-company',kind:'SHARED',ownerId:'user'});mocks.role.mockResolvedValue({role:'VIEWER'});
    const request=()=>req('?libraryId=shared-company');
    expect((await POST(request(),context())).status).toBe(403);expect((await (await GET(request(),context())).json()).canReceive).toBe(false);expect(mocks.create).not.toHaveBeenCalled();
  });
  it.each(['libraryId=','libraryId=..%2Fforeign','libraryId='+ 'x'.repeat(129),'libraryId=same&libraryId=same','libraryId=one&libraryId=two'])('rejects ambiguous or invalid query %s',async query=>{
    const request=()=>req('?'+query);
    expect((await POST(request(),context())).status).toBe(422);expect((await GET(request(),context())).status).toBe(422);
    expect(mocks.resolve).not.toHaveBeenCalled();expect(mocks.transaction).not.toHaveBeenCalled();expect(mocks.find).not.toHaveBeenCalled();
  });
  it('durably queues once under concurrent clicks and replays the same running identity',async()=>{
    const replies=await Promise.all([POST(req(),context()),POST(req(),context())]);
    expect(replies.map(x=>x.status)).toEqual([202,202]);expect(await replies[0]!.json()).toEqual(await replies[1]!.json());
    expect(mocks.create).toHaveBeenCalledOnce();expect(mocks.lock).toHaveBeenCalledTimes(2);
    expect(task?.inputJson).toEqual({trigger:'manual',userId:'user',workspaceId:'workspace-a'});
    task!.status='RUNNING';const again=await POST(req(),context());expect((await again.json()).id).toBe('task-1');expect(mocks.create).toHaveBeenCalledOnce();
    expect(mocks.role).toHaveBeenCalledWith('workspace-a','user','VIEWER');
  });
  it('confirms an existing automatic queue item without creating a second import',async()=>{
    await POST(req(),context());task!.inputJson={trigger:'automatic'};mocks.create.mockClear();
    await POST(req(),context());expect(task!.inputJson).toEqual({trigger:'manual',userId:'user',workspaceId:'workspace-a'});expect(mocks.create).not.toHaveBeenCalled();
  });
  it('keeps the fixed snapshot root, initial deadline and chunk counter when reconfirming pending work',async()=>{
    await POST(req(),context());
    const pinned={trigger:'automatic',snapshotSessionId:'fixed-session',snapshotStartedAt:'2026-11-02T05:00:00.000Z',snapshotChunks:17};
    task!.inputJson=pinned;mocks.create.mockClear();mocks.update.mockClear();
    const version=task!.updatedAt;
    expect((await POST(req(),context())).status).toBe(202);
    expect(task!.inputJson).toEqual({...pinned,trigger:'manual',userId:'user',workspaceId:'workspace-a'});
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({id:task!.id,status:'PENDING',updatedAt:version})}));
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it('does not replace a running snapshot actor or its pinned continuation on another receive click',async()=>{
    await POST(req(),context());task!.status='RUNNING';
    const original={trigger:'manual',userId:'original-actor',workspaceId:'original-brand',snapshotSessionId:'fixed-session',snapshotStartedAt:'2026-11-02T05:00:00.000Z',snapshotChunks:17};
    task!.inputJson=original;mocks.update.mockClear();mocks.create.mockClear();
    expect((await POST(req(),context())).status).toBe(202);
    expect(task!.inputJson).toEqual(original);expect(mocks.update).not.toHaveBeenCalled();expect(mocks.create).not.toHaveBeenCalled();
  });
  it('does not overwrite a continuation advanced after the pending task was read',async()=>{
    await POST(req(),context());const original={trigger:'manual',userId:'original',snapshotSessionId:'fixed-session',snapshotStartedAt:'2026-11-02T05:00:00.000Z',snapshotChunks:17};task!.inputJson=original;
    mocks.update.mockImplementationOnce(async({where})=>{
      expect(where.updatedAt).toEqual(now());task!.updatedAt=new Date(now().getTime()+1);task!.inputJson={...original,snapshotChunks:18};
      return {count:0};
    });
    expect((await POST(req(),context())).status).toBe(202);expect(task!.inputJson).toEqual({...original,snapshotChunks:18});
  });
  it('keeps reception available for old automatic or untagged pending work, then restores confirmed progress',async()=>{
    await POST(req(),context());
    for(const inputJson of [{trigger:'automatic'},null]){
      task!.inputJson=inputJson;
      const data=InspirationReceiveStatus.parse(await (await GET(req(),context())).json());
      expect(data.task).toBeNull();expect(data.canReceive).toBe(true);
      expect(mocks.find.mock.calls.at(-1)![0].where.OR).toEqual([{status:{not:'PENDING'}},{inputJson:{path:['trigger'],equals:'manual'}}]);
    }
    await POST(req(),context());
    expect((await (await GET(req(),context())).json()).task).toMatchObject({id:'task-1',status:'PENDING'});expect(mocks.create).toHaveBeenCalledOnce();
  });
  it.each(['RUNNING','SUCCEEDED','FAILED'] as const)('does not hide older automatic %s receipts',async status=>{
    await POST(req(),context());task!.inputJson={trigger:'automatic'};task!.status=status;
    expect((await (await GET(req(),context())).json()).task).toMatchObject({id:'task-1',status});
  });
  it('does not let another workspace reuse a task or read its receipt',async()=>{
    await POST(req(),context());const response=await GET(req(),context('workspace-b'));
    expect((await response.json()).task).toBeNull();expect(mocks.role).toHaveBeenCalledWith('workspace-b','user','VIEWER');
    expect(mocks.find.mock.calls.every(([arg])=>arg.where.kind==='INSPIRATION_SYNC')).toBe(true);
  });
  it.each([401,403,404])('returns authorization failure %s before writing any queue state',async(status)=>{
    mocks.role.mockRejectedValue(Object.assign(new Error('access denied'),{status}));
    expect((await POST(req(),context())).status).toBe(status);expect(mocks.transaction).not.toHaveBeenCalled();
    expect((await GET(req(),context())).status).toBe(status);expect(mocks.find).not.toHaveBeenCalled();
  });
  it('projects expired work as failed without GET writes, and permits a new bounded reception',async()=>{
    await POST(req(),context());task!.expiresAt=new Date(now().getTime()-1);mocks.transaction.mockClear();mocks.update.mockClear();
    const result=InspirationReceiveStatus.parse(await (await GET(req(),context())).json());
    expect(result.task).toMatchObject({id:'task-1',status:'FAILED'});expect(result.task?.error).toContain('超时');
    expect(task!.status).toBe('PENDING');expect(mocks.transaction).not.toHaveBeenCalled();expect(mocks.update).not.toHaveBeenCalled();
    await POST(req(),context());expect(task!.id).toBe('task-2');expect(task!.expiresAt!.getTime()-now().getTime()).toBe(360000);
  });
  it('exposes safe progress, role capability, and no provider diagnostics',async()=>{
    await POST(req(),context());task!.status='FAILED';task!.error='private-token-response';mocks.role.mockResolvedValue({role:'VIEWER'});
    const response=await GET(req(),context());expect(response.headers.get('Cache-Control')).toBe('no-store');
    const data=InspirationReceiveStatus.parse(await response.json());expect(data.canReceive).toBe(false);expect(data.mode).toBe('manual');expect(data.task?.error).toContain('接收未完成');expect(JSON.stringify(data)).not.toContain('private-');
    expect(mocks.find.mock.calls.at(-1)![0].select).not.toHaveProperty('inputJson');
  });
  it('keeps the quota explanation and renders it for current manual mode rather than an obsolete automatic promise',async()=>{
    await POST(req(),context());task!.status='FAILED';task!.error=DAILY_IMAGE_LIMIT_AUTOMATIC;
    const result=InspirationReceiveStatus.parse(await (await GET(req(),context())).json());
    expect(result.task?.error).toBe(DAILY_IMAGE_LIMIT_MANUAL);expect(result.task?.error).not.toContain('发布连接');
  });
  it('keeps the safe storage-capacity explanation without exposing task internals',async()=>{
    await POST(req(),context());task!.status='FAILED';task!.error='灵感库存储容量不足，已保存接收进度，已有内容保留。';
    task!.inputJson={trigger:'manual',snapshotSessionId:'private-session',snapshotChunks:19};
    const result=InspirationReceiveStatus.parse(await (await GET(req(),context())).json());
    expect(result.task?.error).toBe(task!.error);expect(JSON.stringify(result)).not.toContain('private-session');
  });
  it('keeps disabled or unconfigured reception unavailable',async()=>{
    mocks.enabled.mockReturnValue(false);expect((await POST(req(),context())).status).toBe(503);
    expect((await (await GET(req(),context())).json()).canReceive).toBe(false);expect(mocks.find).not.toHaveBeenCalled();
    mocks.enabled.mockReturnValue(true);mocks.configured.mockReturnValue(false);expect((await POST(req(),context())).status).toBe(503);expect(mocks.create).not.toHaveBeenCalled();
  });
});
