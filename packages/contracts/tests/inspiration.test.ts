import { describe, it, expect } from 'vitest';
import { InspirationChatInput, InspirationBookmarkInput, InspirationChatState, InspirationReceiveStatus } from '../src/inspiration';
const requestId='c78bfd95-d837-47de-a13c-aae41b32ea3f';
describe('inspiration input contracts',()=>{
  it('accepts anonymous counts for completed receipts and rejects hidden content or invalid resets',()=>{
    const stamp='2026-11-03T00:00:00Z';
    const receipt={source:'publisher',fromReleaseId:null,toReleaseId:'current',added:5,updated:0,removed:0,unchanged:0,newImages:null,initializedImages:null};
    const chatQuota={userLimit:5,userRemaining:1,tenantLimit:10,tenantRemaining:3,resetAt:stamp};
    const task={id:'test',status:'SUCCEEDED',error:null,createdAt:stamp,updatedAt:stamp,expiresAt:null,receipt};
    const status={source:'publisher',enabled:true,configured:true,mode:'manual',canReceive:true,task,chatQuota};
    expect(InspirationReceiveStatus.parse(status)).toEqual(status);
    expect(InspirationReceiveStatus.safeParse({...status,task:{...task,receipt:{...receipt,body:'private'}}}).success).toBe(false);
    expect(InspirationReceiveStatus.safeParse({...status,chatQuota:{...chatQuota,resetAt:'tomorrow'}}).success).toBe(false);
    const chat={id:'test',conversationId:'test',status:'SUCCEEDED',outcome:'no_match',question:'test',answer:'test',citations:[],error:null,createdAt:stamp};
    expect(InspirationChatState.parse(chat).outcome).toBe('no_match');
    expect(InspirationChatState.safeParse({...chat,outcome:'success'}).success).toBe(false);
  });
  it('requires durable request identity and trims user question',()=>{expect(InspirationChatInput.parse({requestId,question:' 包装案例 '})).toEqual({requestId,question:'包装案例'});expect(InspirationChatInput.safeParse({question:'问题'}).success).toBe(false);});
  it('rejects explicit null and path identities',()=>{for(const input of [{requestId,question:'问题',caseIds:null},{requestId,question:'问题',conversationId:null},{requestId,question:'问题',caseIds:['../x']}])expect(InspirationChatInput.safeParse(input).success).toBe(false);});
  it('requires saved revision and rejects null project',()=>{expect(InspirationBookmarkInput.safeParse({caseId:'a',revision:0}).success).toBe(false);expect(InspirationBookmarkInput.safeParse({caseId:'a',revision:1,projectId:null}).success).toBe(false);expect(InspirationBookmarkInput.parse({caseId:'a',revision:1,note:' 借鉴 '})).toEqual({caseId:'a',revision:1,note:'借鉴'});});
});
