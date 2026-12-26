import { randomUUID,generateKeyPairSync,sign } from 'node:crypto';
import { afterAll,afterEach,beforeAll,beforeEach,describe,expect,it,vi } from 'vitest';
import sharp from 'sharp';
const auth=vi.hoisted(()=>({user:{id:'',email:''},adminId:''}));
// Library lookup and the route must agree on the exception class when an
// owner explicitly selects a shared library that has not been initialized.
vi.mock('@/lib/api',async()=>({ApiException:(await import('../src/lib/api-exception')).ApiException,requireUser:async()=>auth.user,parse:(schema:{parse:(v:unknown)=>unknown},value:unknown)=>schema.parse(value),ok:(value:unknown,init?:ResponseInit)=>Response.json(value,init),handleError:(error:{status?:number;message:string})=>Response.json({error:error.message},{status:error.status??500})}));
vi.mock('@/lib/admin',()=>({requireAdmin:async()=>{if(auth.user.id!==auth.adminId)throw Object.assign(new Error('admin only'),{status:403});return auth.user;},isAdminUser:async(id:string)=>id===auth.adminId}));
import { prisma } from '@brandai/db';
import { resolveLibrary } from '../src/lib/inspiration/library';
import type { LibraryScope } from '../src/lib/inspiration/library-scope';
import { canonical,sha256,type PublishedCase } from '../src/lib/inspiration/protocol';
import { activeRecords,applyWithdrawal,installPackage,syncReplica } from '../src/lib/inspiration/replica';
import { initializeDailyPolicy, chinaDay } from '../src/lib/inspiration/daily-receipts';
import { createChat,getChat,listCases } from '../src/lib/inspiration/service';
import { requireLibraryReceiver } from '../src/lib/inspiration/access';
import { POST as initialize } from '../src/app/api/admin/inspiration/libraries/route';
import { POST as ownerInitialize } from '../src/app/api/workspaces/[wsId]/inspiration/library/setup/route';
import { GET as receiveStatus,POST as receive } from '../src/app/api/workspaces/[wsId]/inspiration/sync/route';
import { GET as chatHistory, POST as ask } from '../src/app/api/workspaces/[wsId]/inspiration/chat/route';
import { GET as chatOne } from '../src/app/api/workspaces/[wsId]/inspiration/chat/[id]/route';
import { POST as cancelChat } from '../src/app/api/workspaces/[wsId]/inspiration/chat/[id]/cancel/route';
import { GET as imageRoute } from '../src/app/api/workspaces/[wsId]/inspiration/cases/[caseId]/images/[imageId]/route';
import { GET as bookmarks,POST as bookmark } from '../src/app/api/workspaces/[wsId]/inspiration/bookmarks/route';
import { GET as boards, POST as newBoard } from '../src/app/api/workspaces/[wsId]/inspiration/boards/route';
import { PUT as editBoard, DELETE as removeBoard } from '../src/app/api/workspaces/[wsId]/inspiration/boards/[boardId]/route';
import { GET as facets } from '../src/app/api/workspaces/[wsId]/inspiration/facets/route';
import { resolveBoardReferences } from '../src/lib/inspiration/boards';

const isolated=process.env.INSPIRATION_LIBRARY_TEST_DATABASE_URL;
const suite=isolated?describe:describe.skip;
const key=generateKeyPairSync('ed25519'),keys={test:key.publicKey.export({type:'spki',format:'pem'}).toString()},origin='https://library.example.invalid';
const signed=<T extends object>(payload:T)=>{const value={...payload,key_id:'test'};return {...value,signature:sign(null,Buffer.from(canonical(value)),key.privateKey).toString('base64')};};
const context=(wsId:string)=>({params:Promise.resolve({wsId})});
const request=(body?:unknown)=>new Request(origin+'/api/test',{method:'POST',headers:{'Content-Type':'application/json','X-Novart-User':auth.user.id},...(body?{body:JSON.stringify(body)}:{})});

suite('shared inspiration real PostgreSQL boundaries',()=>{
  let owner:string,other:string,member:string,admin:string,a:string,b:string,foreign:string,library:LibraryScope,ids:string[],spaces:string[];
  const extraIdentities:string[]=[];
  let image:Buffer;
  beforeAll(async()=>{
    const url=new URL(isolated!);
    const allowed=(url.port==='55439'&&['/nova_shared_inspiration_test','/nova_inspiration_compat_test'].includes(url.pathname))||(url.port==='55455'&&url.pathname==='/nova_receipts_20261105_test');
    if(url.hostname!=='127.0.0.1'||!allowed||process.env.DATABASE_URL!==isolated)throw new Error('Explicit isolated library PostgreSQL required');
    const prefix='library-test-'+randomUUID();
    [owner,other,member,admin]=[prefix+'-owner',prefix+'-other',prefix+'-member',prefix+'-admin'];
    ids=[owner,other,member,admin];
    [a,b,foreign]=[prefix+'-a',prefix+'-b',prefix+'-foreign'];
    spaces=[a,b,foreign];
    library={id:prefix+'-shared',kind:'SHARED',ownerId:owner,legacyWorkspaceId:null};
    await prisma.user.createMany({data:ids.map(id=>({id,email:id+'@example.invalid',isActive:true}))});
    await prisma.brandWorkspace.createMany({data:spaces.map((id,i)=>({id,name:'合成隔离品牌',ownerId:i===2?other:owner}))});
    await prisma.membership.createMany({data:[{workspaceId:a,userId:member,role:'VIEWER'},{workspaceId:b,userId:member,role:'VIEWER'}]});
    await prisma.inspirationLibrary.createMany({data:spaces.map((id,i)=>({id,kind:'WORKSPACE',ownerId:i===2?other:owner,legacyWorkspaceId:id}))});
    image=await sharp({create:{width:3,height:3,channels:3,background:'#225599'}}).png().toBuffer();
    auth.adminId=admin;auth.user={id:admin,email:admin+'@example.invalid'};
    vi.stubEnv('INSPIRATION_SHARED_LIBRARY_ID',library.id);
    expect((await initialize(request({libraryId:library.id,ownerId:owner}))).status).toBe(201);
  });
  beforeEach(async()=>{
    auth.user={id:owner,email:owner+'@example.invalid'};
    vi.stubEnv('INSPIRATION_SHARED_LIBRARY_ID',library.id);vi.stubEnv('INSPIRATION_ENABLED','true');vi.stubEnv('INSPIRATION_CONTENT_SYNC_MODE','manual');vi.stubEnv('INSPIRATION_RECEIVER_ORIGIN',origin);
    vi.stubEnv('INSPIRATION_PUBLISHER_URL','https://publisher.example.invalid/knowledge/v1');vi.stubEnv('INSPIRATION_SHARED_PUBLISHER_URL','https://publisher.example.invalid/knowledge/v2/libraries/'+library.id);vi.stubEnv('INSPIRATION_READ_TOKEN','synthetic-only');vi.stubEnv('INSPIRATION_TRUSTED_KEYS_JSON',JSON.stringify(keys));
    vi.stubGlobal('fetch',vi.fn(()=>{throw new Error('No real network or model calls in isolated library tests');}));
    await prisma.inspirationLibraryTask.deleteMany({where:{workspaceId:{in:spaces}}});
    await prisma.inspirationChat.deleteMany({where:{workspaceId:{in:spaces}}});await prisma.inspirationBookmark.deleteMany({where:{workspaceId:{in:spaces}}});
    const where={libraryId:{in:[...spaces,library.id]}};
    await prisma.inspirationImageReceipt.deleteMany({where:{ownerId:{in:ids}}});await prisma.inspirationDailyPolicy.deleteMany({where:{ownerId:{in:ids}}});
    await prisma.inspirationState.deleteMany({where});await prisma.inspirationRelease.deleteMany({where});await prisma.inspirationRecord.deleteMany({where});await prisma.inspirationImage.deleteMany({where});
  });
  afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
  afterAll(async()=>{if(ids){await prisma.inspirationLibraryTask.deleteMany({where:{workspaceId:{in:spaces}}});await prisma.inspirationImageReceipt.deleteMany({where:{ownerId:{in:ids}}});await prisma.inspirationDailyPolicy.deleteMany({where:{ownerId:{in:ids}}});await prisma.user.deleteMany({where:{id:{in:ids}}});await prisma.inspirationLibraryIdentity.deleteMany({where:{id:{in:[library.id,...extraIdentities]}}});}await prisma.$disconnect();});

  function pack(scope:LibraryScope=library,options:{version?:1|2;recipientId?:string;title?:string;release?:string;sequence?:number;kind?:'full'|'delta';parent?:string;caseId?:string}={}) {
    const version=options.version??(scope.kind==='SHARED'?2:1),recipient=version===2?{kind:'library',origin,library_id:options.recipientId??scope.id}:{origin,workspace_id:scope.id};
    const digest=sha256(image),path=`images/${digest}.png`,caseId=options.caseId??'common-case';
    const permissions={analysis:'allowed',display:'allowed',export:'allowed'};
    const value:PublishedCase={case_id:caseId,revision:1,title:options.title??'合成共享案例',summary_zh:'仅用于本机隔离验收',brand_or_team:'Synthetic',review_status:'approved',display_permission:'allowed',permissions,analysis_version:'v1',model_version:'none',tags:{industry:['culture'],medium:['poster']},sources:[{source_id:'s1',url:'https://source.example.invalid/case',display_permission:'allowed',permissions}],images:[{image_id:'image',source_id:'s1',path,display_permission:'allowed',permissions}],claims:[{claim_id:'claim',kind:'visual_observation',text:'合成蓝色方块',source_ids:[],image_ids:['image']}],editorial:{publication_use_basis:{schema_version:version,policy_id:'synthetic-policy',policy_sha256:'a'.repeat(64),purpose:'company_internal_inspiration',authorized_at:'2026-11-02T00:00:00Z',source_id:'potw',asset_id:caseId,revision:1,sha256:digest,input_binding:'b'.repeat(64),recipient,authorization_source:'operator_policy'}}};
    const record={op:'upsert',case_id:caseId,revision:1,case:value,content_hash:sha256(canonical(value))},records=Buffer.from(JSON.stringify(record)+'\n'),files=new Map([['records.jsonl',records],[path,image]]);
    const manifest=signed({schema_version:version,...(version===2?{recipient}:{}),release_id:options.release??'r1',sequence:options.sequence??1,kind:options.kind??'full',parent_release_id:options.parent??null,created_at:'2026-11-02T00:00:00Z',taxonomy_version:'nova-1',records_count:1,files:[...files].map(([path,bytes])=>({path,size:bytes.length,sha256:sha256(bytes)}))});
    return {raw:Buffer.from(JSON.stringify(manifest)),files,manifest,value};
  }
  it('receives a signed delta once and blocks a withdrawn selection in boards, thumbnails and new questions',async()=>{
    const first=pack(),second=pack(library,{release:'r2',sequence:2,kind:'delta',parent:'r1',caseId:'new-case',title:'新到案例'});
    const recipient={kind:'library',origin,library_id:library.id};
    const withdrawal=signed({schema_version:2,recipient,sequence:1,created_at:'2026-11-03T00:00:00Z',case_ids:['new-case']});
    let active=first,withdrawn=false;
    const fetcher=vi.fn(async(url:string)=>{
      if(url.endsWith('/withdrawals/latest'))return Response.json({schema_version:2,recipient,...(withdrawn?{withdrawal}:{status:'empty'})});
      const {release_id,sequence}=active.manifest;
      if(url.endsWith('/latest'))return Response.json({schema_version:2,recipient,status:'published',release:{release_id,sequence,manifest_sha256:sha256(active.raw)}});
      if(url.endsWith('/releases/'+release_id+'/manifest'))return new Response(new Uint8Array(active.raw));
      for (const [path,bytes] of active.files)if(url.endsWith('/releases/'+release_id+'/files/'+path))return new Response(new Uint8Array(bytes));
      throw new Error('Unexpected publisher request');
    });
    vi.stubGlobal('fetch',fetcher);
    const sync=()=>syncReplica(library,new AbortController().signal);
    await sync();
    expect((await listCases(a)).caseCount).toBe(1);
    active=second;
    await sync();await sync();
    expect(await listCases(a)).toMatchObject({caseCount:2,activeRelease:{id:'r2',sequence:2}});
    expect(fetcher.mock.calls.filter(([url])=>url.includes('/r2/files/images/'))).toHaveLength(1);
    const imageRef={caseId:'new-case',imageId:'image',revision:1,libraryId:library.id};
    const boardRef={...imageRef,aspect:'层级'};
    const board=await newBoard(request({name:'灵感验证',projectId:null,items:[boardRef]}),context(a));
    expect(board.status).toBe(201);
    const askImage={libraryId:library.id,requestId:randomUUID(),question:'描述指定图片的版式',selectedImages:[imageRef]};
    const created=await ask(request(askImage),context(a));
    expect(created.status).toBe(202);
    const replay=await ask(request(askImage),context(a));
    expect(replay.status).toBe(202);
    const ticket=await created.json();
    expect(await replay.json()).toEqual(ticket);
    expect((await ask(request({...askImage,selectedImages:[{...imageRef,revision:2}]}),context(a))).status).toBe(409);
    const readImage=(etag?:string)=>imageRoute(new Request(origin+'/image?revision=1&libraryId='+library.id,
      {headers:etag?{'If-None-Match':etag}:{}}),{params:Promise.resolve({wsId:a,...imageRef})});
    const firstImage=await readImage();
    expect(firstImage.status).toBe(200);
    withdrawn=true;
    await sync();await sync();
    expect(await listCases(a)).toMatchObject({caseCount:1,withdrawalSequence:1,cases:[{caseId:'common-case'}]});
    expect((await readImage(firstImage.headers.get('etag')!)).status).toBe(404);
    expect(await (await boards(new Request(origin+'/boards',{headers:{'X-Novart-User':owner}}),context(a))).json())
      .toMatchObject({items:[{items:[{card:null}]}]});
    await expect(resolveBoardReferences(a,[boardRef])).rejects.toMatchObject({status:409});
    expect((await ask(request({...askImage,requestId:randomUUID()}),context(a))).status).toBe(404);
    // The pending question was valid at admission. A later worker must reject
    // it before image or model work, even if the original request is replayed.
    const {runInspirationChat}=await import('../src/lib/inspiration/worker');
    fetcher.mockClear();
    await runInspirationChat(ticket.id);
    const failed=await getChat(a,owner,ticket.id);
    expect(failed).toMatchObject({status:'FAILED',answer:null,citations:[],error:'案例已撤回或更新。'});
    expect(await (await ask(request(askImage),context(a))).json()).toMatchObject({id:ticket.id,status:'FAILED'});
    expect(fetcher).not.toHaveBeenCalled();
    expect(await prisma.inspirationChat.count({where:{workspaceId:a}})).toBe(1);
    await prisma.inspirationBoard.deleteMany({where:{workspaceId:a,userId:owner}});
  });
  it('keeps notes personal, guards project scope, and resolves exact approved references after a real signed withdrawal',async()=>{
    const f=pack(); await installPackage(library,f.raw,f.files,keys);
    const project=await prisma.project.create({data:{workspaceId:a,name:'陈列研究'}});
    const ref={libraryId:library.id,caseId:'common-case',revision:1,imageId:'image',aspect:'留白',avoid:'避免复制图案'};
    const payload={name:'色彩实验',projectId:project.id,items:[ref]};
    const req=(method:string,userId:string,body?:unknown)=>new Request(origin+'/boards?revision=1',{
      method,headers:{'X-Novart-User':userId,'content-type':'application/json'},body:JSON.stringify(body),
    });
    expect((await newBoard(req('POST',owner,payload),context(b))).status).toBe(404);
    expect((await newBoard(req('POST',member,payload),context(a))).status).toBe(409);
    expect((await newBoard(req('POST',owner,payload),context(foreign))).status).toBe(404);
    expect((await facets(req('GET',owner),context(a))).status).toBe(200);
    expect(await (await facets(req('GET',owner),context(a))).json()).toMatchObject({
      kind:{unknown:1},industry:{culture:1},medium:{poster:1},task:{},methodsReady:false,searchMode:'keyword-tags',
    });
    for (const bad of [{imageId:'missing'},{revision:2},{caseId:'missing'}])
      await expect(resolveBoardReferences(a,[{...ref,...bad}])).rejects.toMatchObject({status:409});
    await expect(resolveBoardReferences(foreign,[ref])).rejects.toMatchObject({status:404});
    const created=await newBoard(req('POST',owner,payload),context(a));
    expect(created.status).toBe(201);
    const {board}=await created.json();
    expect(board.items[0].card).toMatchObject({caseId:ref.caseId,libraryId:library.id,revision:1});
    const ctx={params:Promise.resolve({wsId:a,boardId:board.id})};
    auth.user={id:member,email:member+'@example.invalid'};
    expect(await (await boards(req('GET',member),context(a))).json()).toEqual({items:[]});
    expect((await removeBoard(req('DELETE',member),ctx)).status).toBe(409);
    auth.user={id:owner,email:owner+'@example.invalid'};
    const edits=await Promise.all(['构图','配色'].map(name=>editBoard(req('PUT',owner,{...payload,name,revision:1}),ctx)));
    expect(edits.map(e=>e.status).sort()).toEqual([200,409]);
    expect((await removeBoard(req('DELETE',owner),ctx)).status).toBe(409);
    const withdrawal={schema_version:2,recipient:{kind:'library',origin,library_id:library.id},sequence:1,
      created_at:'2026-11-02T00:00:00Z',case_ids:[ref.caseId]};
    await applyWithdrawal(library,Buffer.from(JSON.stringify(signed(withdrawal))),keys);
    expect(await (await facets(req('GET',owner),context(a))).json()).toMatchObject({medium:{},industry:{}});
    const list=await (await boards(req('GET',owner),context(a))).json();
    expect(list.items[0]).toMatchObject({revision:2,items:[{...ref,card:null}]});
    expect(JSON.stringify(list)).not.toContain(f.value.title);
    await expect(resolveBoardReferences(a,[ref])).rejects.toMatchObject({status:409});
    expect((await editBoard(req('PUT',owner,{...payload,revision:2}),ctx)).status).toBe(409);
    expect((await editBoard(req('PUT',owner,{...payload,revision:2,items:[]}),ctx)).status).toBe(200);
    expect((await removeBoard(new Request(origin+'/boards?revision=3',{method:'DELETE',headers:{'X-Novart-User':owner}}),ctx)).status).toBe(200);
  });
  it('initializes only by an administrator, replays the same owner, and rejects reassignment',async()=>{
    expect((await initialize(request({libraryId:library.id,ownerId:owner}))).status).toBe(403);
    auth.user={id:admin,email:admin+'@example.invalid'};
    const same=await initialize(request({libraryId:library.id,ownerId:owner}));expect(same.status).toBe(200);expect(await same.json()).toEqual({sourceLibrary:{id:library.id,kind:'SHARED'},created:false});
    expect((await initialize(request({libraryId:library.id,ownerId:other}))).status).toBe(409);
    expect((await prisma.inspirationLibrary.findUniqueOrThrow({where:{id:library.id}})).ownerId).toBe(owner);
  });
  it('serializes configured owner setup across brands and keeps default private libraries',async()=>{
    const id=library.id+'-owner-setup';extraIdentities.push(id);
    vi.stubEnv('INSPIRATION_SHARED_LIBRARY_ID','');vi.stubEnv('INSPIRATION_SHARED_SETUP_LIBRARY_ID',id);vi.stubEnv('INSPIRATION_SHARED_SETUP_OWNER_ID',owner);
    const responses=await Promise.all([ownerInitialize(request({}),context(a)),ownerInitialize(request({}),context(b))]);
    expect(responses.map(r=>r.status).sort()).toEqual([200,201]);
    expect(await prisma.inspirationLibrary.count({where:{id,ownerId:owner,kind:'SHARED'}})).toBe(1);
    expect(await prisma.inspirationLibraryIdentity.count({where:{id,ownerId:owner}})).toBe(1);
    expect((await resolveLibrary(a)).id).toBe(a);
    auth.user={id:other,email:other+'@example.invalid'};expect((await ownerInitialize(request({}),context(foreign))).status).toBe(403);
  });
  it('exposes pending setup only to the selected actual owner and returns the real library after setup',async()=>{
    const id=library.id+'-receive-setup';extraIdentities.push(id);
    vi.stubEnv('INSPIRATION_SHARED_LIBRARY_ID',id);
    vi.stubEnv('INSPIRATION_SHARED_SETUP_LIBRARY_ID',id);
    vi.stubEnv('INSPIRATION_SHARED_SETUP_OWNER_ID',owner);
    vi.stubEnv('INSPIRATION_SHARED_PUBLISHER_URL','');
    vi.stubEnv('INSPIRATION_SHARED_PUBLISHER_TRANSPORT','storage');
    vi.stubEnv('NOVART_DATA_SCOPE','novart_preview_receipt_fixture');
    vi.stubEnv('INSPIRATION_SNAPSHOT_V3_ENABLED','true');
    vi.stubEnv('INSPIRATION_SHARED_PUBLISHER_STORAGE_CONFIG',JSON.stringify({
      endpoint:'http://minio:9000',bucket:'private-fixture',accessKey:'fixture-reader',secretKey:'fixture-read-secret',
    }));
    vi.stubEnv('INSPIRATION_SHARED_INITIAL_DAILY_TARGET','300');
    vi.stubEnv('INSPIRATION_DAILY_RECEIPTS_ENABLED','true');
    vi.stubEnv('INSPIRATION_RECEIPT_OWNER_ID',owner);
    const selected=new Request(origin+'/api/test?libraryId='+id);
    for(const input of [request(),selected]){
      const status=await receiveStatus(input,context(a));
      expect(status.status).toBe(200);
      expect(await status.json()).toEqual({enabled:true,configured:true,mode:'manual',
        canInitializeSharedLibrary:true,canReceive:false,canReceiveReason:'公司灵感库尚未初始化。',
        sourceLibrary:null,task:null});
    }
    expect(await prisma.inspirationLibraryIdentity.count({where:{id}})).toBe(0);
    expect(await prisma.inspirationDailyPolicy.count({where:{ownerId:owner}})).toBe(0);
    expect(await prisma.inspirationLibraryTask.count({where:{inspirationLibraryId:id}})).toBe(0);
    expect((await receive(new Request(selected.url,{method:'POST',headers:{'X-Novart-User':owner}}),context(a))).status).toBe(404);

    auth.user={id:member,email:member+'@example.invalid'};
    expect((await receiveStatus(request(),context(a))).status).toBe(503);
    expect((await receiveStatus(selected,context(a))).status).toBe(404);
    auth.user={id:other,email:other+'@example.invalid'};
    expect((await receiveStatus(selected,context(foreign))).status).toBe(404);
    expect((await ownerInitialize(request({}),context(foreign))).status).toBe(403);
    auth.user={id:owner,email:owner+'@example.invalid'};
    expect((await ownerInitialize(request({}),context(a))).status).toBe(201);
    const initialized=await receiveStatus(selected,context(a));
    expect(initialized.status).toBe(200);
    const result=await initialized.json();
    expect(result).toMatchObject({sourceLibrary:{id,kind:'SHARED'},canReceive:true,task:null});
    expect(result).not.toHaveProperty('canInitializeSharedLibrary');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('keeps setup unavailable for a different active library, an invalid publisher, and a foreign identity',async()=>{
    const id=library.id+'-receive-conflict';extraIdentities.push(id);
    vi.stubEnv('INSPIRATION_SHARED_LIBRARY_ID',id);
    vi.stubEnv('INSPIRATION_SHARED_SETUP_LIBRARY_ID',id+'-different');
    vi.stubEnv('INSPIRATION_SHARED_SETUP_OWNER_ID',owner);
    const selected=new Request(origin+'/api/test?libraryId='+id);
    expect((await receiveStatus(selected,context(a))).status).toBe(404);
    vi.stubEnv('INSPIRATION_SHARED_SETUP_LIBRARY_ID',id);
    vi.stubEnv('INSPIRATION_RECEIVER_ORIGIN','http://wrong-origin.example.invalid');
    expect((await receiveStatus(selected,context(a))).status).toBe(503);
    await prisma.inspirationLibraryIdentity.create({data:{id,ownerId:other}});
    expect((await receiveStatus(selected,context(a))).status).toBe(409);
    expect(await prisma.inspirationLibrary.count({where:{id}})).toBe(0);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('initializes a deployed 500 policy once for an existing library without manufacturing quality evidence',async()=>{
    vi.stubEnv('INSPIRATION_SHARED_SETUP_OWNER_ID',owner);vi.stubEnv('INSPIRATION_SHARED_INITIAL_DAILY_TARGET','500');
    vi.stubEnv('INSPIRATION_DAILY_RECEIPTS_ENABLED','true');vi.stubEnv('INSPIRATION_RECEIPT_OWNER_ID',owner);
    const replies=await Promise.all([ownerInitialize(request({}),context(a)),ownerInitialize(request({}),context(b))]);expect(replies.map(r=>r.status)).toEqual([200,200]);
    const policy=await prisma.inspirationDailyPolicy.findUniqueOrThrow({where:{ownerId:owner}});
    expect(policy).toMatchObject({target:500,qualityDay:null,qualityEvidence:null,qualityReviewedBy:null,qualityReviewedAt:null});
    expect((await ownerInitialize(request({}),context(a))).status).toBe(200);
    expect(await prisma.inspirationDailyPolicy.findUniqueOrThrow({where:{ownerId:owner}})).toEqual(policy);
    vi.stubEnv('INSPIRATION_SHARED_INITIAL_DAILY_TARGET','100');expect((await ownerInitialize(request({}),context(a))).status).toBe(409);
    expect((await prisma.inspirationDailyPolicy.findUniqueOrThrow({where:{ownerId:owner}})).target).toBe(500);
  });
  it('does not grant setup to an OWNER membership or reassign a permanent identity',async()=>{
    const id=library.id+'-owner-bound';extraIdentities.push(id);
    vi.stubEnv('INSPIRATION_SHARED_SETUP_LIBRARY_ID',id);vi.stubEnv('INSPIRATION_SHARED_SETUP_OWNER_ID',member);
    await prisma.membership.update({where:{userId_workspaceId:{userId:member,workspaceId:a}},data:{role:'OWNER'}});
    try {
      auth.user={id:member,email:member+'@example.invalid'};expect((await ownerInitialize(request({}),context(a))).status).toBe(403);
      expect(await prisma.inspirationLibraryIdentity.findUnique({where:{id}})).toBeNull();
    } finally {await prisma.membership.update({where:{userId_workspaceId:{userId:member,workspaceId:a}},data:{role:'VIEWER'}});}
    await prisma.inspirationLibraryIdentity.create({data:{id,ownerId:other}});
    vi.stubEnv('INSPIRATION_SHARED_SETUP_OWNER_ID',owner);auth.user={id:owner,email:owner+'@example.invalid'};
    expect((await ownerInitialize(request({}),context(a))).status).toBe(409);
    expect((await prisma.inspirationLibraryIdentity.findUniqueOrThrow({where:{id}})).ownerId).toBe(other);
  });
  it('receives an explicit same-owner shared library while leaving defaults and foreign owners isolated',async()=>{
    vi.stubEnv('INSPIRATION_SHARED_LIBRARY_ID','');
    const explicit=new Request(origin+'/api/test?libraryId='+library.id,{method:'POST',headers:{'X-Novart-User':owner}});
    expect((await receive(explicit,context(a))).status).toBe(202);
    expect((await (await receiveStatus(explicit,context(b))).json()).sourceLibrary.id).toBe(library.id);
    expect((await (await receiveStatus(request(),context(a))).json()).sourceLibrary.id).toBe(a);
    expect((await resolveLibrary(a)).id).toBe(a);
    auth.user={id:other,email:other+'@example.invalid'};
    expect((await receive(explicit,context(foreign))).status).toBe(409);
    expect((await receiveStatus(explicit,context(foreign))).status).toBe(409);
    const switched=new Request(explicit.url,{method:'POST',headers:{'X-Novart-User':other}});
    expect((await receive(switched,context(foreign))).status).toBe(404);
    expect((await receiveStatus(switched,context(foreign))).status).toBe(404);
    expect(await prisma.inspirationLibraryTask.count({where:{inspirationLibraryId:library.id}})).toBe(1);
  });
  it('retains permanent recipient ownership after deleting library data and rejects identity updates',async()=>{
    await prisma.inspirationLibrary.delete({where:{id:library.id}});
    expect((await prisma.inspirationLibraryIdentity.findUniqueOrThrow({where:{id:library.id}})).ownerId).toBe(owner);
    auth.user={id:admin,email:admin+'@example.invalid'};
    expect((await initialize(request({libraryId:library.id,ownerId:other}))).status).toBe(409);
    expect((await initialize(request({libraryId:library.id,ownerId:owner}))).status).toBe(201);
    await expect(prisma.inspirationLibraryIdentity.update({where:{id:library.id},data:{ownerId:other}})).rejects.toThrow();
    expect((await resolveLibrary(a)).ownerId).toBe(owner);
  });
  it('preserves the recipient tombstone after user deletion without changing account deletion semantics',async()=>{
    const id=library.id+'-deleted',gone=library.id+'-gone-owner';extraIdentities.push(id);ids.push(gone);
    await prisma.user.create({data:{id:gone,email:gone+'@example.invalid',isActive:true}});vi.stubEnv('INSPIRATION_SHARED_LIBRARY_ID',id);auth.user={id:admin,email:admin+'@example.invalid'};
    expect((await initialize(request({libraryId:id,ownerId:gone}))).status).toBe(201);
    await prisma.user.delete({where:{id:gone}});
    expect(await prisma.inspirationLibrary.findUnique({where:{id}})).toBeNull();expect((await prisma.inspirationLibraryIdentity.findUniqueOrThrow({where:{id}})).ownerId).toBe(gone);
    expect((await initialize(request({libraryId:id,ownerId:other}))).status).toBe(409);expect((await initialize(request({libraryId:id,ownerId:gone}))).status).toBe(404);
  });
  it('resolves both company brands to one library and excludes other owners and private legacy packages',async()=>{
    expect((await resolveLibrary(a)).id).toBe(library.id);expect((await resolveLibrary(b)).id).toBe(library.id);expect((await resolveLibrary(foreign)).id).toBe(foreign);
    await expect(resolveLibrary(foreign,library.id)).rejects.toThrow('不可访问');await expect(resolveLibrary(b,a)).rejects.toThrow('不可访问');
    const f=pack();await installPackage(library,f.raw,f.files,keys);
    for(const ws of [a,b]){const list=await listCases(ws);expect(list.sourceLibrary).toEqual({id:library.id,kind:'SHARED'});expect(list.caseCount).toBe(1);expect(list.cases[0]!.libraryId).toBe(library.id);}
    expect((await listCases(foreign)).caseCount).toBe(0);expect(await prisma.inspirationImage.count({where:{libraryId:library.id}})).toBe(1);
    const legacy=pack({id:a,kind:'WORKSPACE',ownerId:owner,legacyWorkspaceId:a});
    await expect(installPackage(library,legacy.raw,legacy.files,keys)).rejects.toThrow('recipient');
    await expect(installPackage(a,f.raw,f.files,keys)).rejects.toThrow('recipient');
  });
  it('rejects a stale tab in a shared brand before spending the switched editor’s quota or queuing work',async()=>{
    const body={requestId:randomUUID(),question:'仅用于隔离校验的设计问题'};
    const oldQuestion=request(body),oldReceive=request();
    await prisma.membership.updateMany({where:{workspaceId:a,userId:member},data:{role:'EDITOR'}});
    try {
      auth.user={id:member,email:member+'@example.invalid'};
      expect((await ask(oldQuestion,context(a))).status).toBe(409);
      expect((await receive(oldReceive,context(a))).status).toBe(409);
      expect((await ask(new Request(origin+'/chat',{method:'POST',body:JSON.stringify(body)}),context(a))).status).toBe(409);
      expect(await prisma.inspirationChat.count({where:{workspaceId:a}})).toBe(0);
      expect(await prisma.inspirationLibraryTask.count({where:{workspaceId:a}})).toBe(0);
      const accepted=await ask(request(body),context(a));
      expect(accepted.status).toBe(202);
      const {id,conversationId,requestId}=await accepted.json();
      expect(requestId).toBe(body.requestId);
      const receiptURL=origin+'/chat?requestId='+body.requestId;
      const lookup=(workspace=a,actor=auth.user.id,href=receiptURL)=>chatHistory(
        new Request(href,{headers:{'X-Novart-User':actor}}),context(workspace));
      const found=await lookup();
      expect(found.status).toBe(200);
      expect(found.headers.get('cache-control')).toBe('no-store');
      expect(await found.json()).toEqual({requestId:body.requestId,id,conversationId});
      expect((await lookup(a,owner)).status).toBe(409);
      expect((await lookup(b)).status).toBe(404);
      expect((await lookup(a,member,receiptURL+'&conversationId='+conversationId)).status).toBe(400);
      expect((await lookup(a,member,receiptURL+'&requestId='+body.requestId)).status).toBe(400);
      expect((await lookup(a,member,origin+'/chat?requestId=wrong')).status).toBe(400);
      expect((await lookup(a,member,origin+'/chat?requestId='+randomUUID())).status).toBe(404);
      auth.user={id:owner,email:owner+'@example.invalid'};
      expect((await lookup()).status).toBe(404);
      auth.user={id:member,email:member+'@example.invalid'};
      expect(await prisma.inspirationChat.count({where:{workspaceId:a}})).toBe(1);
      expect(await prisma.inspirationLibraryTask.count({where:{workspaceId:a}})).toBe(1);
      const url=origin+'/chat?conversationId='+conversationId;
      expect((await chatHistory(new Request(url,{headers:{'X-Novart-User':owner}}),context(a))).status).toBe(409);
      expect((await (await chatHistory(new Request(url),context(a))).json()).items[0].id).toBe(id);
      const ctx={params:Promise.resolve({wsId:a,id})};
      expect((await chatOne(new Request(url,{headers:{'X-Novart-User':owner}}),ctx)).status).toBe(409);
      expect((await cancelChat(oldReceive,ctx)).status).toBe(409);
      expect(await prisma.inspirationChat.findUniqueOrThrow({where:{id}})).toMatchObject({userId:member,status:'PENDING'});
      expect((await cancelChat(request(),ctx)).status).toBe(200);
      expect(await prisma.inspirationChat.findUniqueOrThrow({where:{id}})).toMatchObject({userId:member,status:'FAILED'});
    } finally {
      await prisma.membership.updateMany({where:{workspaceId:a,userId:member},data:{role:'VIEWER'}});
    }
  });
  it('shares one durable reception job across brands while preserving member permissions and running actor identity',async()=>{
    const replies=await Promise.all([receive(request(),context(a)),receive(request(),context(b))]);expect(replies.map(r=>r.status)).toEqual([202,202]);
    const first=await replies[0]!.json(),second=await replies[1]!.json();expect(first.id).toBe(second.id);expect(await prisma.inspirationLibraryTask.count({where:{inspirationLibraryId:library.id}})).toBe(1);
    for(const ws of [a,b])expect((await (await receiveStatus(request(),context(ws))).json()).task.id).toBe(first.id);
    const before=await prisma.inspirationLibraryTask.update({where:{id:first.id},data:{status:'RUNNING'}});await receive(request(),context(a));const after=await prisma.inspirationLibraryTask.findUniqueOrThrow({where:{id:first.id}});expect(after.inputJson).toEqual(before.inputJson);expect(after.workspaceId).toBe(before.workspaceId);
    auth.user={id:member,email:member+'@example.invalid'};expect((await (await receiveStatus(request(),context(b))).json()).canReceive).toBe(false);expect((await receive(request(),context(b))).status).toBe(403);
    auth.user={id:other,email:other+'@example.invalid'};expect((await (await receiveStatus(request(),context(foreign))).json()).task).toBeNull();
  });
  it('validates every signed ancestor scope before downloading any image',async()=>{
    const parent=pack(library,{recipientId:'wrong-library',release:'parent'}),latest=pack(library,{release:'latest',sequence:2,kind:'delta',parent:'parent',caseId:'second'});
    const recipient={kind:'library',origin,library_id:library.id};const fetcher=vi.fn(async(url:string)=>{
      if(url.endsWith('/withdrawals/latest'))return Response.json({status:'empty',schema_version:2,recipient});
      if(url.endsWith('/latest'))return Response.json({status:'published',schema_version:2,recipient,release:{release_id:'latest',sequence:2,manifest_sha256:sha256(latest.raw)}});
      if(url.endsWith('/latest/manifest'))return new Response(new Uint8Array(latest.raw));
      if(url.endsWith('/parent/manifest'))return new Response(new Uint8Array(parent.raw));
      throw new Error('Unexpected image or body request');
    });vi.stubGlobal('fetch',fetcher);
    await expect(syncReplica(library,new AbortController().signal)).rejects.toThrow('recipient');expect(fetcher.mock.calls.some(([url])=>url.includes('/files/'))).toBe(false);expect(await prisma.inspirationImage.count({where:{libraryId:library.id}})).toBe(0);
  });
  it('rejects a case-level scope mismatch after metadata but before any images',async()=>{
    const f=pack(library,{recipientId:'wrong-library'}),recipient={kind:'library',origin,library_id:library.id};
    const {signature:_,key_id:__,...envelope}=f.manifest;const raw=Buffer.from(JSON.stringify(signed({...envelope,recipient})));
    const fetcher=vi.fn(async(url:string)=>{
      if(url.endsWith('/withdrawals/latest'))return Response.json({status:'empty',schema_version:2,recipient});
      if(url.endsWith('/latest'))return Response.json({status:'published',schema_version:2,recipient,release:{release_id:'r1',sequence:1,manifest_sha256:sha256(raw)}});
      if(url.endsWith('/manifest'))return new Response(new Uint8Array(raw));
      if(url.endsWith('/files/records.jsonl'))return new Response(new Uint8Array(f.files.get('records.jsonl')!));
      throw new Error('Unexpected image request');
    });vi.stubGlobal('fetch',fetcher);
    await expect(syncReplica(library,new AbortController().signal)).rejects.toThrow('recipient');expect(fetcher.mock.calls.some(([url])=>url.includes('/files/images/'))).toBe(false);
  });
  it('keeps shared image access brand-member gated and bookmarks project/user isolated',async()=>{
    const f=pack();await installPackage(library,f.raw,f.files,keys);
    const params=(wsId:string)=>({params:Promise.resolve({wsId,caseId:'common-case',imageId:'image'})});
    const read=new Request(origin+'/image?revision=1&libraryId='+library.id);
    auth.user={id:member,email:member+'@example.invalid'};expect((await imageRoute(read,params(b))).status).toBe(200);
    auth.user={id:other,email:other+'@example.invalid'};expect((await imageRoute(read,params(foreign))).status).toBe(404);
    auth.user={id:owner,email:owner+'@example.invalid'};const project=await prisma.project.create({data:{workspaceId:b,name:'合成项目'}});
    expect((await bookmark(request({libraryId:library.id,caseId:'common-case',revision:1,projectId:project.id}),context(a))).status).toBe(404);
    expect((await bookmark(request({libraryId:library.id,caseId:'common-case',revision:1,projectId:project.id}),context(b))).status).toBe(200);
    expect((await (await bookmarks(request(),context(a))).json()).items).toHaveLength(0);expect((await (await bookmarks(request(),context(b))).json()).items).toHaveLength(1);
    auth.user={id:member,email:member+'@example.invalid'};expect((await (await bookmarks(request(),context(b))).json()).items).toHaveLength(0);
  });
  it('pins old private chat evidence even when a shared case has the same identity and revision',async()=>{
    const privateScope={id:a,kind:'WORKSPACE' as const,ownerId:owner,legacyWorkspaceId:a};
    const old=pack(privateScope,{title:'原私有案例'}),shared=pack(library,{title:'公司共享案例'});await installPackage(privateScope,old.raw,old.files,keys);await installPackage(library,shared.raw,shared.files,keys);
    const chat=await createChat(a,owner,{libraryId:a,requestId:randomUUID(),question:'合成问题',caseIds:['common-case']});expect(chat.libraryId).toBe(a);
    await prisma.inspirationChat.update({where:{id:chat.id},data:{status:'SUCCEEDED',answer:'合成答案',citations:[{caseId:'common-case',revision:1}]}});
    const viewed=await getChat(a,owner,chat.id);expect(viewed.sourceLibrary?.id).toBe(a);expect(viewed.citations[0]!.title).toBe('原私有案例');
    await prisma.inspirationChat.update({where:{id:chat.id},data:{evidenceScope:[
      {caseId:'common-case',revision:1},{caseId:'removed-uncited-history',revision:2},
    ]}});
    const unavailable=await getChat(a,owner,chat.id);
    expect(unavailable.outcome).toBe('unavailable');
    expect(unavailable.citations).toHaveLength(0);
    expect(unavailable.answer).not.toContain('合成答案');
    await expect(createChat(a,owner,{libraryId:library.id,requestId:randomUUID(),question:'继续',conversationId:chat.conversationId,caseIds:['common-case']})).rejects.toThrow('绑定其他');
    expect((await listCases(a)).cases[0]!.title).toBe('公司共享案例');
  });
  it('rechecks receiver authority before commit and atomically rolls back staged database images',async()=>{
    const f=pack();let calls=0;
    await expect(installPackage(library,f.raw,f.files,keys,undefined,async()=>{if(++calls===2)throw new Error('Library receiver access changed');})).rejects.toThrow('access changed');
    expect(await prisma.inspirationImage.count({where:{libraryId:library.id}})).toBe(0);expect(await prisma.inspirationRecord.count({where:{libraryId:library.id}})).toBe(0);
    await expect(requireLibraryReceiver(library,a,member)).rejects.toThrow('access changed');await expect(requireLibraryReceiver(library,a,owner)).resolves.toBeUndefined();
    await prisma.user.update({where:{id:owner},data:{isActive:false}});await expect(requireLibraryReceiver(library,a,owner)).rejects.toThrow('access changed');await prisma.user.update({where:{id:owner},data:{isActive:true}});
  });
  it('requires the library recipient on signed withdrawals and removes shared cases for both brands',async()=>{
    const f=pack();await installPackage(library,f.raw,f.files,keys);const recipient={kind:'library',origin,library_id:library.id};
    const withdrawal={schema_version:2,recipient,sequence:1,created_at:'2026-11-02T00:00:00Z',case_ids:['common-case']};
    await expect(applyWithdrawal(library,Buffer.from(JSON.stringify(signed({...withdrawal,recipient:{...recipient,library_id:'wrong'}}))),keys)).rejects.toThrow('recipient');
    await applyWithdrawal(library,Buffer.from(JSON.stringify(signed(withdrawal))),keys);expect((await activeRecords(library)).records).toHaveLength(0);expect((await listCases(a)).caseCount).toBe(0);expect((await listCases(b)).caseCount).toBe(0);
  });
  it('backfills old images without new gains and deduplicates the same hash across company libraries',async()=>{
    const old=pack();await installPackage(library,old.raw,old.files,keys);
    await initializeDailyPolicy(owner);vi.stubEnv('INSPIRATION_DAILY_RECEIPTS_ENABLED','true');vi.stubEnv('INSPIRATION_RECEIPT_OWNER_ID',owner);
    const legacy=pack({id:a,kind:'WORKSPACE',ownerId:owner,legacyWorkspaceId:a});
    await installPackage({id:a,kind:'WORKSPACE',ownerId:owner,legacyWorkspaceId:a},legacy.raw,legacy.files,keys);
    expect(await prisma.inspirationImageReceipt.count({where:{ownerId:owner,receivedDay:null}})).toBe(1);
    expect(await prisma.inspirationImageReceipt.count({where:{ownerId:owner,receivedDay:chinaDay()}})).toBe(0);
  });
  it('rolls all image/record/release writes back at the cap and can accept the unchanged package on a later day',async()=>{
    await initializeDailyPolicy(owner);vi.stubEnv('INSPIRATION_DAILY_RECEIPTS_ENABLED','true');vi.stubEnv('INSPIRATION_RECEIPT_OWNER_ID',owner);
    // Isolated fixture receipts model an already full day; these never touch production data.
    await prisma.inspirationImageReceipt.createMany({data:Array.from({length:100},(_,i)=>({ownerId:owner,sha256:sha256(`isolated-existing-${i}`),receivedDay:chinaDay(),receivedAt:new Date()}))});
    const f=pack();await expect(installPackage(library,f.raw,f.files,keys)).rejects.toThrow('package_deferred');
    expect(await prisma.inspirationImage.count({where:{libraryId:library.id}})).toBe(0);
    expect(await prisma.inspirationRecord.count({where:{libraryId:library.id}})).toBe(0);
    expect(await prisma.inspirationRelease.count({where:{libraryId:library.id}})).toBe(0);
    await prisma.inspirationImageReceipt.updateMany({where:{ownerId:owner},data:{receivedDay:'2026-01-01',receivedAt:new Date('2026-01-01T00:00:00Z')}});
    await installPackage(library,f.raw,f.files,keys);await installPackage(library,f.raw,f.files,keys);
    expect(await prisma.inspirationImageReceipt.count({where:{ownerId:owner,receivedDay:chinaDay()}})).toBe(1);
    expect((await activeRecords(library)).records).toHaveLength(1);
    await prisma.inspirationImageReceipt.deleteMany({where:{ownerId:owner}});await prisma.inspirationDailyPolicy.deleteMany({where:{ownerId:owner}});
  });
  it('does not block another owner when only one company opts into daily receipts',async()=>{
    vi.stubEnv('INSPIRATION_DAILY_RECEIPTS_ENABLED','true');vi.stubEnv('INSPIRATION_RECEIPT_OWNER_ID',owner);
    const scope:LibraryScope={id:foreign,kind:'WORKSPACE',ownerId:other,legacyWorkspaceId:foreign},f=pack(scope);
    await installPackage(scope,f.raw,f.files,keys);
    expect((await activeRecords(scope)).records).toHaveLength(1);
    expect(await prisma.inspirationImageReceipt.count({where:{ownerId:other}})).toBe(0);
  });
  it('serializes two concurrent libraries against the same last daily slot',async()=>{
    await initializeDailyPolicy(owner);vi.stubEnv('INSPIRATION_DAILY_RECEIPTS_ENABLED','true');vi.stubEnv('INSPIRATION_RECEIPT_OWNER_ID',owner);
    await prisma.inspirationImageReceipt.createMany({data:Array.from({length:99},(_,i)=>({ownerId:owner,sha256:sha256(`isolated-race-${i}`),receivedDay:chinaDay(),receivedAt:new Date()}))});
    const shared=pack(),scope:LibraryScope={id:a,kind:'WORKSPACE',ownerId:owner,legacyWorkspaceId:a};
    const original=image;image=await sharp({create:{width:3,height:3,channels:3,background:'#dd2277'}}).png().toBuffer();
    const second=pack(scope);image=original;
    const results=await Promise.allSettled([installPackage(library,shared.raw,shared.files,keys),installPackage(scope,second.raw,second.files,keys)]);
    expect(results.filter(result=>result.status==='fulfilled')).toHaveLength(1);
    expect(results.filter(result=>result.status==='rejected')).toHaveLength(1);
    expect(await prisma.inspirationImageReceipt.count({where:{ownerId:owner,receivedDay:chinaDay()}})).toBe(100);
    expect(await prisma.inspirationImage.count({where:{libraryId:{in:[library.id,a]}}})).toBe(1);
  });
});
