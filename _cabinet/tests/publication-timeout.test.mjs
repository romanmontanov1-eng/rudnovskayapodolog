import {test} from 'node:test';
import assert from 'node:assert/strict';
import {requestJSON} from '../api-client.mjs';

function delayedFetch(delay, events) {
 return async (path, options) => new Promise((resolve, reject) => {
  events.push({path, options});
  const timer = setTimeout(() => resolve(Response.json({ok:true})), delay);
  options.signal.addEventListener('abort', () => {
   clearTimeout(timer);
   reject(new DOMException('Aborted', 'AbortError'));
  }, {once:true});
 });
}

test('a photo publication lasting over 30 seconds receives its response', async t => {
 t.mock.timers.enable({apis:['setTimeout']});
 const events = [];
 const result = requestJSON('/api/works', {method:'POST', body:new Uint8Array([1])}, {
  fetcher:delayedFetch(45000, events),
 });
 t.mock.timers.tick(30000);
 assert.equal(events[0].options.signal.aborted, false);
 t.mock.timers.tick(15000);
 assert.deepEqual(await result, {ok:true});
 assert.equal(events.length, 1);
});

test('photo publication remains bounded at two minutes and retains an unknown outcome', async t => {
 t.mock.timers.enable({apis:['setTimeout']});
 const events = [];
 const result = requestJSON('/api/works', {method:'POST'}, {
  fetcher:delayedFetch(180000, events),
 });
 const rejected = assert.rejects(result, error => error.code==='TIMEOUT' && error.unknown
  && error.requestDispatched && !error.responseReceived && /120 секунд/.test(error.message));
 t.mock.timers.tick(119999);
 assert.equal(events[0].options.signal.aborted, false);
 t.mock.timers.tick(1);
 await rejected;
 assert.equal(events.length, 1);
});

test('ordinary requests retain their 30 second timeout', async t => {
 t.mock.timers.enable({apis:['setTimeout']});
 const result = requestJSON('/api/works', {}, {fetcher:delayedFetch(45000, [])});
 const rejected = assert.rejects(result, error => error.code==='TIMEOUT' && !error.unknown);
 t.mock.timers.tick(30000);
 await rejected;
});

test('explicit test deadlines override the publication default', async t => {
 t.mock.timers.enable({apis:['setTimeout']});
 const result = requestJSON('/api/works', {method:'POST'}, {
  timeoutMs:5000, fetcher:delayedFetch(45000, []),
 });
 const rejected = assert.rejects(result, error => error.code==='TIMEOUT' && error.unknown);
 t.mock.timers.tick(5000);
 await rejected;
});
