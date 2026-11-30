const {webkit,devices}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

(async()=>{
 const {startStand}=await import('./publication-stand.mjs');
 const stand=await startStand();
 const browser=await webkit.launch();
 const reports=[];
 async function setup(){
  const context=await browser.newContext({...devices['iPhone 13']});
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(stand.origin);
  await page.getByLabel('Пароль',{exact:true}).fill('stand-only-password');
  await page.getByRole('button',{name:'Войти',exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('#home').hidden&&document.querySelector('#status').textContent==='');
  await page.locator('#add').click();
  await page.locator('#title').fill('ISOLATED_NETWORK_'+crypto.randomUUID().slice(0,8));
  for(const [side,file] of [['До','before.jpg'],['После','photo.png']]){
   await page.getByLabel('Выбрать фото '+side,{exact:true}).setInputFiles(path.join(__dirname,'fixtures',file));
   await page.waitForFunction(()=>!document.querySelector('#save').disabled&&document.querySelector('#status').textContent.includes('Фото подготовлено и сохранено'));
  }
  return {context,page,errors};
 }
 async function failFetch(page,both=false){
  await page.evaluate(both=>{
   const send=window.fetch;
   window.fetch=function(input,init){
    if(String(input).includes('/api/works')&&init?.method==='POST')throw new TypeError('INJECTED_FETCH_FAILURE');
    return send.call(window,input,init);
   };
   if(both){
    window.__xhrSend=XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send=function(){queueMicrotask(()=>this.onerror(new Event('error')))};
   }
  },both);
 }
 async function saved(page){await page.waitForSelector('#home:not([hidden])');}
 try{
  for(const mode of ['native fetch','failed fetch recovered by XHR','lost response recovered without duplicate']){
   const {context,page,errors}=await setup();
   const before=stand.state().commits;
   if(mode==='failed fetch recovered by XHR')await failFetch(page);
   if(mode==='lost response recovered without duplicate')stand.dropNext();
   await page.locator('#save').click();
   await saved(page);
   assert.equal(stand.state().commits,before+1);
   if(mode==='lost response recovered without duplicate'){
    const operations=stand.state().operations.slice(-2);
    assert.equal(operations[0].operation,operations[1].operation);
   }
   assert.deepEqual(errors,[]);
   reports.push({case:mode,commits:1,pairComplete:true});
   await context.close();
  }
  {
   const {context,page,errors}=await setup();
   const before=stand.state().commits;
   await failFetch(page,true);
   await page.locator('#save').click();
   await page.waitForFunction(()=>!document.querySelector('#save').disabled&&document.querySelector('#status').textContent.includes('Публикация не подтверждена'));
   assert.equal(stand.state().commits,before);
   assert.equal(await page.locator('#editor img').count(),2);
   const draft=await page.evaluate(()=>new Promise(resolve=>{
    const request=indexedDB.open('olga-works',1);
    request.onsuccess=()=>{const db=request.result;const read=db.transaction('works').objectStore('works').getAll();read.onsuccess=()=>{resolve(read.result.map(d=>({operation:d.operation,state:d.requestState})));db.close()}};
   }));
   assert.equal(draft[0].state,'unconfirmed');
   assert.match(await page.locator('#status').textContent(),/Код проверки: [a-f0-9-]{36}/);
   await page.evaluate(()=>XMLHttpRequest.prototype.send=window.__xhrSend);
   await page.locator('#save').click();
   await saved(page);
   assert.equal(stand.state().commits,before+1);
   assert.equal(stand.state().operations.at(-1).operation,draft[0].operation);
   assert.deepEqual(errors,[]);
   reports.push({case:'both transports fail, then retry same draft',firstCommits:0,retryCommits:1,sameOperation:true});
   await context.close();
  }
  console.log(JSON.stringify(reports,null,2));
  if(process.env.OLGA_REPORT)fs.writeFileSync(process.env.OLGA_REPORT,JSON.stringify(reports,null,2));
 }finally{await browser.close();await stand.close()}
})().catch(error=>{console.error(error.stack);process.exit(1)});
