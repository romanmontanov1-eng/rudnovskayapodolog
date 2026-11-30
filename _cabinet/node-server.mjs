import http from 'node:http';
import {isIP} from 'node:net';
import {pathToFileURL} from 'node:url';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import application from './worker.mjs';

export function loginLimiter({now=Date.now,maximumKeys=10000}={}) {
  const attempts=new Map();
  return {async limit({key}) {
    const time=now();
    for(const [ip,item] of attempts)if(item.until<=time)attempts.delete(ip);
    let item=attempts.get(key);
    if(!item){if(attempts.size>=maximumKeys)return {success:false};item={count:0,until:time+60000};attempts.set(key,item)}
    return {success:++item.count<=5};
  }};
}

export function productionEnvironment(source) {
  for(const name of ['ADMIN_PASSWORD','GITHUB_TOKEN','PUBLIC_ORIGIN'])if(!source[name])throw Error(`Missing ${name}`);
  const origin=new URL(source.PUBLIC_ORIGIN);
  if(origin.protocol!=='https:'||origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash)throw Error('PUBLIC_ORIGIN must be an HTTPS origin');
  if(source.TRUST_PROXY_HOPS&&!/^\d$/.test(source.TRUST_PROXY_HOPS))throw Error('TRUST_PROXY_HOPS must be 0–9');
  return {ADMIN_PASSWORD:source.ADMIN_PASSWORD,GITHUB_TOKEN:source.GITHUB_TOKEN,
    GITHUB_REPOSITORY:source.GITHUB_REPOSITORY||'romanmontanov1-eng/rudnovskayapodolog',
    GALLERY_BRANCH:source.GALLERY_BRANCH||'main',PUBLIC_ORIGIN:origin.origin,
    TRUST_PROXY_HOPS:Number(source.TRUST_PROXY_HOPS||0),IMAGE_PROXY:'same-origin',LOGIN_LIMITER:loginLimiter()};
}

export function clientAddress(req,hops=0) {
  const direct=req.socket.remoteAddress||'unknown';
  if(!hops)return direct;
  const chain=String(req.headers['x-forwarded-for']||'').split(',').map(s=>s.trim());
  if(chain.length<hops)return direct;
  const address=chain[chain.length-hops];
  return isIP(address)?address:direct;
}

export function createNodeServer(env,{app=application}={}) {
  const send=(res,status,message)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify({error:message}))};
  const server=http.createServer(async(req,res)=>{
    try {
      const url=new URL(req.url,env.PUBLIC_ORIGIN);
      if(url.origin!==env.PUBLIC_ORIGIN)return send(res,400,'Некорректный адрес.');
      if(req.method==='GET'&&url.pathname==='/healthz'){res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end('{"ok":true}');return}
      const maximum=url.pathname==='/api/login'?8192:3000000;
      const declared=req.headers['content-length'];
      if(declared&&(!/^\d+$/.test(declared)||Number(declared)>maximum))return send(res,413,'Слишком большой запрос.');
      // Bound chunked bodies as well; never trust Content-Length or client IP headers.
      let bytes=0;const chunks=[];
      for await(const chunk of req){bytes+=chunk.length;if(bytes>maximum){send(res,413,'Слишком большой запрос.');return}chunks.push(chunk)}
      const headers=new Headers();
      for(const [name,value] of Object.entries(req.headers))if(value!==undefined&&!['host','connection','transfer-encoding','content-length','cf-connecting-ip','x-forwarded-for','x-forwarded-host','x-forwarded-proto'].includes(name))headers.set(name,Array.isArray(value)?value.join(', '):value);
      headers.set('CF-Connecting-IP',clientAddress(req,env.TRUST_PROXY_HOPS));
      const result=await app.fetch(new Request(url,{method:req.method,headers,body:['GET','HEAD'].includes(req.method)?undefined:Buffer.concat(chunks)}),env);
      res.writeHead(result.status,Object.fromEntries(result.headers));
      if(req.method==='HEAD'||!result.body){res.end();return}
      await pipeline(Readable.fromWeb(result.body),res);
    }catch {
      if(!res.headersSent)send(res,502,'Не удалось выполнить запрос. Черновик сохранён — повторите действие.');
      else res.destroy();
    }
  });
  server.requestTimeout=150000;
  server.headersTimeout=15000;
  server.keepAliveTimeout=65000;
  return server;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try {
    const env=productionEnvironment(process.env);
    const port=Number(process.env.PORT||8080);
    if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid PORT');
    const server=createNodeServer(env);
    server.listen(port,'0.0.0.0',()=>console.info(JSON.stringify({event:'listening',port})));
    for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>{server.close(()=>process.exit(0));setTimeout(()=>process.exit(1),150000).unref()});
  }catch(error){console.error(JSON.stringify({event:'startup_failed',reason:error.message}));process.exitCode=1}
}
