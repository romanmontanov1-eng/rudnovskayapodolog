import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {request as httpRequest} from 'node:http';
import {createNodeServer,productionEnvironment,clientAddress,loginLimiter} from '../node-server.mjs';
import cabinet,{trustedRequest,config as cabinetConfig} from '../netlify-functions/cabinet.mjs';
import login,{config as loginConfig} from '../netlify-functions/login.mjs';
import {createServer} from '../server.mjs';

test('production requires HTTPS configuration and secrets without printing them',()=>{
  const source={PUBLIC_ORIGIN:'https://cabinet.test',ADMIN_PASSWORD:'stand-only',GITHUB_TOKEN:'stand-only'};
  assert.equal(productionEnvironment(source).IMAGE_PROXY,'same-origin');
  assert.throws(()=>productionEnvironment({...source,GITHUB_TOKEN:''}),/Missing GITHUB_TOKEN/);
  for(const origin of ['http://cabinet.test','https://cabinet.test/path','https://user:pass@cabinet.test'])assert.throws(()=>productionEnvironment({...source,PUBLIC_ORIGIN:origin}),/HTTPS origin/);
  assert.throws(()=>productionEnvironment({...source,TRUST_PROXY_HOPS:'NaN'}));
});

test('proxy IP cannot be forged by leftmost forwarded header or Cloudflare header',()=>{
  const req={socket:{remoteAddress:'127.0.0.1'},headers:{'x-forwarded-for':'1.1.1.1, 2.2.2.2','cf-connecting-ip':'3.3.3.3'}};
  assert.equal(clientAddress(req,0),'127.0.0.1');
  assert.equal(clientAddress(req,1),'2.2.2.2');
  const trusted=trustedRequest(new Request('https://cabinet.test/api/login',{headers:{'CF-Connecting-IP':'spoofed'}}),{ip:'4.4.4.4'});
  assert.equal(trusted.headers.get('CF-Connecting-IP'),'4.4.4.4');
});

test('login limit remains five per minute per IP, bounded memory and expiry',async()=>{
  let time=0;const limiter=loginLimiter({now:()=>time,maximumKeys:2});
  for(let i=0;i<5;i++)assert.equal((await limiter.limit({key:'a'})).success,true);
  assert.equal((await limiter.limit({key:'a'})).success,false);
  assert.equal((await limiter.limit({key:'b'})).success,true);
  assert.equal((await limiter.limit({key:'c'})).success,false);
  time=60000;assert.equal((await limiter.limit({key:'a'})).success,true);
});

test('Netlify login is rate limited at platform and has no direct function bypass',async()=>{
  assert.equal(loginConfig.path,'/api/login');assert.equal(loginConfig.rateLimit.windowLimit,5);
  assert.deepEqual(loginConfig.rateLimit.aggregateBy,['ip','domain']);assert.ok(!cabinetConfig.path.includes('/api/login'));assert.ok(cabinetConfig.path.includes('/api/works'));
  assert.equal((await cabinet(new Request('https://cabinet.test/api/login'),{})).status,404);
  assert.equal((await login(new Request('https://cabinet.test/.netlify/functions/login'),{})).status,404);
  assert.equal((await cabinet(new Request('https://cabinet.test/.netlify/functions/cabinet'),{})).status,404);
});

test('production HTTP adapter preserves binary uploads, cookies, origin and bounds chunked input',async()=>{
  let received;
  const env=productionEnvironment({PUBLIC_ORIGIN:'https://cabinet.test',ADMIN_PASSWORD:'stand-only',GITHUB_TOKEN:'stand-only'});
  const server=createNodeServer(env,{app:{async fetch(req){received={url:req.url,headers:req.headers,bytes:new Uint8Array(await req.arrayBuffer())};return new Response('ok',{headers:{'Set-Cookie':'test=value; HttpOnly; Secure; SameSite=Strict'}})}}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const port=server.address().port;
  const send=(path,body,headers={})=>new Promise((resolve,reject)=>{
    const request=httpRequest({host:'127.0.0.1',port,path,method:'POST',headers},response=>{response.resume();response.on('end',()=>resolve(response))});
    request.on('error',reject);request.end(body);
  });
  try{
    const bytes=Buffer.from([0,255,128,13,10,254]);
    const result=await send('/api/works',bytes,{Origin:env.PUBLIC_ORIGIN,Cookie:'session=ok','CF-Connecting-IP':'spoofed','Content-Type':'application/octet-stream'});
    assert.equal(result.statusCode,200);assert.match(result.headers['set-cookie'][0],/Secure/);
    assert.deepEqual(received.bytes,new Uint8Array(bytes));assert.equal(received.url,'https://cabinet.test/api/works');
    assert.equal(received.headers.get('Origin'),env.PUBLIC_ORIGIN);assert.equal(received.headers.get('Cookie'),'session=ok');
    assert.notEqual(received.headers.get('CF-Connecting-IP'),'spoofed');
    assert.equal((await send('/api/login',Buffer.alloc(8193),{'Transfer-Encoding':'chunked'})).statusCode,413);
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
});

test('same-origin image proxy authenticates, rejects arbitrary URLs and fetches only immutable GitHub images',async()=>{
  let calls=[];const sha='a'.repeat(40);
  const env={ADMIN_PASSWORD:'stand-only',GITHUB_TOKEN:'stand-only',IMAGE_PROXY:'same-origin',LOGIN_LIMITER:loginLimiter()};
  const app=createServer({}, {repository:()=>({read:async()=>({head:sha,catalog:{works:[]}})}),fetcher:async(url)=>{calls.push(url);return new Response('<svg/>')}});
  const url=`https://cabinet.test/api/images/${sha}/assets/images/works/case-1-before.svg`;
  assert.equal((await app.fetch(new Request(url),env)).status,401);assert.equal(calls.length,0);
  const response=await app.fetch(new Request('https://cabinet.test/api/login',{method:'POST',headers:{Origin:'https://cabinet.test','Content-Type':'application/json'},body:JSON.stringify({password:env.ADMIN_PASSWORD})}),env);
  const headers={Cookie:response.headers.get('set-cookie').split(';')[0]};
  const image=await app.fetch(new Request(url,{headers}),env);
  assert.equal(image.status,200);assert.equal(image.headers.get('Content-Type'),'image/svg+xml');assert.match(image.headers.get('Content-Security-Policy'),/sandbox/);
  assert.deepEqual(calls,[`https://raw.githubusercontent.com/romanmontanov1-eng/rudnovskayapodolog/${sha}/assets/images/works/case-1-before.svg`]);
  assert.equal((await app.fetch(new Request('https://cabinet.test/api/images/https://evil.test/a.jpg',{headers}),env)).status,404);
  assert.equal(calls.length,1);
  const works=await (await app.fetch(new Request('https://cabinet.test/api/works',{headers}),env)).json();assert.equal(works.imageBase,`/api/images/${sha}/`);
});
