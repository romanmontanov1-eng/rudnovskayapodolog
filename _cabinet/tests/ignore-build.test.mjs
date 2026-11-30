import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

test('Netlify skips only gallery changes; code, unknown refs and manual deploys build',async()=>{
  const cwd=await mkdtemp(join(tmpdir(),'olga-ignore-'));
  const script=fileURLToPath(new URL('../ignore-build.cjs',import.meta.url));
  const git=(...args)=>{const r=spawnSync('git',args,{cwd,encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim()};
  const commit=()=>{git('add','.');git('-c','user.name=Isolated test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','commit','-qm','fixture');return git('rev-parse','HEAD')};
  const run=(before,after)=>spawnSync(process.execPath,[script],{cwd,env:{...process.env,CACHED_COMMIT_REF:before,COMMIT_REF:after}}).status;
  try{
    git('init','-q');await mkdir(join(cwd,'_cabinet'));await writeFile(join(cwd,'_cabinet/server.mjs'),'original');const initial=commit();
    await mkdir(join(cwd,'assets'));await writeFile(join(cwd,'assets/works.json'),'gallery');await writeFile(join(cwd,'index.html'),'gallery');const gallery=commit();
    assert.equal(run(initial,gallery),0);
    await writeFile(join(cwd,'_cabinet/server.mjs'),'changed');const code=commit();assert.equal(run(gallery,code),1);
    await writeFile(join(cwd,'netlify.toml'),'configuration');const config=commit();assert.equal(run(code,config),1);
    assert.equal(run('',config),1);assert.equal(run(config,config),1);assert.equal(run('f'.repeat(40),config),1);
  }finally{
    const target=await realpath(cwd),parent=await realpath(tmpdir());
    if(dirname(target)!==parent||!basename(target).startsWith('olga-ignore-'))throw Error('Unexpected temporary test directory');
    await rm(target,{recursive:true,force:true});
  }
});
