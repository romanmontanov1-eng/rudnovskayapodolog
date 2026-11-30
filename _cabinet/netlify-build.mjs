import {mkdir,writeFile} from 'node:fs/promises';
const target=new URL('./netlify-public/',import.meta.url);
await mkdir(target,{recursive:true});
// The existing cabinet is served by the function, never expose repository files.
await writeFile(new URL('_headers',target),'/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n');
