import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InspirationCaseCard } from '@brandai/contracts';
const mocks=vi.hoisted(()=>({find:vi.fn(),update:vi.fn(),history:vi.fn(),taskUpdate:vi.fn(),list:vi.fn(),settings:vi.fn(),lock:vi.fn(),commit:vi.fn()}));
const tx={inspirationChat:{updateMany:mocks.commit}};
vi.mock('@brandai/db',()=>({Prisma:{},prisma:{$transaction:(fn:(db:typeof tx)=>unknown)=>fn(tx),inspirationChat:{findUnique:mocks.find,updateMany:mocks.update,findMany:mocks.history},inspirationLibraryTask:{updateMany:mocks.taskUpdate}}}));
vi.mock('../src/lib/api',()=>({ApiException:class extends Error{}}));
vi.mock('../src/lib/inspiration/service',async original=>({...await original<typeof import('../src/lib/inspiration/service')>(),currentCases:mocks.list,NO_MATCH_ANSWER:'没有可用案例'}));
vi.mock('../src/lib/settings',()=>({getEffectiveAiSettings:mocks.settings}));
vi.mock('../src/lib/studio-copywriting-provider',()=>({copywritingConfig:()=>({}),copywritingEndpoint:()=>''}));
vi.mock('../src/lib/inspiration/access',()=>({requireActiveEditor:async()=>{},requireCurrentEvidence:async()=>{}}));
vi.mock('../src/lib/inspiration/selected-images',()=>({loadSelectedImages:async()=>[]}));
vi.mock('../src/lib/inspiration/retrieval',()=>({retrieveInspirationCases:async()=>[]}));
vi.mock('../src/lib/inspiration/replica',()=>({syncReplica:vi.fn(),syncWithdrawals:vi.fn(),lockWorkspace:mocks.lock}));
import { runInspirationChat } from '../src/lib/inspiration/worker';

const currentCard=(caseId:string,taxonomyStatus:'reviewed'|'legacy',analysisAllowed=true):InspirationCaseCard=>({libraryId:'library-fixed',caseId,revision:1,title:'隔离案例',summary:'审核中文说明',brandOrTeam:'测试',analysisAllowed,taxonomyStatus,
  tags:taxonomyStatus==='legacy'?{industry:[],medium:[],task:[]}:{industry:['culture'],medium:['poster']},images:[],sources:[],
  claims:[{claimId:'claim-1',kind:'visual_observation',text:'图上可见字体层级',sourceIds:[],imageIds:[]}]});
const cards=[currentCard('legacy','legacy'),currentCard('reviewed','reviewed'),currentCard('denied','reviewed',false)];
const turn=(id:string,answer:string,citations:Array<{caseId:string;revision:number}>)=>({id,question:`历史问题 ${id}`,answer,citations});
const storedHistory=[
  turn('legacy-turn','旧默认值导致的 digital 数字界面判断',[{caseId:'legacy',revision:1}]),
  turn('no-match','没有可用案例',[]),
  turn('mixed-turn','旧默认值 other 与普通案例的混合回答',[{caseId:'legacy',revision:1},{caseId:'reviewed',revision:1}]),
  turn('changed-turn','已过期的案例回答',[{caseId:'reviewed',revision:2}]),
  turn('denied-turn','已无分析权限的回答',[{caseId:'denied',revision:1}]),
  turn('reviewed-turn','可复用的已审核字体层级讨论',[{caseId:'reviewed',revision:1}]),
];
type Job={libraryId:string;id:string;workspaceId:string;userId:string;status:string;question:string;selectedImages:Array<{caseId:string;revision:number;imageId:string}>;caseIds:string[];expiresAt:Date;createdAt:Date;conversationId:string};
type ModelPayload={question:string;history:Array<{question:string;answer:string|null}>;cases:Array<{caseId:string;tags:Record<string,string[]>}>};
let job:Job, payload:ModelPayload, fetcher:ReturnType<typeof vi.fn>;
beforeEach(()=>{
  vi.clearAllMocks();vi.stubEnv('INSPIRATION_CHAT_PROVIDER','');
  job={libraryId:'library-fixed',id:'job',workspaceId:'ws',userId:'user',status:'PENDING',question:'分析这个案例',selectedImages:[],caseIds:['reviewed'],expiresAt:new Date(Date.now()+60000),createdAt:new Date(),conversationId:'conversation'};
  mocks.find.mockImplementation(async()=>({...job}));mocks.update.mockImplementation(async({where,data})=>{expect(where.id).toBe('job');Object.assign(job,data);return{count:1};});
  mocks.commit.mockImplementation(mocks.update);
  mocks.history.mockImplementation(async()=>structuredClone(storedHistory));mocks.taskUpdate.mockResolvedValue({count:1});mocks.list.mockImplementation(async()=>({cases:structuredClone(cards)}));
  mocks.settings.mockResolvedValue({vlm:{provider:'openai',model:'isolated-test',apiKey:'synthetic-key',baseUrl:'https://example.invalid/v1'}});
  // Actual worker and provider serialization; the network call is intercepted.
  fetcher=vi.fn(async(_url:string,init:RequestInit)=>{
    const request=JSON.parse(String(init.body));payload=JSON.parse(request.messages[1].content);
    const answer={sections:[{text:'依据当前证据重新分析',caseId:payload.cases[0]!.caseId,claimIds:['claim-1']}],limitations:'仅隔离测试'};
    return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(answer)}}]}));
  });vi.stubGlobal('fetch',fetcher);
});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});

const ref=(caseId:string)=>({caseId,revision:1});
function setupDependencies(){
  job.selectedImages=[{...ref('image-only'),imageId:'sample'}];
  const prior={...turn('prior','有依赖的历史结论',[ref('prior-cited')]),evidenceScope:[ref('prior-cited'),ref('inherited')]};
  const all=['reviewed','image-only','prior-cited','inherited'].map(id=>currentCard(id,'reviewed'));
  mocks.history.mockResolvedValue([prior]);
  mocks.list.mockImplementation(async(_ws,_library,ids:string[])=>({cases:all.filter(c=>ids.includes(c.caseId))}));
  return all;
}
describe('chat dependencies across model calls and withdrawals',()=>{
  it('commits only identifiers including uncited images and inherited dependencies under the library lock',async()=>{
    const all=setupDependencies();await runInspirationChat('job');
    expect(payload.history).toHaveLength(1);expect(fetcher).toHaveBeenCalledOnce();
    expect(mocks.lock).toHaveBeenCalledWith(tx,'library-fixed');
    expect(mocks.list).toHaveBeenLastCalledWith('ws','library-fixed',all.map(c=>c.caseId),undefined,tx);
    expect(mocks.list.mock.invocationCallOrder.at(-1)!).toBeGreaterThan(mocks.lock.mock.invocationCallOrder[0]!);
    expect(mocks.commit.mock.invocationCallOrder[0]!).toBeGreaterThan(mocks.list.mock.invocationCallOrder.at(-1)!);
    expect(job).toMatchObject({status:'SUCCEEDED',citations:[ref('reviewed')]});
    expect(mocks.commit.mock.calls[0]![0].data.evidenceScope).toEqual(all.map(c=>ref(c.caseId)));
  });
  it.each(['image-only','inherited'])('rejects withdrawal of uncited %s before commit without replay',async(id)=>{
    const all=setupDependencies();
    mocks.lock.mockImplementationOnce(async()=>{all.splice(all.findIndex(c=>c.caseId===id),1);});
    await runInspirationChat('job');await runInspirationChat('job');
    expect(fetcher).toHaveBeenCalledOnce();expect(mocks.commit).not.toHaveBeenCalled();
    expect(job).toMatchObject({status:'FAILED',error:'引用内容已更新，请重新提问。'});
    expect(job).not.toHaveProperty('answer');
  });
  it('omits an invalid inherited history turn and rejects ordinal access to it',async()=>{
    const all=setupDependencies();all.pop();await runInspirationChat('job');
    expect(payload.history).toEqual([]);expect(job).toMatchObject({status:'SUCCEEDED',evidenceScope:[ref('reviewed'),ref('image-only')]});
    Object.assign(job,{status:'PENDING',caseIds:[],selectedImages:[],question:'继续第一个'});
    await runInspirationChat('job');expect(job.status).toBe('FAILED');expect(fetcher).toHaveBeenCalledOnce();
  });
  it('blocks a changed image revision before dispatch',async()=>{
    const all=setupDependencies();all[1]!.revision=2;
    await runInspirationChat('job');expect(job.status).toBe('FAILED');expect(fetcher).not.toHaveBeenCalled();
  });
  it.each(['image-only','inherited'])('stops before fetch if %s is withdrawn while provider settings load',async id=>{
    const all=setupDependencies();
    mocks.settings.mockImplementationOnce(async()=>{
      all.splice(all.findIndex(c=>c.caseId===id),1);
      return {vlm:{provider:'openai',model:'isolated-test',apiKey:'synthetic-key',baseUrl:'https://example.invalid/v1'}};
    });
    await runInspirationChat(job.id);
    expect(fetcher).not.toHaveBeenCalled();
    expect(job).toMatchObject({status:'FAILED',error:'引用内容已更新，请重新提问。'});
    expect(mocks.commit).not.toHaveBeenCalled();
  });
  it('does not submit a cancelled task during provider setup, even before the polling timer ticks',async()=>{
    mocks.settings.mockImplementationOnce(async()=>{
      job.status='CANCELLED';
      return {vlm:{provider:'openai',model:'isolated-test',apiKey:'synthetic-key',baseUrl:'https://example.invalid/v1'}};
    });
    await runInspirationChat(job.id);
    expect(fetcher).not.toHaveBeenCalled();
    expect(mocks.commit).not.toHaveBeenCalled();
  });
  it('presents explicit cases in the chosen order even when storage returns a different order',async()=>{
    setupDependencies();job.caseIds=['image-only','reviewed'];
    await runInspirationChat(job.id);
    expect(payload.cases.map(c=>c.caseId)).toEqual(job.caseIds);
    expect(job).toMatchObject({status:'SUCCEEDED',citations:[ref('image-only')]});
  });
  it('retains the selected image on ordinal follow-ups without sending image bytes again',async()=>{
    job.caseIds=[];job.question='继续第一个';
    const item=currentCard('reviewed','reviewed');
    item.images=[{imageId:'first',url:'/first'},{imageId:'second',url:'/second'}];
    item.claims[0]!.imageIds=['second'];
    item.claims.push({...item.claims[0]!,imageIds:['first'],claimId:'other',text:'未选图片的描述'});
    mocks.list.mockResolvedValue({cases:[item]});
    const earlier=turn('previous','选图讨论',[ref('reviewed')]);
    mocks.history.mockResolvedValue([{...earlier,libraryId:job.libraryId,selectedImages:[{...ref('reviewed'),libraryId:job.libraryId,imageId:'second'}]},
      turn('broad','整案讨论含未选图',[ref('reviewed')])]);
    await runInspirationChat(job.id);
    expect(job).toMatchObject({status:'SUCCEEDED',citations:[{...ref('reviewed'),imageIds:['second']}]});
    expect(JSON.stringify(payload)).not.toContain('未选图片的描述');
    expect(payload.history.map(h=>h.answer)).toEqual(['选图讨论']);
    expect(JSON.stringify(payload)).not.toContain('base64');
  });
  it('drops whole turns when transitive history would exceed the bounded scope',async()=>{
    const all=setupDependencies(),refs=Array.from({length:56},(_,i)=>ref('older-'+i));
    mocks.history.mockResolvedValue([{...turn('older','过长历史',[refs[0]!]),evidenceScope:refs}]);
    all.push(...refs.map(r=>currentCard(r.caseId,'reviewed')));
    await runInspirationChat('job');expect(payload.history).toEqual([]);
    expect(job).toMatchObject({status:'SUCCEEDED',evidenceScope:[ref('reviewed'),ref('image-only')]});
  });
});

describe('legacy answers never reenter outbound model history',()=>{
  it('records no match without sending the question to the answer model or replaying',async()=>{
    job.caseIds=[];job.question='查找无匹配关键字';
    await runInspirationChat('job');await runInspirationChat('job');
    expect(job).toMatchObject({status:'SUCCEEDED',answer:'没有可用案例',citations:[]});
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('omits legacy and mixed rounds, retains valid history and leaves persisted UI history untouched',async()=>{
    const before=JSON.stringify(storedHistory);await runInspirationChat('job');
    expect(job.status).toBe('SUCCEEDED');expect(fetcher).toHaveBeenCalledOnce();
    expect(payload.history).toEqual([{question:'历史问题 reviewed-turn',answer:'可复用的已审核字体层级讨论'}]);
    expect(JSON.stringify(payload)).not.toMatch(/digital|other|数字界面|已过期的案例回答|已无分析权限/);
    expect(JSON.stringify(storedHistory)).toBe(before);
    expect(mocks.history).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({workspaceId:'ws',userId:'user',conversationId:'conversation'})}));
    expect(mocks.update.mock.calls.every(([input])=>input.where.id==='job')).toBe(true);expect(mocks.list.mock.calls.every(args=>args[0]==='ws'&&args[1]==='library-fixed')).toBe(true);
  });
  it('keeps ordinal references usable while sending only current cleaned evidence, not the old answer',async()=>{
    job.caseIds=[];job.question='比较第一个案例的字体';await runInspirationChat('job');
    expect(job.status).toBe('SUCCEEDED');expect(fetcher).toHaveBeenCalledOnce();
    expect(payload.cases.map(c=>c.caseId)).toEqual(['legacy']);
    expect(payload.cases[0]!.tags).toEqual({industry:[],medium:[],task:[]});
    expect(payload.history).toEqual([{question:'历史问题 reviewed-turn',answer:'可复用的已审核字体层级讨论'}]);
    expect(JSON.stringify(payload)).not.toMatch(/digital|other|数字界面/);
  });
});
