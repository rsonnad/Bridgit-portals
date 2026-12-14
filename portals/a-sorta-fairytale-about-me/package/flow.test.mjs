import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('card.html',import.meta.url),'utf8');
const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
function fixture(handler) {
 const nodes=new Map(),calls=[];
 const node=id=>{if(!nodes.has(id))nodes.set(id,{value:id==='flavor'?'kind':'front',disabled:false,hidden:false,textContent:'',children:[],replaceChildren(){this.children=[]},append(b){this.children.push(b)}});return nodes.get(id)};
 const bridge={async act(r){calls.push(r);return handler(r)}};
 const context={document:{getElementById:node,createElement:()=>({})},window:{Bridgit:bridge,addEventListener(){}},setTimeout:fn=>{fn();return 1},setInterval:()=>1,clearInterval(){},Date,Error,console};vm.runInNewContext(script,context);return {node,calls};
}
const ok=body=>({ok:true,status:200,body});
function mock(r){switch(r.path){case '/v1/health':return ok({api_revision:124});case '/v1/applet/tables/stories/rows':return ok({items:[],next:null});case '/v1/camera/video':return ok({video_capture_id:'video1',camera:'rear',frames:[{capture_id:'frame1'},{capture_id:'frame2'}]});case '/v1/camera/snapshot':return ok({capture:{capture_id:'portrait'}});case '/v1/location':return ok({latitude:52,longitude:21});case '/v1/services/context':return ok({service:r.body.service,data:{}});case '/v1/story/generate':return ok({presentation_token:'1',mode:r.body.mode,title:'A tiny kingdom',narration:'You found the key. '.repeat(80)});case '/v1/speech/models':return ok({speaking_model:{provider_model:'@cf/deepgram/aura-2-en'}});case '/v1/speaker':return ok({playing:null,queued:[]});default:return ok({});}}
test('capture, context, story and Aura narration run in order with compact ids and bounded chunks',async()=>{
 const f=fixture(mock);f.node('flavor').value='wild';await f.node('panorama').onclick();await f.node('portrait').onclick();assert.equal(f.node('create').disabled,false);await f.node('create').onclick();
 const actions=f.calls.filter(x=>x.body).map(x=>x.path);assert.ok(actions.indexOf('/v1/camera/video')<actions.indexOf('/v1/story/generate'));
 const contexts=f.calls.filter(x=>x.path==='/v1/services/context');assert.deepEqual(contexts.map(x=>x.body.service),['places','airquality']);
 const story=f.calls.find(x=>x.path==='/v1/story/generate');assert.equal(story.body.mode,'wild');assert.equal(story.body.portrait_capture_id,'portrait');assert.equal(story.body.frame_capture_ids.length,2);
 const writes=f.calls.filter(x=>x.path==='/v1/applet/tables/stories/rows' && x.method==='POST');
 assert.equal(writes.length,1);
 assert.deepEqual(JSON.parse(JSON.stringify(writes[0].body.row)),{result:{title:'A tiny kingdom',narration:'You found the key. '.repeat(80),mode:'wild'},status:'done'});
 const voices=f.calls.filter(x=>x.path==='/v1/speech/speak');assert.ok(voices.length>1);assert.ok(voices.every(x=>x.body.text.length<=600&&['now','queue'].includes(x.body.replace)&&x.body.task_key==='fairytale_narration'));
 assert.equal(f.node('storyTitle').textContent,'A tiny kingdom');assert.equal(f.node('status').textContent,'The end.');
});
test('a failed history write leaves the story readable and never repeats generation',async()=>{
 const f=fixture(r=>r.method==='POST' && r.path==='/v1/applet/tables/stories/rows' ? {ok:false,body:{message:'Storage full'}} : mock(r));
 await f.node('panorama').onclick();await f.node('portrait').onclick();await f.node('create').onclick();
 assert.equal(f.node('saveError').hidden,false);assert.match(f.node('saveError').textContent,/Storage full/);
 assert.equal(f.node('storyTitle').textContent,'A tiny kingdom');
 assert.equal(f.calls.filter(x=>x.path==='/v1/story/generate').length,1);
});
test('Stop rejects a late story response and never starts narration',async()=>{
 let resolve,started;const pending=new Promise(r=>started=r);const f=fixture(r=>r.path==='/v1/story/generate'?(started(),new Promise(r=>resolve=r)):mock(r));await f.node('panorama').onclick();await f.node('portrait').onclick();const run=f.node('create').onclick();await pending;await f.node('stop').onclick();resolve(ok({title:'Late',narration:'Never speak this'}));await run;
 assert.equal(f.calls.filter(x=>x.path==='/v1/speech/speak').length,0);assert.equal(f.node('status').textContent,'Stopped.');assert.ok(!f.calls.some(x=>x.path==='/v1/applet/tables/stories/rows' && x.method==='POST'));assert.ok(f.calls.some(x=>x.path==='/v1/story/stop'));
});
test('missing provider keys produce an actionable error and no model or intro call',async()=>{
 const f=fixture(r=>r.path==='/v1/services/context'?{ok:false,body:{message:'Configure Google Maps before using places.'}}:mock(r));await f.node('panorama').onclick();await f.node('portrait').onclick();await f.node('create').onclick();assert.match(f.node('status').textContent,/Configure Google/);assert.ok(!f.calls.some(x=>x.path==='/v1/story/generate'));
});

test('illustration starts alongside narration and does not block the first spoken chunk',async()=>{
 let release,started; const imageStarted=new Promise(r=>started=r);
 const f=fixture(r=>r.path==='/v1/story/image'?(started(),new Promise(r=>release=r)):mock(r));
 await f.node('panorama').onclick();await f.node('portrait').onclick();const run=f.node('create').onclick();await imageStarted;
 for(let i=0;i<40;i++)await Promise.resolve();
 assert.ok(f.calls.some(r=>r.path==='/v1/speech/speak'));
 const request=f.calls.find(r=>r.path==='/v1/story/image');assert.ok(request.body.request_id.startsWith('fairytale-'));assert.equal(request.body.title,'A tiny kingdom');
 release(ok({interaction_id:1,display:{full_screen:true}}));await run;assert.equal(f.node('status').textContent,'The end.');
});
test('image failure leaves the narration intact',async()=>{
 const f=fixture(r=>r.path==='/v1/story/image'?{ok:false,body:{message:'Monthly image allowance exhausted'}}:mock(r));
 await f.node('panorama').onclick();await f.node('portrait').onclick();await f.node('create').onclick();assert.ok(f.calls.some(r=>r.path==='/v1/speech/speak'));assert.match(f.node('status').textContent,/allowance exhausted/);
});

test('reviewed applet budget accommodates the image reservation after story/context calls',()=>{
 const pkg=JSON.parse(readFileSync(new URL('applet.json',import.meta.url),'utf8'));
 const daily=pkg.budget.limits.find(l=>l.per==='day');assert.ok(daily.usd>=1.1);assert.ok(daily.usd<=2);
});

test('capture buttons give immediate progress and require native viewfinder/review',async()=>{
 let complete,entered;const started=new Promise(r=>entered=r);
 const f=fixture(r=>r.path==='/v1/camera/video'?(entered(),new Promise(r=>complete=r)):mock(r));
 const run=f.node('panorama').onclick();await started;
 assert.match(f.node('status').textContent,/Opening the video camera/);assert.equal(f.node('panorama').disabled,true);assert.equal(f.node('stop').hidden,false);
 const request=f.calls.find(r=>r.path==='/v1/camera/video');assert.equal(request.body.viewfinder,true);assert.equal(request.body.countdown_seconds,0);
 complete(ok({video_capture_id:'v1',frames:[{capture_id:'a'},{capture_id:'b'}]}));await run;
 assert.equal(f.node('sceneState').textContent,'✓ Video ready');assert.ok(!f.node('sceneState').textContent.includes('frames'));
});
test('accepted captures can be played, deleted and replaced without retaining old videos',async()=>{
 const f=fixture(mock);await f.node('panorama').onclick();await f.node('portrait').onclick();
 await f.node('stop').onclick();await f.node('playVideo').onclick();assert.ok(f.calls.some(r=>r.path==='/v1/camera/video/review'&&r.body.capture_id==='video1'));
 await f.node('panorama').onclick();assert.ok(f.calls.some(r=>r.path==='/v1/captures/video1'&&r.method==='DELETE'));
 await f.node('deleteVideo').onclick();assert.equal(f.node('videoReview').hidden,true);assert.equal(f.node('create').disabled,true);
 await f.node('deletePhoto').onclick();assert.equal(f.node('photoReview').hidden,true);
});

test('Stop during replacement cleanup preserves the newly accepted capture selection',async()=>{
 let videos=0,release,entered;const cleaning=new Promise(r=>entered=r);
 const f=fixture(r=>{
  if(r.path==='/v1/camera/video'){videos++;return ok({video_capture_id:'v'+videos,frames:[{capture_id:'a'+videos},{capture_id:'b'+videos}]});}
  if(r.method==='DELETE'&&r.path==='/v1/captures/a1'){entered();return new Promise(r=>release=r);}
  return mock(r);
 });
 await f.node('panorama').onclick();await f.node('portrait').onclick();await f.node('stop').onclick();const replacement=f.node('panorama').onclick();await cleaning;await f.node('stop').onclick();release(ok({deleted:true}));await replacement;
 assert.equal(f.node('create').disabled,false);assert.equal(f.node('sceneState').textContent,'✓ Video ready');
});

test('accepted portrait prepares audio and image behind the reveal button',async()=>{
 const f=fixture(mock);
 await f.node('panorama').onclick();await f.node('portrait').onclick();
 for(let i=0;i<80;i++)await Promise.resolve();
 assert.ok(f.calls.some(r=>r.path==='/v1/speaker/play'&&r.body.loop===false && r.body.url.endsWith('fairytale-quiet-intro.mp3')));
 for(const path of ['/v1/story/image','/v1/speech/speak'])
   assert.equal(f.calls.find(r=>r.path===path).body.wait_for_reveal,true);
 assert.equal(f.calls.filter(r=>r.path==='/v1/story/reveal').length,0);
 assert.equal(f.node('result').hidden,true);
 await f.node('create').onclick();
 assert.equal(f.calls.filter(r=>r.path==='/v1/story/reveal').length,1);
 assert.equal(f.node('result').hidden,false);
});

test('one active step leads from a style to a single reveal action and immediate progress',async()=>{
 let finish,notify;
 const started=new Promise(resolve=>notify=resolve);
 const f=fixture(r=>r.path==='/v1/story/generate'?(notify(),new Promise(resolve=>finish=resolve)):mock(r));
 f.node('flavor').value='';f.node('changeStyle').onclick();
 assert.equal(f.node('videoStep').hidden,true);
 f.node('wild').onclick();
 assert.equal(f.node('styleStep').hidden,true);assert.equal(f.node('videoStep').hidden,false);
 await f.node('panorama').onclick();
 assert.equal(f.node('videoStep').hidden,true);assert.equal(f.node('photoStep').hidden,false);
 await f.node('portrait').onclick();await started;
 assert.equal(f.node('photoStep').hidden,true);assert.equal(f.node('makeStep').hidden,false);
 const run=f.node('create').onclick();
 assert.equal(f.node('create').hidden,true);assert.match(f.node('status').textContent,/Making your story/);
 assert.equal(f.node('result').hidden,true);
 finish(mock({path:'/v1/story/generate',body:{mode:'wild'}}));await run;
 assert.equal(f.node('makeStep').hidden,true);assert.equal(f.node('result').hidden,false);
 await f.node('another').onclick();assert.equal(f.node('styleStep').hidden,false);assert.equal(f.node('result').hidden,true);
});
