import {Readable} from 'node:stream';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {PublisherReadError,readPublisher,readPublisherPath} from '../src/lib/inspiration/publisher-fetch';
import {syncConfig,syncConfigured,type PublisherConnection} from '../src/lib/inspiration/config';
const url='https://publisher.invalid/private-path',token='private-token';
const {getObjectStream,getEffectiveStorage}=vi.hoisted(()=>({getObjectStream:vi.fn(),getEffectiveStorage:vi.fn()}));
vi.mock('../src/lib/s3',()=>({getObjectStream}));
vi.mock('../src/lib/settings',()=>({getEffectiveStorage}));
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();getObjectStream.mockReset();getEffectiveStorage.mockReset();});
describe('bounded publisher reads',()=>{
  it('recovers a transient read using the same URL and authorization',async()=>{
    const fetch=vi.fn().mockRejectedValueOnce(new TypeError('private-network-data')).mockResolvedValueOnce(new Response('ok'));
    vi.stubGlobal('fetch',fetch);
    expect((await readPublisher(url,token,20,new AbortController().signal,'part')).toString()).toBe('ok');
    expect(fetch).toHaveBeenCalledTimes(2);expect(fetch.mock.calls[0]![0]).toBe(fetch.mock.calls[1]![0]);
    expect(fetch.mock.calls[1]![1].headers.Authorization).toBe(`Bearer ${token}`);
  });
  it('caps transient HTTP failures and exposes only safe fields',async()=>{
    const fetch=vi.fn().mockImplementation(()=>Promise.resolve(new Response('private-body',{status:503})));vi.stubGlobal('fetch',fetch);
    const error=await readPublisher(url,token,100,new AbortController().signal,'withdrawals').catch(e=>e);
    expect(error).toBeInstanceOf(PublisherReadError);expect(error).toMatchObject({phase:'withdrawals',reason:'http',attempts:3,status:503});
    expect(fetch).toHaveBeenCalledTimes(3);expect(JSON.stringify(error)).not.toContain('private');
  });
  it.each([401,403,404,429])('does not retry HTTP %s',async status=>{
    const fetch=vi.fn().mockResolvedValue(new Response('',{status}));vi.stubGlobal('fetch',fetch);
    await expect(readPublisher(url,token,20,new AbortController().signal,'part')).rejects.toMatchObject({status,attempts:1});expect(fetch).toHaveBeenCalledOnce();
  });
  it('rejects an oversized body without retry',async()=>{
    const fetch=vi.fn().mockResolvedValue(new Response('oversized'));vi.stubGlobal('fetch',fetch);
    await expect(readPublisher(url,token,2,new AbortController().signal,'object')).rejects.toMatchObject({reason:'body',attempts:1});expect(fetch).toHaveBeenCalledOnce();
  });
  it('aborts before requests and while backing off',async()=>{
    const controller=new AbortController();const fetch=vi.fn().mockImplementation(()=>{controller.abort();throw new TypeError('private');});vi.stubGlobal('fetch',fetch);
    await expect(readPublisher(url,token,20,controller.signal,'part')).rejects.toMatchObject({name:'AbortError'});expect(fetch).toHaveBeenCalledOnce();
    await expect(readPublisher(url,token,20,controller.signal,'part')).rejects.toMatchObject({name:'AbortError'});expect(fetch).toHaveBeenCalledOnce();
  });
});

describe('private storage publication reads',()=>{
  const storage={endpoint:'http://minio:9000',bucket:'approved-test-feed',region:'us-east-1',
    accessKey:'synthetic-reader-id',secretKey:'synthetic-reader-secret',forcePathStyle:true};
  const connection:PublisherConnection={transport:'storage',libraryId:'test-library',storage,keys:{}};
  const signal=()=>new AbortController().signal;

  it('requires an isolated, explicitly selected V3 library and preserves the separate workspace feed',()=>{
    vi.stubEnv('INSPIRATION_SHARED_PUBLISHER_TRANSPORT','storage');
    vi.stubEnv('INSPIRATION_SHARED_LIBRARY_ID','test-library');
    vi.stubEnv('INSPIRATION_RECEIVER_ORIGIN','https://preview.invalid');
    vi.stubEnv('INSPIRATION_SNAPSHOT_V3_ENABLED','true');
    vi.stubEnv('INSPIRATION_TRUSTED_KEYS_JSON','{"trusted-test-key":"public key"}');
    vi.stubEnv('INSPIRATION_SHARED_PUBLISHER_URL','');
    vi.stubEnv('INSPIRATION_SHARED_PUBLISHER_STORAGE_CONFIG',JSON.stringify(storage));
    vi.stubEnv('NOVART_DATA_SCOPE','');
    expect(syncConfigured('SHARED','test-library')).toBe(false);
    vi.stubEnv('NOVART_DATA_SCOPE','novart_preview_test_scope');
    expect(syncConfig('SHARED','test-library')).toMatchObject({transport:'storage',libraryId:'test-library'});
    expect(syncConfig('SHARED','another-library')).toBeNull();
    vi.stubEnv('INSPIRATION_SHARED_PUBLISHER_STORAGE_CONFIG',JSON.stringify({...storage,endpoint:'http://public.example.invalid:9000'}));
    expect(()=>syncConfig('SHARED','test-library')).toThrow(/^Invalid publisher storage settings$/);
    vi.stubEnv('INSPIRATION_SHARED_PUBLISHER_STORAGE_CONFIG','');
    expect(syncConfigured('SHARED','test-library')).toBe(false);
    vi.stubEnv('INSPIRATION_SHARED_PUBLISHER_STORAGE_CONFIG',JSON.stringify(storage));
    vi.stubEnv('INSPIRATION_PUBLISHER_URL',url);
    vi.stubEnv('INSPIRATION_READ_TOKEN',token);
    expect(syncConfig('WORKSPACE','workspace')).toMatchObject({transport:'http',baseUrl:url,token});
    vi.stubEnv('INSPIRATION_SHARED_PUBLISHER_URL',url);
    expect(syncConfigured('SHARED','test-library')).toBe(false);
    expect(getObjectStream).not.toHaveBeenCalled();
  });

  it('reads the fixed library prefix and rejects other libraries and non V3 keys before contacting storage',async()=>{
    getObjectStream.mockResolvedValueOnce({body:Readable.from([Buffer.from('data')]),contentLength:4});
    const request=vi.fn();
    vi.stubGlobal('fetch',request);
    expect((await readPublisherPath(connection,'test-library','/withdrawals/latest',4,signal(),'withdrawals')).toString()).toBe('data');
    expect(getObjectStream).toHaveBeenCalledWith('inspiration-publisher/test-library/withdrawals/latest',expect.any(AbortSignal),storage);
    await expect(readPublisherPath(connection,'other-library','/withdrawals/latest',4,signal(),'withdrawals')).rejects.toMatchObject({status:404});
    await expect(readPublisherPath(connection,'test-library','/snapshots/releases/../manifest',4,signal(),'manifest')).rejects.toMatchObject({status:404});
    expect(getObjectStream).toHaveBeenCalledOnce();
    expect(request).not.toHaveBeenCalled();
  });

  it.each([7,undefined])('closes a body that exceeds the byte limit with declared length %s',async contentLength=>{
    const body=Readable.from([Buffer.from('bytes')]);
    getObjectStream.mockResolvedValueOnce({body,contentLength});
    await expect(readPublisherPath(connection,'test-library','/snapshots/latest',4,signal(),'discovery')).rejects.toMatchObject({reason:'body'});
    expect(body.destroyed).toBe(true);
    expect(getObjectStream).toHaveBeenCalledOnce();
  });

  it('closes a private response when its sync attempt loses authorization to continue',async()=>{
    const controller=new AbortController();
    const body=new Readable({read(){controller.abort();}});
    getObjectStream.mockResolvedValueOnce({body});
    await expect(readPublisherPath(connection,'test-library','/snapshots/latest',8,controller.signal,'discovery')).rejects.toMatchObject({name:'AbortError'});
    expect(body.destroyed).toBe(true);
  });
});

it('reads only the pinned first archive from the isolated preview application storage',async()=>{
  const manifestSha256='a'.repeat(64);
  const libraryId='df-2-sol-open-design-201';
  for(const [key,value] of Object.entries({
    VITE_GIT_BRANCH:'df-2-sol',NOVART_DATA_SCOPE:'novart_preview_df_2_sol',
    INSPIRATION_ENABLED:'true',INSPIRATION_SNAPSHOT_V3_ENABLED:'true',
    INSPIRATION_CONTENT_SYNC_MODE:'manual',INSPIRATION_SHARED_PUBLISHER_TRANSPORT:'preview-archive',
    INSPIRATION_SHARED_LIBRARY_ID:libraryId,INSPIRATION_SHARED_SETUP_LIBRARY_ID:libraryId,
    SOL_PILOT_USER_ID:'pilot',INSPIRATION_SHARED_SETUP_OWNER_ID:'pilot',
    INSPIRATION_RECEIVER_ORIGIN:'https://df-2-sol-brandai-platform.geole.me',
    INSPIRATION_SHARED_PUBLISHER_URL:'',INSPIRATION_SHARED_PUBLISHER_STORAGE_CONFIG:'',
    INSPIRATION_TRUSTED_KEYS_JSON:'{"fixture":"fixture public key"}',
    INSPIRATION_PREVIEW_ARCHIVE_MANIFEST_SHA256:manifestSha256,
    INSPIRATION_PREVIEW_ARCHIVE_PLAN_SHA256:'b'.repeat(64),
  }))vi.stubEnv(key,value);
  const connection=syncConfig('SHARED',libraryId)!;
  expect(connection).toMatchObject({transport:'preview-archive',archive:{manifestSha256}});
  expect(syncConfig('SHARED','another-library')).toBeNull();
  const signal=AbortSignal.timeout(5000);
  await expect(readPublisherPath(connection,libraryId,'/snapshots/releases/unapproved/manifest',8,signal,'manifest'))
    .rejects.toMatchObject({status:404});
  expect(getEffectiveStorage).not.toHaveBeenCalled();

  const storage={configured:true,endpoint:'https://storage.example',bucket:'application-assets'};
  getEffectiveStorage.mockResolvedValue(storage);
  getObjectStream.mockResolvedValueOnce({body:Readable.from([Buffer.from('signed')]),contentLength:6});
  const path=`/snapshots/releases/${libraryId}/manifest`;
  await expect(readPublisherPath(connection,libraryId,path,8,signal,'manifest')).resolves.toEqual(Buffer.from('signed'));
  expect(getObjectStream).toHaveBeenCalledWith(
    `inspiration-preview-bootstrap/${libraryId}/${manifestSha256}${path}`,expect.any(AbortSignal),
    {...storage,bucket:`df-2-sol-archive-${manifestSha256.slice(0,20)}`});
  getEffectiveStorage.mockResolvedValue({...storage,endpoint:'http://8.8.8.8:9000'});
  await expect(readPublisherPath(connection,libraryId,path,8,signal,'manifest')).rejects.toBeInstanceOf(PublisherReadError);
  getEffectiveStorage.mockResolvedValue({configured:false});
  await expect(readPublisherPath(connection,libraryId,path,8,signal,'manifest')).rejects.toBeInstanceOf(PublisherReadError);
  expect(getObjectStream).toHaveBeenCalledOnce();
  vi.stubEnv('VITE_GIT_BRANCH','main');
  expect(syncConfigured('SHARED',libraryId)).toBe(false);
  vi.stubEnv('VITE_GIT_BRANCH','df-2-sol');
  vi.stubEnv('INSPIRATION_SHARED_SETUP_OWNER_ID','another-owner');
  expect(syncConfigured('SHARED',libraryId)).toBe(false);
});
