const {webkit,devices}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

(async()=>{
 const {startStand}=await import('./publication-stand.mjs');
 const browser=await webkit.launch(),reports=[];
 async function setup(){
  const stand=await startStand(),context=await browser.newContext({...devices['iPhone 13']}),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(stand.origin);await page.getByLabel('Пароль',{exact:true}).fill('stand-only-password');await page.getByRole('button',{name:'Войти',exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('#home').hidden&&document.querySelector('#status').textContent==='');
  return {stand,context,page,errors,async close(){await context.close();await stand.close()}};
 }
 const open=async(page,id)=>{await page.locator(`article[data-work-id="${id}"]`).getByRole('button',{name:'Открыть работу',exact:true}).click();await page.locator('#delete-work').waitFor({state:'visible'})};
 async function remove(page){page.once('dialog',d=>d.accept());await page.locator('#delete-work').click();await page.waitForSelector('#home:not([hidden])')}
 try{
  for(const mode of ['cancel then delete visible work','delete hidden work','lost delete response replays once']){
   const s=await setup();try{
    const before=s.stand.state(),work=mode==='delete hidden work'?before.catalog.works.find(w=>!w.visible):before.catalog.works.find(w=>w.visible);
    assert.ok(work);await open(s.page,work.id);
    if(mode==='cancel then delete visible work'){
     s.page.once('dialog',d=>d.dismiss());await s.page.locator('#delete-work').click();assert.equal(s.stand.state().commits,0);assert.ok(s.stand.state().catalog.works.some(w=>w.id===work.id));
    }
    if(mode==='lost delete response replays once')s.stand.dropNext();
    await remove(s.page);assert.equal(s.stand.state().commits,1);assert.ok(!s.stand.state().catalog.works.some(w=>w.id===work.id));
    assert.equal(s.stand.state().catalog.works.length,before.catalog.works.length-1);
    assert.equal(await s.page.locator(`article[data-work-id="${work.id}"]`).count(),0);
    const html=await(await s.page.request.get(s.stand.origin+'/stand/works.html')).text();assert.ok(!html.includes(`data-work-id="${work.id}"`));
    assert.deepEqual(s.errors,[]);reports.push({case:mode,commits:1,otherWorksPreserved:true});
   }finally{await s.close()}
  }
  {
   const s=await setup();try{
    await s.page.locator('#add').click();await s.page.locator('#title').fill('Локальный черновик для удаления');await s.page.locator('#draft').click();
    await s.page.waitForFunction(()=>document.querySelector('#status').textContent.includes('Черновик сохранён на устройстве'));
    assert.equal(await s.page.locator('#delete-work').textContent(),'Удалить черновик');await s.context.setOffline(true);await remove(s.page);
    assert.equal(s.stand.state().commits,0);await s.context.setOffline(false);await s.page.reload();await s.page.waitForSelector('#home:not([hidden])');
    assert.equal(await s.page.getByRole('heading',{name:'Локальный черновик для удаления',exact:true}).count(),0);assert.deepEqual(s.errors,[]);
    reports.push({case:'delete local draft offline',commits:0,removedFromDevice:true});
   }finally{await s.close()}
  }
  {
   const s=await setup();try{
    const work=s.stand.state().catalog.works[0];await open(s.page,work.id);await s.page.route('**/api/works/delete',route=>route.abort());
    s.page.once('dialog',d=>d.accept());await s.page.locator('#delete-work').click();await s.page.waitForFunction(()=>document.querySelector('#status').textContent.includes('Удаление не подтверждено')&&!document.querySelector('#delete-work').disabled);
    assert.equal(s.stand.state().commits,0);assert.equal(await s.page.locator('#save').isDisabled(),true);
    await s.page.reload();await s.page.waitForSelector('#home:not([hidden])');await open(s.page,work.id);
    assert.equal(await s.page.locator('#delete-work').textContent(),'Повторить удаление');await s.page.unroute('**/api/works/delete');await remove(s.page);
    assert.equal(s.stand.state().commits,1);assert.deepEqual(s.errors,[]);reports.push({case:'failed deletion survives reload and retries',commits:1,operationPreserved:true});
   }finally{await s.close()}
  }
  const output=process.env.OLGA_REPORT||path.join(__dirname,'reports/deletion-webkit.json');fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify(reports,null,2));console.log(JSON.stringify(reports,null,2));
 }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
