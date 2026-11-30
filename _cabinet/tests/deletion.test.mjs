import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {deleteWork,saveWork,createServer,GitRepository} from '../server.mjs';
import {CATALOG} from '../gallery.mjs';
import {requestJSON} from '../api-client.mjs';
import deleteHandler,{config} from '../netlify-functions/delete-work.mjs';
const read=path=>readFile(new URL('../../'+path,import.meta.url),'utf8');
const seed={head:'a'.repeat(40),tree:'initial',catalog:JSON.parse(await read(CATALOG)),index:await read('index.html'),works:await read('works.html')};
class Stand{
 constructor(){this.state=structuredClone(seed);this.commits=0;this.files=new Map();this.removals=[]}
 async read(){return structuredClone(this.state)}
 async commit(state,files){
  if(this.conflict){this.conflict=false;this.state.catalog.works[1].title='Concurrent change';const error=Error();error.status=409;throw error}
  this.commits++;for(const f of files){if(f.remove){this.removals.push(f.path);this.files.delete(f.path)}else this.files.set(f.path,f.text||f.bytes)}
  this.state={...state,head:String(this.commits),catalog:JSON.parse(this.files.get(CATALOG)),index:this.files.get('index.html'),works:this.files.get('works.html')};
  if(this.loseResponse){this.loseResponse=false;throw Error('Isolated lost response')}
  return this.state.head;
 }
}
const input=(work=seed.catalog.works[0])=>({id:work.id,revision:work.revision,operation:crypto.randomUUID()});

test('delete removes one card from catalog and both pages, deletes unshared current photos and preserves all other works',async()=>{
 const repo=new Stand(),work=repo.state.catalog.works[0],args=input(work),others=structuredClone(repo.state.catalog.works.slice(1));
 const result=await deleteWork(repo,args);assert.equal(result.deleted,true);assert.equal(repo.commits,1);
 assert.deepEqual(repo.state.catalog.works,others);assert.equal(repo.state.catalog.deleted[0].id,work.id);
 for(const html of [repo.state.index,repo.state.works])assert.ok(!html.includes(`data-work-id="${work.id}"`));
 assert.deepEqual(repo.removals.sort(),[work.before,work.after].sort());
});
test('hidden works can be deleted; photos still used by another work are preserved',async()=>{
 const repo=new Stand(),work=repo.state.catalog.works[0];repo.state.catalog.works[1].after=work.before;work.visible=false;
 await deleteWork(repo,input(work));assert.ok(!repo.removals.includes(work.before));assert.ok(repo.removals.includes(work.after));
 assert.equal(repo.state.catalog.works[0].after,work.before);
});
test('lost commit response replays deletion once and stale publications cannot resurrect the work',async()=>{
 const repo=new Stand(),work=structuredClone(repo.state.catalog.works[0]),args=input(work);repo.loseResponse=true;
 await assert.rejects(deleteWork(repo,args));const result=await deleteWork(repo,args);
 assert.equal(result.replayed,true);assert.equal(repo.commits,1);
 await assert.rejects(deleteWork(repo,{...args,operation:crypto.randomUUID()}),error=>error.status===409);
 await assert.rejects(saveWork(repo,{id:work.id,operation:crypto.randomUUID(),revision:0,title:'Old draft',visible:true,beforeRef:work.before,afterRef:work.after}),error=>error.code==='WORK_DELETED');
 assert.equal(repo.commits,1);
});
test('deletion rejects stale revisions, invalid IDs and missing work; unrelated concurrent edits survive a retry',async()=>{
 const repo=new Stand(),args=input();
 await assert.rejects(deleteWork(repo,{...args,revision:99}),error=>error.code==='DELETE_CONFLICT');
 await assert.rejects(deleteWork(repo,{...args,id:'../index.html'}),error=>error.status===422);
 await assert.rejects(deleteWork(repo,{...args,id:crypto.randomUUID()}),error=>error.status===404);
 assert.equal(repo.commits,0);repo.conflict=true;await deleteWork(repo,args);assert.equal(repo.state.catalog.works[0].title,'Concurrent change');
 assert.equal(repo.commits,1);
});
test('Git tree deletions use sha:null, never upload an empty blob',async()=>{
 const calls=[];const repo=new GitRepository({GITHUB_TOKEN:'stand-only',GALLERY_BRANCH:'test'},async(url,init)=>{calls.push({url,body:JSON.parse(init.body)});return Response.json({sha:'s'})},{logger(){}});
 await repo.commit({head:'before',tree:'base'},[{path:'assets/images/pairs/owned/photo.jpg',remove:true}]);
 assert.ok(!calls.some(c=>c.url.endsWith('/git/blobs')));
 assert.equal(calls.find(c=>c.url.endsWith('/git/trees')).body.tree[0].sha,null);
 assert.equal(calls.at(-1).body.force,false);
});

async function authenticated(){
 const repo=new Stand(),env={ADMIN_PASSWORD:'stand-only',GITHUB_TOKEN:'stand-only',LOGIN_LIMITER:{limit:async()=>({success:true})}},base='https://cabinet.test';
 const app=createServer({}, {repository:()=>repo,fetcher:async()=>new Response(repo.state.works)});
 const login=await app.fetch(new Request(base+'/api/login',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({password:env.ADMIN_PASSWORD})}),env);
 const headers={Origin:base,'Content-Type':'application/json',Cookie:login.headers.get('set-cookie').split(';')[0]};
 const send=(body,extra={})=>app.fetch(new Request(base+'/api/works/delete',{method:'POST',headers:{...headers,...extra},body:typeof body==='string'?body:JSON.stringify(body)}),env);
 return {repo,app,env,headers,send,base};
}
test('HTTP deletion checks login, CSRF, JSON and body size; site remains pending while deleted HTML is still live',async()=>{
 const {repo,app,env,headers,send,base}=await authenticated(),args=input();
 assert.equal((await send(args,{Cookie:''})).status,401);assert.equal((await send(args,{Origin:'https://evil.test'})).status,403);
 assert.equal((await send(args,{'Content-Type':'text/plain'})).status,415);assert.equal((await send('{broken')).status,400);
 assert.equal((await send(' '.repeat(8193))).status,413);assert.equal(repo.commits,0);
 const result=await send(args);assert.equal(result.status,200);assert.equal((await result.json()).deleted,true);
 assert.equal((await send(args)).status,200);assert.equal(repo.commits,1);
 const data=await (await app.fetch(new Request(base+'/api/works',{headers}),env)).json();assert.ok(data.deletedIds.includes(args.id));
 const old=createServer({}, {repository:()=>repo,fetcher:async()=>new Response(seed.works)});
 const status=await (await old.fetch(new Request(base+'/api/site-status',{headers}),env)).json();assert.equal(status.state,'pending');
 const fresh=await (await app.fetch(new Request(base+'/api/site-status',{headers}),env)).json();assert.equal(fresh.state,'live');
});
test('deletion has a bounded rate limit and dedicated Netlify route without direct-function bypass',async()=>{
 const {send,repo}=await authenticated();for(let i=0;i<20;i++)assert.equal((await send({})).status,422);
 const limited=await send({});assert.equal(limited.status,429);assert.equal(limited.headers.get('Retry-After'),'60');assert.equal(repo.commits,0);
 assert.equal(config.path,'/api/works/delete');assert.equal(config.rateLimit.windowLimit,20);
 assert.equal((await deleteHandler(new Request('https://cabinet.test/.netlify/functions/delete-work'),{})).status,404);
});
test('deletion transport failure is unconfirmed and exact operation survives XHR fallback',async()=>{
 const body=JSON.stringify(input()),calls=[];
 const xhrFactory=()=>({open(){},setRequestHeader(){},getResponseHeader(){return 'application/json'},send(value){calls.push(value);this.status=200;this.responseText='{"deleted":true}';this.onload()}});
 const result=await requestJSON('/api/works/delete',{method:'POST',headers:{'Content-Type':'application/json'},body},{fetcher:async()=>{throw TypeError('Isolated network failure')},xhrFactory});
 assert.equal(result.deleted,true);assert.deepEqual(calls,[body]);
 await assert.rejects(requestJSON('/api/works/delete',{method:'POST',body},{fetcher:async()=>{throw TypeError('Isolated network failure')},xhrFactory:null}),error=>error.unknown===true&&error.code==='NETWORK');
});
