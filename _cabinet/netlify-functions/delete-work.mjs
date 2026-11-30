import application from '../worker.mjs';
import {environment,trustedRequest} from './cabinet.mjs';

export default async function handler(request,context){
 if(new URL(request.url).pathname!=='/api/works/delete')return Response.json({error:'Не найдено.'},{status:404});
 return application.fetch(trustedRequest(request,context),environment());
}

export const config={path:'/api/works/delete',rateLimit:{windowLimit:20,windowSize:60,aggregateBy:['ip','domain']}};
