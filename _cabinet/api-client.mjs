export class ApiError extends Error {
 constructor(message,{path,status=0,code='NETWORK',requestId=null,unknown=false,stage=null,requestDispatched=false,responseReceived=false,attemptId=null,transport='fetch'}={}){super(message);Object.assign(this,{path,status,code,requestId,unknown,stage,requestDispatched,responseReceived,attemptId,transport})}
}
function xhrRequest(path,options,timeoutMs,xhrFactory){
 return new Promise((resolve,reject)=>{
  const xhr=xhrFactory();
  xhr.open(options.method||'GET',path,true);
  xhr.withCredentials=true;
  xhr.timeout=timeoutMs;
  for(const [name,value] of Object.entries(options.headers))xhr.setRequestHeader(name,value);
  xhr.onload=()=>{
   try{
    if(!xhr.status)throw Error('XHR_NETWORK');
    const headers=new Headers();
    for(const name of ['Content-Type','X-Request-ID','CF-Ray']){
     const value=xhr.getResponseHeader(name);if(value)headers.set(name,value);
    }
    resolve(new Response(xhr.responseText,{status:xhr.status,headers}));
   }catch(error){reject(error)}
  };
  xhr.onerror=()=>reject(Error('XHR_NETWORK'));
  xhr.onabort=()=>reject(Error('XHR_ABORT'));
  xhr.ontimeout=()=>reject(Object.assign(Error('XHR_TIMEOUT'),{code:'XHR_TIMEOUT'}));
  // Reuse the exact prepared byte array, including the original operation ID.
  xhr.send(options.body);
 });
}
export async function requestJSON(path,options={}, {fetcher=(...args)=>globalThis.fetch(...args),timeoutMs,xhrFactory=typeof globalThis.XMLHttpRequest==='function'?()=>new globalThis.XMLHttpRequest():null}={}) {
 const mutation=['/api/works','/api/works/delete'].includes(path)&&options.method==='POST';
 const {onDispatch,onResponse,onTransport,...requestOptions}=options;
 // Publication includes the photo upload and the atomic GitHub commit.
 const deadline=timeoutMs??(mutation?120000:30000);
 const started=Date.now();
 const attemptId=mutation?globalThis.crypto?.randomUUID?.():null;
 const headers={Accept:'application/json',...options.headers,...(attemptId?{'X-Upload-Attempt':attemptId}:{})};
 const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),deadline);
 let response,text,invoked=false,transport='fetch';
 try {
  onDispatch?.();invoked=true;
  response=await fetcher(path,{...requestOptions,credentials:'same-origin',cache:'no-store',headers,signal:controller.signal});
  onResponse?.(response.status);
  text=await response.text();
 } catch(error) {
  if(!invoked)throw new ApiError('Не удалось подготовить отправку запроса.',{path,code:'REQUEST_SETUP',stage:'request-setup',requestDispatched:false,responseReceived:false,unknown:false});
  let recovered=false;
  const remaining=deadline-(Date.now()-started);
  if(mutation&&!response&&!controller.signal.aborted&&remaining>0&&xhrFactory){
   clearTimeout(timer);
   transport='xhr';
   try{
    onTransport?.('xhr');
    response=await xhrRequest(path,{...requestOptions,headers},remaining,xhrFactory);
    onResponse?.(response.status);
    text=await response.text();
    recovered=true;
   }catch(fallbackError){error=fallbackError}
  }
  if(!recovered){
   const timedOut=controller.signal.aborted||error?.code==='XHR_TIMEOUT';
   const timeoutMessage=mutation?(path==='/api/works/delete'?'Не удалось получить подтверждение удаления за '+Math.round(deadline/1000)+' секунд.':'Не удалось получить подтверждение за '+Math.round(deadline/1000)+' секунд. Отправка фото или сохранение заняли слишком много времени.'):'Сервер не ответил вовремя. Проверьте соединение и повторите действие.';
   const diagnostic=attemptId?' Код проверки: '+attemptId+'.':'';
   throw new ApiError((timedOut?timeoutMessage:`Передача запроса прервалась (${path}, NETWORK).`)+diagnostic,{path,status:response?.status||0,code:timedOut?'TIMEOUT':'NETWORK',unknown:mutation,stage:response?'response-read':'dispatch',requestDispatched:true,responseReceived:Boolean(response),attemptId,transport});
  }
 } finally {clearTimeout(timer)}
 const meta={path,stage:'response',requestDispatched:true,responseReceived:true,status:response.status,requestId:response.headers.get('X-Request-ID')||response.headers.get('CF-Ray'),unknown:mutation&&response.status>=500,attemptId,transport};
 const type=response.headers.get('Content-Type')||'';
 const diagnostic=meta.requestId?` Код проверки: ${meta.requestId}.`:'';
 if(!/\bapplication\/(?:[\w.-]+\+)?json\b/i.test(type))throw new ApiError(`Сервер вернул ответ другого формата (HTTP ${response.status}). Повторите позже.${diagnostic}`,{...meta,code:'NON_JSON',unknown:mutation&&(response.ok||response.status>=500)});
 let data;
 try{data=JSON.parse(text.replace(/^\uFEFF/,''));if(!data||typeof data!=='object'||Array.isArray(data))throw Error()}catch{throw new ApiError(`Не удалось прочитать JSON сервера (HTTP ${response.status}). Повторите позже.${diagnostic}`,{...meta,code:'INVALID_JSON',unknown:mutation&&(response.ok||response.status>=500)})}
 if(!response.ok)throw new ApiError(typeof data.error==='string'?data.error:`Сервер отклонил запрос (HTTP ${response.status}).`,{...meta,code:typeof data.code==='string'?data.code:'HTTP'});
 return data;
}
