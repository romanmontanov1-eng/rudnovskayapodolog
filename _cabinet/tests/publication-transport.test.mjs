import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {requestJSON} from '../api-client.mjs';
import {createServer} from '../server.mjs';

function xhrFactory(handler, calls) {
 return () => ({
  headers:{}, status:0, responseText:'',
  open(method,path,async){Object.assign(this,{method,path,async})},
  setRequestHeader(name,value){this.headers[name]=value},
  getResponseHeader(name){return this.responseHeaders?.get(name)||null},
  send(body){
   calls.push({xhr:this,body});
   Promise.resolve().then(async()=>{
    const response=await handler(this,body);
    if(response==='network'){this.onerror();return}
    if(response==='timeout'){this.ontimeout();return}
    this.status=response.status;
    this.responseHeaders=response.headers;
    this.responseText=await response.text();
    this.onload();
   });
  },
 });
}

test('a failed photo fetch retries the same bytes using credentialed XHR',async()=>{
 const body=new Uint8Array(2800000);
 body[0]=255;body[body.length-1]=217;
 const calls=[],transports=[];
 let firstHeaders;
 const data=await requestJSON('/api/works',{
  method:'POST',body,headers:{'Content-Type':'multipart/form-data; boundary=test'},
  onTransport:name=>transports.push(name),
 },{
  fetcher:async(path,options)=>{firstHeaders=options.headers;assert.equal(options.onTransport,undefined);throw TypeError('fetch failed')},
  xhrFactory:xhrFactory(async(xhr,sent)=>{
   assert.equal(sent,body);
   assert.equal(xhr.withCredentials,true);
   assert.equal(xhr.method,'POST');
   assert.equal(xhr.async,true);
   assert.ok(xhr.timeout>0&&xhr.timeout<=120000);
   assert.equal(xhr.headers['X-Upload-Attempt'],firstHeaders['X-Upload-Attempt']);
   return Response.json({ok:true});
  },calls),
 });
 assert.deepEqual(data,{ok:true});
 assert.equal(calls.length,1);
 assert.deepEqual(transports,['xhr']);
});

test('HTTP errors, local setup failures and ordinary GETs never use fallback',async()=>{
 let fallbacks=0;
 const fallback=()=>{fallbacks++;throw Error('Unexpected fallback')};
 await assert.rejects(requestJSON('/api/works',{method:'POST'},{
  fetcher:async()=>Response.json({error:'login',code:'SESSION_REQUIRED'},{status:401}),xhrFactory:fallback,
 }),error=>error.status===401);
 await assert.rejects(requestJSON('/api/works',{method:'POST',onDispatch(){throw Error('setup')}},{
  fetcher:async()=>{throw Error('must not send')},xhrFactory:fallback,
 }),error=>error.code==='REQUEST_SETUP');
 await assert.rejects(requestJSON('/api/works',{}, {
  fetcher:async()=>{throw TypeError('network')},xhrFactory:fallback,
 }),error=>error.code==='NETWORK'&&!error.unknown);
 assert.equal(fallbacks,0);
});

test('failed fallback retains an unknown outcome and a safe correlation code',async()=>{
 for(const failure of ['network','timeout']){
  const calls=[];
  await assert.rejects(requestJSON('/api/works',{method:'POST'}, {
   fetcher:async()=>{throw TypeError('PRIVATE_EXCEPTION')},
   xhrFactory:xhrFactory(async()=>failure,calls),
  }),error=>error.code===(failure==='timeout'?'TIMEOUT':'NETWORK')&&error.unknown
   &&error.transport==='xhr'&&error.requestDispatched&&!error.responseReceived
   &&/^[a-f0-9-]{36}$/.test(error.attemptId)&&error.message.includes(error.attemptId)
   &&!error.message.includes('PRIVATE_EXCEPTION'));
  assert.equal(calls.length,1);
 }
});

test('lost response after a real server commit is recovered without a second commit',async()=>{
 const read=path=>readFile(new URL('../../'+path,import.meta.url),'utf8');
 let state={head:'zero',tree:'tree',catalog:JSON.parse(await read('assets/data/works.json')),
  index:await read('index.html'),works:await read('works.html')};
 let commits=0;
 const repo={read:async()=>structuredClone(state),commit:async(next,files)=>{
  const texts=Object.fromEntries(files.filter(f=>f.text).map(f=>[f.path,f.text]));
  state={...next,head:String(++commits),catalog:JSON.parse(texts['assets/data/works.json']),
   index:texts['index.html'],works:texts['works.html']};
  return state.head;
 }};
 const logs=[];
 const server=createServer({}, {repository:()=>repo,publicationLogger:event=>logs.push(event)});
 const env={ADMIN_PASSWORD:'stand-password',GITHUB_TOKEN:'stand-token',LOGIN_LIMITER:{limit:async()=>({success:true})}};
 const login=await server.fetch(new Request('https://stand.test/api/login',{
  method:'POST',headers:{Origin:'https://stand.test','Content-Type':'application/json'},
  body:JSON.stringify({password:env.ADMIN_PASSWORD}),
 }),env);
 const cookie=login.headers.get('set-cookie').split(';')[0];
 const form=new FormData();
 const operation=crypto.randomUUID(),id=crypto.randomUUID();
 for(const [name,value]of Object.entries({id,operation,revision:'0',title:'PRIVATE_TITLE_CANARY',visible:'true'}))form.set(name,value);
 for(const side of ['before','after']){
  const bytes=await readFile(new URL('./fixtures/'+side+'.jpg',import.meta.url));
  form.set(side,new Blob([bytes],{type:'image/jpeg'}),side+'.jpg');
 }
 const prepared=new Request('https://stand.test/api/works',{method:'POST',body:form});
 const body=new Uint8Array(await prepared.arrayBuffer());
 const headers={'Content-Type':prepared.headers.get('Content-Type')};
 const send=(extra,bytes)=>server.fetch(new Request('https://stand.test/api/works',{
  method:'POST',headers:{...extra,Cookie:cookie,Origin:'https://stand.test'},body:bytes,
 }),env);
 const calls=[];
 const saved=await requestJSON('/api/works',{method:'POST',headers,body},{
  fetcher:async(path,options)=>{const response=await send(options.headers,options.body);assert.equal(response.status,200);throw TypeError('lost reply')},
  xhrFactory:xhrFactory((xhr,bytes)=>send(xhr.headers,bytes),calls),
 });
 assert.equal(saved.replayed,true);
 assert.equal(saved.work.id,id);
 assert.equal(saved.work.revision,1);
 assert.equal(commits,1);
 assert.equal(state.catalog.works.filter(w=>w.id===id).length,1);
 assert.equal(state.catalog.works.find(w=>w.id===id).operations[0].id,operation);
 assert.deepEqual(logs.map(event=>event.stage),['received','body-read','committed','received','body-read','committed']);
 assert.ok(logs.every(event=>event.attemptId===calls[0].xhr.headers['X-Upload-Attempt']));
 assert.ok(!JSON.stringify(logs).includes('PRIVATE_TITLE_CANARY'));
 assert.ok(!JSON.stringify(logs).includes(env.ADMIN_PASSWORD));
 assert.ok(!JSON.stringify(logs).includes(env.GITHUB_TOKEN));
});
