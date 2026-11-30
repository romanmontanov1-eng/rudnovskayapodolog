import application from '../worker.mjs';
import {loginLimiter} from '../node-server.mjs';
const limiter=loginLimiter();

export default async function handler(request,context) {
  const url=new URL(request.url);
  // Login has its own platform rate limit. Do not leave an alternate login path.
  if(url.pathname==='/api/login')return Response.json({error:'Не найдено.'},{status:404});
  if(url.pathname.startsWith('/.netlify/'))return Response.json({error:'Не найдено.'},{status:404});
  return application.fetch(trustedRequest(request,context),environment());
}

export function environment(source=process.env) {
  return {ADMIN_PASSWORD:source.ADMIN_PASSWORD,GITHUB_TOKEN:source.GITHUB_TOKEN,
    GITHUB_REPOSITORY:source.GITHUB_REPOSITORY||'romanmontanov1-eng/rudnovskayapodolog',
    GALLERY_BRANCH:source.GALLERY_BRANCH||'main',IMAGE_PROXY:'same-origin',LOGIN_LIMITER:limiter};
}

export function trustedRequest(request,context) {
  const headers=new Headers(request.headers);
  headers.set('CF-Connecting-IP',context.ip||'unknown');
  return new Request(request,{headers});
}

export const config={path:['/','/app.js','/api-client.mjs','/app.css','/manifest.webmanifest','/icon.svg','/icon-180.png','/icon-192.png','/icon-512.png','/api/session','/api/logout','/api/works','/api/site-status','/api/images/*'],preferStatic:true};
