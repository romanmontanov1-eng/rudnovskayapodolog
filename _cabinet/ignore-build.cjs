const {spawnSync}=require('node:child_process');

const before=process.env.CACHED_COMMIT_REF;
const after=process.env.COMMIT_REF;
// First builds, cache resets and explicit redeploys must continue.
if(!/^[a-f0-9]{40,64}$/.test(before||'')||!/^[a-f0-9]{40,64}$/.test(after||'')||before===after){
  process.exitCode=1;
}else{
  // Works and photos are read live from GitHub; publishing them needs no rebuild.
  const result=spawnSync('git',['diff','--quiet',before,after,'--','_cabinet','netlify.toml','package.json','package-lock.json','npm-shrinkwrap.json','.npmrc','.nvmrc','.node-version'],{stdio:'ignore'});
  process.exitCode=result.status===0?0:1;
}
