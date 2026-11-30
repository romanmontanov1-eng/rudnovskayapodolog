import application from '../worker.mjs';
import {environment,trustedRequest} from './cabinet.mjs';

export default async function handler(request,context) {
  if(new URL(request.url).pathname!=='/api/login')return Response.json({error:'Не найдено.'},{status:404});
  return application.fetch(trustedRequest(request,context),environment());
}

export const config={path:'/api/login',rateLimit:{windowLimit:5,windowSize:60,aggregateBy:['ip','domain']}};
