import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { syncConfig } from '@/lib/inspiration/config';
import { readPublisherPath } from '@/lib/inspiration/publisher-fetch';
import { LIVE_LIBRARY } from '@/lib/inspiration/preview-libraries';
import { snapshotMessage } from '@/lib/inspiration/snapshot-tasks';
import { endpoint, previewEnvironment } from './helpers/live-inspiration';

const secret = vi.hoisted(() => vi.fn());
vi.mock('@/lib/sol-omni-methods-protocol', async original => {
  const protocol = await original<typeof import('@/lib/sol-omni-methods-protocol')>();
  return { ...protocol, OMNI_ORIGIN_HASH: protocol.omniDigest('https://omni.example.invalid') };
});
vi.mock('@/lib/sol-omni-reader', () => ({ readOmniSecret:secret, isCurrentOmniReader:()=>true }));
vi.mock('node:timers/promises',()=>({setTimeout:async()=>{}}));

const send=vi.fn();
const path='/snapshots/releases/synthetic/objects/'+'a'.repeat(64);
const get=(size:number, guard=async()=>{}, signal=new AbortController().signal)=>
  readPublisherPath(syncConfig('SHARED',LIVE_LIBRARY)!, LIVE_LIBRARY,path,size,signal,'object',guard);
function body(first?:Buffer) {
  let writer!: ReadableStreamDefaultController<Uint8Array>;
  const cancel=vi.fn();
  const stream=new ReadableStream<Uint8Array>({start(controller) {
    writer=controller;
    if(first) controller.enqueue(first);
  },cancel});
  return {writer,cancel,response:new Response(stream)};
}
beforeEach(()=>{
  vi.useFakeTimers();
  previewEnvironment('owner','ws');
  secret.mockReset().mockResolvedValue('synthetic');
  vi.stubGlobal('fetch',send.mockReset());
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();vi.unstubAllGlobals();});

describe('live receiver pinned bytes',()=>{
  it('accepts continuous progress beyond the old 15s deadline and pulses only while reading', async()=>{
    const chunk=Buffer.alloc(65536,3);
    const f=body(chunk), guard=vi.fn(async()=>{});
    send.mockResolvedValueOnce(f.response);
    const pending=get(chunk.length*4,guard);
    for(let n=0;n<3;n++){
      await vi.advanceTimersByTimeAsync(11000);
      f.writer.enqueue(chunk);
    }
    f.writer.close();
    await expect(pending).resolves.toEqual(Buffer.alloc(chunk.length*4,3));
    expect(guard).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each([206,200])('retries the same object after idle, handling a %s range reply',async status=>{
    const stalled=body(Buffer.from(status===200?'xx':'ab'));
    send.mockResolvedValueOnce(stalled.response).mockResolvedValueOnce(new Response(status===200?'abcd':'cd',{
      status, headers: status===206?{'Content-Range':'bytes 2-3/4'}:{},
    }));
    const pending=get(4);
    await vi.advanceTimersByTimeAsync(15001);
    expect((await pending).toString()).toBe('abcd');
    expect(stalled.cancel).toHaveBeenCalledOnce();
    expect(send).toHaveBeenNthCalledWith(2,endpoint+path,expect.objectContaining({
      headers:expect.objectContaining({Range:'bytes=2-','Accept-Encoding':'identity'}),redirect:'error',
    }));
  });
  it.each(['bytes 0-3/4','bytes 2-3/5','bytes 2-2/4','bytes 2-3/*',''])('rejects an inconsistent suffix %s',async value=>{
    send.mockResolvedValueOnce(new Response('ab')).mockResolvedValueOnce(new Response('cd',{
      status:206,headers:{'Content-Range':value},
    }));
    await expect(get(4)).rejects.toMatchObject({reason:'body',attempts:2});
    expect(send).toHaveBeenCalledTimes(2);
  });
  it.each([401,403,404,429])('does not retry denial or absence %s',async status=>{
    send.mockResolvedValueOnce(new Response('private details',{status}));
    await expect(get(4)).rejects.toMatchObject({reason:'http',attempts:1,status,message:'publisher_read_failed'});
    expect(send).toHaveBeenCalledOnce();
  });
  it('revocation prevents sending a second request and does not retain the previous key',async()=>{
    send.mockResolvedValueOnce(new Response('ab'));
    secret.mockResolvedValueOnce('synthetic').mockResolvedValueOnce(null);
    await expect(get(4)).rejects.toMatchObject({status:403});
    expect(send).toHaveBeenCalledOnce();
  });
  it('stops on a stale authorization even when its check throws a network-like error',async()=>{
    send.mockResolvedValueOnce(new Response('ab'));
    await expect(get(4, async()=>{throw new TypeError('claim lost');})).rejects.toThrow('claim lost');
    expect(send).toHaveBeenCalledOnce();
  });
  it('stops an in-flight transfer on cancellation without a retry', async()=>{
    const f=body(Buffer.from('a')), controller=new AbortController();
    send.mockResolvedValueOnce(f.response);
    const p=expect(get(2,async()=>{},controller.signal)).rejects.toMatchObject({name:'AbortError'});
    await vi.advanceTimersByTimeAsync(5);
    controller.abort();
    await p;
    expect(f.cancel).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
  });
  it('bounds a continually trickling stream across all attempts',async()=>{
    const f=body(Buffer.from('a'));
    send.mockResolvedValueOnce(f.response);
    const p=expect(get(10)).rejects.toMatchObject({reason:'timeout'});
    for(let n=0;n<3;n++){
      await vi.advanceTimersByTimeAsync(10000);
      f.writer.enqueue(Buffer.from('b'));
    }
    await vi.advanceTimersByTimeAsync(1100);
    await p;
    expect(send).toHaveBeenCalledOnce();
    expect(f.cancel).toHaveBeenCalledOnce();
  });
  it('checks the cap before opening a reader and rejects oversized data and unsolicited ranges',async()=>{
    await expect(get(20*1024*1024+1)).rejects.toMatchObject({reason:'body'});
    expect(send).not.toHaveBeenCalled();
    for (const response of [new Response('abcd'), new Response('abc',{status:206,headers:{'Content-Range':'bytes 0-2/3'}}),
      new Response('abc',{headers:{'Content-Encoding':'gzip'}}),new Response('abc',{headers:{'Content-Length':'7'}})]) {
      send.mockResolvedValueOnce(response);
      await expect(get(3)).rejects.toMatchObject({reason:'body',attempts:1});
    }
    expect(send).toHaveBeenCalledTimes(4);
  });
  it('exposes verified counters only for the bound library and hides internal text',()=>{
    const progress={parts:256,totalParts:256,images:9,totalImages:3730};
    const detail={phase:'DOWNLOADING',libraryId:'company',progress,error:'private'};
    expect(snapshotMessage(detail,'company')).toBe('已核对 9 / 3730 张图片，整批核验通过后更新灵感库。');
    expect(snapshotMessage(detail,'other')).toBeUndefined();
    expect(snapshotMessage({...detail,progress:{...progress,images:4000}},'company')).toBeUndefined();
    expect(snapshotMessage({...detail,progress:{...progress,parts:90}},'company')).toBeUndefined();
    expect(snapshotMessage({...detail,phase:'WAITING_CAPACITY',failureCode:'SNAPSHOT_CAPACITY',
      progress:{...progress,capacity:{required:2370592552,limit:2147483648}}},'company',true)).toContain('2261 MiB 暂存空间，当前上限 2048 MiB');
  });
});
