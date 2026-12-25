(()=>{'use strict';
const $=id=>document.getElementById(id),bridge=window.Bridgit||window.Bridget;
const FLOW=RECIPE.orchestration,TOPO=RECIPE.topology,LIST=RECIPE.settings,AGENT=RECIPE.agent;
if(!FLOW){$('styleStep').hidden=true;$('progress').hidden=false;$('status').textContent='Open this applet in Bridgit.';return;}
const STEP=Object.fromEntries(FLOW.steps.map(s=>[s.id,s]));
const AUTO=FLOW.steps.slice(FLOW.steps.findIndex(s=>s.id===FLOW.automatic_from));
const STYLES={kind:'Fireside',wild:'Mischievous'},WHO={you:'You',device:'This device',cloud:'Cloud service'};
const STATES={waiting:'Waiting',running:'Working',done:'Done',skipped:'Skipped',failed:'Failed',stopped:'Stopped'};
const OUTCOMES={running:'Working',waiting:'Waiting for you',done:'Finished',partial:'Finished with a problem',failed:'Failed',stopped:'Stopped',interrupted:'Interrupted'};

let frames=[],video=null,portrait=null,cameras={},busy=false,generation=0,current=null,speechRun=0,phase='ready',phaseAt=Date.now(),activeButton=null;
let waiting=false,reveal=null,task=null,completed=false,run=null,kept=null,trigger='person',view='tale',lastError=null;
let row=null,resolved=Settings.resolve(LIST,RECIPE.config,null),config=Settings.values(resolved),storyButtons=[],runRows=[];

const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function el(tag,cls,...kids){const n=document.createElement(tag);if(cls)n.className=cls;for(const k of kids)if(k!=null&&k!=='')n.append(k);return n;}
function short(text,n=200){text=String(text||'');return text.length>n?text.slice(0,n-1)+'…':text;}

// ---- talking to the device. Every call but the two cameras, which wait for a person, has a time limit.
async function call(path,body,method,query,seconds=60){
 let timer;
 const reply=bridge.act({path,method:method||(body?'POST':'GET'),...(body?{body}:{}),...(query?{query}:{})});
 const r=await(seconds?Promise.race([reply,new Promise((_,no)=>{timer=setTimeout(()=>no(Error('No answer after '+seconds+' seconds.')),seconds*1000);})]).finally(()=>clearTimeout(timer)):reply);
 if(!r.ok){const e=Error(r.body?.message||r.error||'That step could not be completed.');e.code=r.body?.error||r.error;e.status=r.status;throw e;}
 return r.body;
}
const inStep=(id,path,body,method,query)=>call(path,body,method,query,STEP[id].timeout_s);
const ignoreGone=e=>{if(e.code!=='not_found'&&e.status!==404)throw e;};
const dropCapture=id=>call('/v1/captures/'+id,null,'DELETE').catch(ignoreGone);
async function allRows(table){let since;const rows=[];do{const r=await call('/v1/applet/tables/'+table+'/rows',null,'GET',{limit:50,...(since?{since}:{})});rows.push(...(r.items||[]));since=r.next;}while(since);return rows;}

// ---- what the screen and the agent see
function snapshot(){return {phase,phase_started_at:phaseAt,busy,view,video_ready:frames.length>=2,photo_ready:!!portrait,title:completed?current?.title||null:null,narration:$('voiceStatus').textContent,illustration:$('imageStatus').textContent,
 waiting_for:waiting?'reveal':busy?null:completed?null:!$('flavor').value?'style':frames.length<2?'scene':!portrait?'portrait':'try_again',last_error:lastError,
 run:run&&{run_id:run.id,status:run.status,style:run.mode,trigger:run.trigger,current_step:run.step,record_error:run.recordError||null,steps:stepStates()}};}
function publish(){try{bridge.portal?.setState(snapshot());}catch(e){}}
function status(text,error=false){$('progress').hidden=false;$('status').textContent=text;$('status').className=error?'error':'';phase=text;phaseAt=Date.now();if(error)lastError=text;publish();}
function layout(){
 const step=completed?'result':!$('flavor').value?'styleStep':frames.length<2?'videoStep':!portrait?'photoStep':'makeStep';
 for(const id of ['styleStep','videoStep','photoStep','makeStep'])$(id).hidden=id!==step;
 if(!completed)$('result').hidden=true;
 $('captures').hidden=busy||!frames.length||completed;
 $('create').hidden=completed||(busy&&!waiting);
 $('makeHint').hidden=busy&&!waiting;
}
function lock(on,button){
 busy=on;
 for(const id of ['panorama','portrait','kind','wild','changeStyle','another','playVideo','deleteVideo','deletePhoto','listen'])$(id).disabled=on;
 for(const b of storyButtons)b.disabled=on;
 $('create').disabled=!portrait||frames.length<2||(on&&!waiting);
 $('stop').hidden=!on;
 $('activity').className='spinner'+(on?'':' idle');
 if(activeButton)activeButton.setAttribute?.('aria-busy','false');
 activeButton=on&&button&&button!=='create'?$(button):null;
 if(activeButton)activeButton.setAttribute?.('aria-busy','true');
 layout();publish();
}
setInterval(()=>{$('elapsed').textContent=busy?'Working · '+Math.floor((Date.now()-phaseAt)/1000)+'s':'';},1000);
function alive(g){if(g!==generation)throw Error('Stopped');}
function failed(e,g){if(g===generation)status(/stopped|cancelled|deleted/i.test(e.message)?e.message:e.message+' Try again.',!/stopped|cancelled|deleted/i.test(e.message));}

// ---- settings
async function loadSettings(){
 const rows=await allRows('settings');
 row=rows[rows.length-1]||null;applySettings();
}
function applySettings(){
 resolved=Settings.resolve(LIST,RECIPE.config,row);config=Settings.values(resolved);
 const sent=['video pictures','portrait'];if(config.use_places||config.use_air)sent.push('location');
 const list=sent.slice(0,-1).join(', ')+' and '+sent[sent.length-1];
 $('consent').textContent='Turn slowly in a circle. Your '+list+' go to cloud services when you accept your portrait.';
 if(!busy&&!frames.length&&!completed&&!styleTouched)$('flavor').value=config.default_style==='ask'?'':config.default_style;
 if(!busy)layout();
 drawSettings();drawTopology();drawSteps();publish();
}
async function saveSettings(changes){
 Settings.check(LIST,changes);
 const write=()=>row?call('/v1/applet/tables/settings/rows/'+row.id,{set:changes},'PATCH'):call('/v1/applet/tables/settings/rows',{row:changes});
 try{await write();}catch(e){if(e.code!=='row_not_found'&&e.code!=='not_found')throw e;await loadSettings();await write();}
 await loadSettings();kept=null;
 for(const k of Object.keys(changes))if((row?.[k]??null)!==changes[k])throw Error('The setting was not there when read back. Try again.');
 return describeConfig();
}
const describeConfig=()=>({settings:resolved.map((r,i)=>{const s=LIST[i];return {key:s.key,group:s.group,label:s.label,value:r.value,source:r.source,installed_value:r.inherited,...(s.options?{options:s.options}:s.type==='integer'?{min:s.min,max:s.max}:{}),...(r.problem?{problem:r.problem}:{})};}),changed_at:row?row.edited_at||row.at||null:null,applies:'next tale'});

// ---- captures
async function thumbnail(id,target){try{const r=await call('/v1/captures/'+id,null,'GET',{max_edge_px:240});if(r.data_base64&&(target==='scenePreview'?frames[0]===id:portrait===id))$(target).src='data:image/jpeg;base64,'+r.data_base64;}catch(e){}}
$('panorama').onclick=async()=>{
 if(busy||!$('flavor').value)return;
 const g=++generation;lock(true,'panorama');status('Opening the video camera…');
 const previous=[...frames,...(video?[video]:[])];
 try{
  const r=await call('/v1/camera/video',{camera:cameras.scene||config.scene_camera,duration_seconds:config.video_seconds,countdown_seconds:0,instructions:'Hold the phone steady and turn slowly to show your surroundings.',audio:false,resolution:'720p',extract_frames:config.frame_count,viewfinder:true},'POST',null,0);
  alive(g);
  if((r.frames||[]).length<2){for(const id of [...(r.frames||[]).map(f=>f.capture_id),...(r.video_capture_id?[r.video_capture_id]:[])])await dropCapture(id).catch(()=>{});alive(g);throw Error('That video was too short to use.');}
  completed=false;kept=null;run=null;lastError=null;frames=r.frames.map(f=>f.capture_id);video=r.video_capture_id||null;cameras.scene=r.camera;
  $('sceneState').textContent='✓ Video ready';$('panorama').textContent='Record a new video';$('videoReview').hidden=false;$('playVideo').hidden=!video;$('scenePreview').src='';
  const preview=thumbnail(frames[0],'scenePreview');
  for(const id of previous)await dropCapture(id).catch(()=>{});
  await preview;alive(g);status(portrait?'Your captures are ready. Create your fairytale.':'Video ready. Take your photo next.');
 }catch(e){failed(e,g);}
 finally{if(g===generation){lock(false);if(frames.length&&!$('status').className){$('progress').hidden=true;$('portrait').focus?.();}}}
};
$('portrait').onclick=async()=>{
 if(busy||frames.length<2)return;
 const g=++generation;lock(true,'portrait');status('Opening the photo camera…');const previous=portrait;
 try{
  const r=await call('/v1/camera/snapshot',{camera:cameras.portrait||config.portrait_camera,countdown_seconds:config.portrait_timer,instructions:'Frame yourself in good light. Tap Take photo when ready.',viewfinder:true,store:['memory'],return_image:false,max_edge_px:960,quality:80},'POST',null,0);
  alive(g);completed=false;kept=null;portrait=r.capture.capture_id;cameras.portrait=r.camera;
  $('portraitState').textContent='✓ Photo ready';$('portrait').textContent='Take a new photo';$('photoReview').hidden=false;$('portraitPreview').src='';
  const preview=thumbnail(portrait,'portraitPreview');
  if(previous)await dropCapture(previous).catch(()=>{});
  await preview;alive(g);prepare();
 }catch(e){failed(e,g);}
 finally{if(g===generation)lock(false);}
};
async function clearVideo(){for(const id of [...frames,...(video?[video]:[])])await dropCapture(id);frames=[];video=null;kept=null;$('videoReview').hidden=true;$('sceneState').textContent='';$('scenePreview').src='';$('panorama').textContent='Film my surroundings';}
async function clearPortrait(){if(portrait)await dropCapture(portrait);portrait=null;kept=null;$('photoReview').hidden=true;$('portraitPreview').src='';$('portraitState').textContent='';$('portrait').textContent='Take my portrait';}
$('deleteVideo').onclick=async()=>{if(busy)return;lock(true,'deleteVideo');status('Deleting video…');try{await clearVideo();status('Video deleted. Record a new one when ready.');}catch(e){status(e.message,true);}finally{lock(false);}};
$('deletePhoto').onclick=async()=>{if(busy||!portrait)return;lock(true,'deletePhoto');status('Deleting photo…');try{await clearPortrait();status('Photo deleted. Take another when ready.');}catch(e){status(e.message,true);}finally{lock(false);}};
$('playVideo').onclick=async()=>{if(busy||!video)return;const g=++generation;lock(true,'playVideo');status('Opening your video…');try{const r=await call('/v1/camera/video/review',{capture_id:video},'POST',null,0);alive(g);if(r.deleted){await clearVideo();status('Video deleted.');}else status('Video ready.');}catch(e){failed(e,g);}finally{if(g===generation)lock(false);}};
let styleTouched=false;
function pickStyle(mode,by){styleTouched=true;trigger=by;$('flavor').value=mode;completed=false;$('result').hidden=true;$('progress').hidden=true;layout();$('panorama').focus?.();publish();}
for(const mode of ['kind','wild'])$(mode).onclick=()=>{if(!busy)pickStyle(mode,'person');};
$('changeStyle').onclick=()=>{if(busy)return;styleTouched=true;$('flavor').value='';$('progress').hidden=true;layout();$('kind').focus?.();publish();};
async function startOver(){
 if(busy)return;
 lock(true);
 try{await clearVideo();await clearPortrait();completed=false;current=null;run=null;lastError=null;trigger='person';styleTouched=false;$('flavor').value=config.default_style==='ask'?'':config.default_style;$('result').hidden=true;$('progress').hidden=true;drawSteps();}
 catch(e){status(e.message,true);throw e;}
 finally{lock(false);}
}
$('another').onclick=()=>startOver().catch(()=>{});

// ---- the run and its record. The record is written beside the tale and can never hold it up.
function stepStates(){return run?FLOW.steps.map(s=>{const x=run.steps[s.id]||{state:'waiting'};return {id:s.id,state:x.state,...(x.ms!=null?{ms:x.ms}:{}),...(x.note?{note:x.note}:{})};}):[];}
function record(r){return {run_id:r.id,status:r.status,style:r.mode,started_by:r.trigger,started_at:r.startedAt,updated_at:new Date().toISOString(),ended_at:r.endedAt||null,current_step:r.step,steps:FLOW.steps.map(s=>{const x=r.steps[s.id]||{state:'waiting'};return {id:s.id,state:x.state,ms:x.ms??null,...(x.note?{note:short(x.note,80)}:{})};}),settings:r.config,story_title:r.title||null,error:r.error?short(r.error,300):null,cost_usd:r.cost,package_version:RECIPE.version};}
function writeRun(r){
 r.dirty=true;
 if(!r.writer)r.writer=(async()=>{
  try{while(r.dirty){r.dirty=false;const body=record(r);
   if(r.rowId)await call('/v1/applet/tables/runs/rows/'+r.rowId,{set:body},'PATCH');
   else r.rowId=(await call('/v1/applet/tables/runs/rows',{row:body}))?.id||null;
   if(!r.rowId)break;
   if(!r.endedAt)await sleep(1000);}
  }catch(e){r.recordError=e.message;}
  finally{r.writer=null;}
 })();
 return r.writer;
}
function mark(id,state,note){
 const x=run.steps[id]=run.steps[id]||{};
 if(state==='running'){x.from=Date.now();run.step=id;}else if(x.from)x.ms=Date.now()-x.from;
 x.state=state;x.note=note||'';
 drawSteps();publish();writeRun(run);
}
function endRun(r,outcome,error){
 if(!r||r.endedAt)return;
 r.status=outcome;r.error=error||null;r.endedAt=new Date().toISOString();
 for(const id in r.steps)if(r.steps[id].state==='running'){r.steps[id].state='stopped';r.steps[id].ms=Date.now()-r.steps[id].from;}
 drawSteps();publish();return writeRun(r);
}
setInterval(()=>{if(run&&!run.endedAt&&run.rowId)writeRun(run);},240000);

$('create').onclick=()=>{
 if(waiting){waiting=false;$('create').disabled=true;layout();status('Making your story…');if(run&&!run.endedAt){run.status='running';writeRun(run);}reveal();return task;}
 if(!busy&&!completed&&portrait&&frames.length>=2){prepare();return $('create').onclick();}
};
function prepare(){
 const g=++generation;
 completed=false;waiting=true;lastError=null;
 const tap=new Promise(resolve=>{reveal=resolve;});
 run={id:'run-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8),status:'waiting',mode:$('flavor').value,trigger,startedAt:new Date().toISOString(),config:{...config},steps:{},step:null,cost:0};
 for(const id of ['style','scene','portrait'])run.steps[id]={state:'done'};
 lock(true,'create');$('create').focus?.();$('result').hidden=true;
 task=make(g,tap,run);
}
const SAY={check:'Checking this device…',location:'Finding your location…',places:'Finding nearby places…',air:'Checking the air quality…',story:'Creating your fairytale…',save:'Your story is ready. Preparing the telling…'};
async function make(g,tap,r){
 const cfg=r.config,out={},context={},from=kept||{};let shown,story=null,playing=null;
 const revealed=new Promise(resolve=>{shown=resolve;});
 const spend=x=>{if(Number.isFinite(x?.cost_usd))r.cost=Math.round((r.cost+x.cost_usd)*1e6)/1e6;return x;};
 const say=id=>{if(!completed)status(SAY[id]);};
 const lookup=(id,service)=>async()=>{
  if(from[id]){context[service]=from[id];return {note:'Kept from the last try'};}
  say(id);context[service]=spend(await inStep(id,'/v1/services/context',{service,latitude:out.location.latitude,longitude:out.location.longitude,radius_m:cfg.places_radius_m,limit:cfg.places_limit}));
  alive(g);(kept=kept||{})[id]=context[service];
 };
 // What a service held for the reveal gives up after three minutes; if the tap came later, it is prepared once more.
 const held=async attempt=>{const at=Date.now();try{return await attempt(true);}catch(e){alive(g);if(Date.now()-at<170000)throw e;await revealed;alive(g);return attempt(false);}};
 const handlers={
  check:async()=>{say('check');const phone=await inStep('check','/v1/health');if(Number(phone.api_revision||0)<124)throw Error('Update Bridgit to use this story edition.');},
  music:async()=>{await inStep('music','/v1/speaker/play',{url:'https://bridgit.cc/assets/audio/fairytale-quiet-intro.mp3',loop:false});},
  location:async()=>{if(from.places||from.air)return {...from.location,note:'Kept from the last try'};say('location');const l=await inStep('location','/v1/location');alive(g);kept={location:{latitude:l.latitude,longitude:l.longitude}};return kept.location;},
  places:lookup('places','places'),
  air:lookup('air','airquality'),
  story:async()=>{say('story');story=spend(await inStep('story','/v1/story/generate',{mode:r.mode,frame_capture_ids:frames,portrait_capture_id:portrait,context}));alive(g);r.title=story.title;},
  save:async()=>{
   $('saveError').hidden=true;
   try{await inStep('save','/v1/applet/tables/stories/rows',{row:{result:{title:story.title,narration:story.narration,mode:story.mode},status:'done',run_id:r.id}});r.saved=true;}
   catch(e){alive(g);$('saveError').textContent='Could not confirm that history was saved. '+e.message;$('saveError').hidden=false;throw e;}
   finally{if(g===generation){if(waiting)status('Ready when you are.');else say('save');}}
  },
  narration:async()=>{playing=await held(hold=>narrate(story.narration,g,story.presentation_token,hold,'narration',spend));if(playing==='silenced')return {note:'Sound was muted'};},
  illustration:async()=>{
   $('imageStatus').textContent='Creating your illustration…';const request_id='fairytale-'+Date.now()+'-'+Math.random().toString(36).slice(2);
   try{const image=await held(hold=>inStep('illustration','/v1/story/image',{wait_for_reveal:hold,title:story.title,narration:story.narration,presentation_token:story.presentation_token,request_id}));alive(g);
    const fix=image.display?.missing?.length?image.display.fix:'';$('imageStatus').textContent=fix||'Illustration ready';return {note:fix};}
   catch(e){if(g===generation)$('imageStatus').textContent=e.message;throw e;}
  },
  reveal:async()=>{await tap;alive(g);await inStep('reveal','/v1/story/reveal',{presentation_token:story.presentation_token});alive(g);completed=true;kept=null;shown();layout();show(story);status(cfg.narrate?'Playing your story…':'Your story is ready.');},
  cleanup:async()=>{await clearVideo();await clearPortrait();}
 };
 try{
  await Engine.run(AUTO,{config:cfg,handlers,out,alive:()=>alive(g),mark,
   skip:s=>!Settings.on(s,cfg)?'Turned off in settings':(s.id==='places'||s.id==='air')&&!out.location?'No location':null});
  alive(g);
  const problems=AUTO.filter(s=>r.steps[s.id].state==='failed').map(s=>s.label+': '+r.steps[s.id].note);
  if(playing==='silenced')problems.push('Sound is muted on this device, so the story was not read aloud.');
  const fix=r.steps.illustration?.note;if(r.steps.illustration?.state==='done'&&fix)problems.push(fix);
  status(problems.length?'Story finished. '+problems.join(' '):'The end.');if(problems.length)lastError=problems.join(' ');
  endRun(r,problems.length?'partial':'done',problems.join(' '));
 }catch(e){if(g===generation){endRun(r,'failed',e.message);await call('/v1/story/stop',{}).catch(()=>{});failed(e,g);}}
 finally{if(g===generation){waiting=false;lock(false);afterRun();}}
}
async function stopNow(){
 const g=++generation,r=run;++speechRun;waiting=false;reveal?.();lock(true);$('stop').disabled=true;status('Stopping…');endRun(r,'stopped');
 await call('/v1/story/stop',{}).catch(()=>{});
 if(g===generation){$('voiceStatus').textContent='Stopped';$('imageStatus').textContent='Stopped';$('stop').disabled=false;status(r?.saved&&!completed?'Stopped. Your story is in Stories.':'Stopped.');lock(false);afterRun();}
}
$('stop').onclick=stopNow;

// ---- telling
function chunks(text){const sentences=text.match(/[^.!?]+[.!?]+(?:[”’"']*)|[^.!?]+$/g)||[text];const out=[];let chunk='';for(let sentence of sentences){sentence=sentence.trim();while(sentence.length>550){if(chunk){out.push(chunk);chunk='';}let split=sentence.lastIndexOf(' ',550);if(split<1)split=550;out.push(sentence.slice(0,split));sentence=sentence.slice(split).trim();}if(chunk.length+sentence.length+1>550){out.push(chunk);chunk='';}chunk+=(chunk?' ':'')+sentence;}if(chunk)out.push(chunk);return out;}
async function narrate(text,g,token,hold=false,step='narration',spend=x=>x){
 token=token||(await call('/v1/story/presentation',{})).presentation_token;alive(g);
 const speaking=++speechRun;let first=true,muted=false;$('voiceStatus').textContent='Preparing narration…';publish();
 // Ten minutes is far longer than any tale; a speaker that never goes quiet must not hold the applet.
 const until=async done=>{for(let i=0;i<1200;i++){alive(g);if(speaking!==speechRun)return false;if(done(await call('/v1/speaker')))return true;await sleep(500);}throw Error('The speaker stayed busy.');};
 for(const part of chunks(text)){
  if(!await until(q=>(q.queued||[]).length<3))return;
  const r=spend(await inStep(step,'/v1/speech/speak',{text:part,presentation_token:token,task_key:'fairytale_narration',allow_cloud:true,language:'en',wait_for_reveal:hold,replace:first&&hold?'now':'queue'}));
  spend(r.speech);first=false;alive(g);muted=r.status==='silenced';$('voiceStatus').textContent=muted?'Sound is muted on this device.':'Reading your story…';publish();
 }
 if(!muted&&!await until(q=>!q.playing&&!(q.queued||[]).length))return;
 if(!muted)$('voiceStatus').textContent='Finished';publish();
 return muted?'silenced':'played';
}
function show(r){current=r;$('result').hidden=false;$('storyTitle').textContent=r.title;$('story').textContent=r.narration;publish();}
$('listen').onclick=async()=>{if(!current||busy)return;const g=++generation;lock(true,'listen');try{status('Preparing narration…');const said=await narrate(current.narration,g);alive(g);status(said==='silenced'?'Sound is muted on this device.':'The end.');}catch(e){failed(e,g);}finally{if(g===generation)lock(false);}};

// ---- stories and runs
const when=ms=>new Date(ms).toLocaleString([],{day:'numeric',month:'short',hour:'numeric',minute:'2-digit'});
const seconds=ms=>ms==null?'':ms<1000?' · under 1 s':' · '+Math.round(ms/1000)+' s';
function openStory(r){completed=true;current=null;$('saveError').hidden=true;layout();show(r.result);$('progress').hidden=true;go('tale');}
let refreshing=null;
async function afterRun(){await run?.writer;await refreshing;return refreshStories();}
function refreshStories(){return refreshing||(refreshing=loadStories().finally(()=>{refreshing=null;}));}
async function loadStories(){
 const list=$('history'),runs=$('runs');if(!storyButtons.length)list.textContent='Loading stories…';
 try{
  const rows=(await allRows('stories')).filter(r=>r.result);
  list.textContent='';list.replaceChildren();storyButtons=[];
  for(const r of rows.reverse()){const b=el('button','tale',el('strong','',r.result.title),el('small','',[r.at?when(r.at):'',STYLES[r.result.mode]].filter(Boolean).join(' · ')));b.disabled=busy;b.onclick=()=>{if(!busy)openStory(r);};storyButtons.push(b);list.append(b);}
  if(!rows.length)list.textContent='Your stories will appear here.';
 }catch(e){list.textContent=e.message;}
 try{
  runRows=await allRows('runs');
  // A run no open applet has touched for ten minutes ended with its screen.
  for(const r of runRows)if((r.status==='running'||r.status==='waiting')&&r.run_id!==run?.id&&Date.now()-Date.parse(r.updated_at)>600000){
   r.status='interrupted';r.error='The applet was closed before the tale was finished.';
   await call('/v1/applet/tables/runs/rows/'+r.id,{set:{status:r.status,error:r.error,ended_at:r.updated_at}},'PATCH').catch(()=>{});
  }
  runs.textContent='';runs.replaceChildren(...runRows.slice(-20).reverse().map(runLine));
  if(!runRows.length)runs.textContent='Each tale you make is listed here with every step.';
  if(run?.recordError)runs.prepend(el('p','error','The last run could not be recorded. '+run.recordError));
 }catch(e){runs.textContent=e.message;}
}
function runLine(r){
 const bad=['failed','partial','interrupted'].includes(r.status),body=el('ol','runsteps');
 for(const s of r.steps||[])body.append(el('li','row',el('span','',STEP[s.id]?.label||s.id,s.note?el('br'):null,s.note?el('small','',s.note):null),el('em',s.state==='failed'?'bad':'',(STATES[s.state]||s.state)+seconds(s.ms))));
 return el('details','',el('summary','row',el('span','',r.story_title||'No story',el('br'),el('small','',when(Date.parse(r.started_at))+' · '+(STYLES[r.style]||''))),el('em',bad?'bad':'',OUTCOMES[r.status]||r.status)),
  r.error?el('p','',r.error):null,body,el('p','',el('small','',(r.started_by==='agent'?'Started by your agent. ':'')+(r.cost_usd?'Reported cost $'+r.cost_usd.toFixed(4)+', picture not included. ':'')+'Package '+r.package_version)));
}

// ---- setup: what happens, where it runs, how it is set
function facts(pairs){const d=el('dl');for(const [k,v] of pairs)if(v)d.append(el('dt','',k),el('dd','',v));return d;}
const stepNodes={};
function drawSteps(){
 for(const s of FLOW.steps){
  const off=!Settings.on(s,config),x=run?.steps[s.id],what=Engine.policy(s,config);
  let n=stepNodes[s.id];
  if(!n){n=stepNodes[s.id]={state:el('em'),body:el('div')};$('steps').append(el('li','',el('details','',el('summary','row',el('span','',s.label,el('br'),el('small','',WHO[s.by])),n.state),n.body)));}
  n.state.textContent=x?STATES[x.state]+seconds(x.ms):off?'Off':'';n.state.className=x?.state==='failed'?'bad':'';
  n.body.replaceChildren(facts([['Starts after',s.needs.map(i=>STEP[i].label).join(', ')],['Gives',s.gives],['If it fails',[{stop:'The tale stops.',continue:'The tale goes on.',wait:''}[what],s.if_fails].filter(Boolean).join(' ')],['Time limit',s.timeout_s?s.timeout_s+' seconds':''],['Last note',x?.note],['Call',s.call?el('code','',s.call):null]]));
 }
}
function drawTopology(){
 const box=n=>{const off=!Settings.on(n,config);return el('div','node '+n.tier+(off?' off':''),el('strong','',n.name+(off?' (off)':'')),el('small','',n.kind+'. '+n.role),n.parts?el('ul','',...n.parts.map(p=>el('li','',p))):null);};
 const link=l=>el('div','link',el('b','','↓ '+l.carries),l.over);
 const node=id=>TOPO.nodes.find(n=>n.id===id),links=(a,b)=>TOPO.links.filter(l=>l.from===a&&(!b||l.to===b));
 const fan=ls=>{const f=el('div','fan');for(const l of ls)f.append(link(l),box(node(l.to)));return f;};
 $('hosts').textContent=TOPO.hosts;
 $('topology').replaceChildren(box(node('agent')),link(links('agent')[0]),box(node('device')),fan(links('device').filter(l=>l.to!=='relay')),link(links('device','relay')[0]),box(node('relay')),fan(links('relay')));
}
function drawSettings(){
 const nodes=[];let group='';
 LIST.forEach((s,i)=>{
  const r=resolved[i],id='set_'+s.key;if(s.group!==group)nodes.push(el('h3','',group=s.group));
  let input;
  if(s.type==='choice'){input=el('select');for(const o of s.options){const c=el('option','',s.names[o]);c.value=o;c.selected=o===r.value;input.append(c);}}
  else{input=el('input');input.type=s.type==='boolean'?'checkbox':'number';if(s.type==='boolean')input.checked=r.value;else{input.min=s.min;input.max=s.max;input.value=r.value;}}
  input.id=id;input.onchange=()=>changeSetting(s,s.type==='boolean'?input.checked:s.type==='integer'?(input.value===''?null:Number(input.value)):input.value);
  const label=el('label','',s.label);label.htmlFor=id;
  const text=el('div','',label,s.help?el('small','',s.help):null,r.source==='default'?null:el('small','',r.source==='saved'?'Changed after install':'Set at install'),r.problem?el('small','error',r.problem):null);
  if(r.source==='saved'||r.problem){const b=el('button','quiet','Use '+(s.names?s.names[r.inherited]:r.inherited===true?'on':r.inherited===false?'off':r.inherited));b.setAttribute?.('aria-label',b.textContent+' for '+s.label);b.onclick=()=>changeSetting(s,null);text.append(b);}
  nodes.push(el('div','setting',text,input));
 });
 $('settings').replaceChildren(...nodes);
}
async function changeSetting(s,value){
 const note=$('settingsStatus');note.className='';note.textContent='Saving…';
 try{await saveSettings({[s.key]:value});note.textContent=s.label+' saved.';}
 catch(e){note.className='error';note.textContent='Not saved. '+e.message;drawSettings();}
 $('set_'+s.key)?.focus?.();
}
function drawAgent(){
 $('agent').replaceChildren(el('p','','Any time, with your agent’s key:'),...AGENT.routes.map(r=>el('div','row',el('span','',r.use,el('br'),el('code','',r.call)))),
  el('p','','While this applet is open, through POST /v1/applets/{id}/portal/call. None of these films, spends or reveals:'),...AGENT.functions.map(f=>el('div','row',el('span','',el('code','',f.name),el('br'),el('small','',f.description+(f.params?'. '+Object.entries(f.params).map(([k,v])=>k+': '+v).join(', '):''))))));
}
$('triggers').textContent=FLOW.triggers.map(t=>t.label).join(' ');

function go(name){
 view=name;
 for(const [v,b] of [['tale','navTale'],['stories','navStories'],['setup','navSetup']]){$(v+'View').hidden=v!==name;if(v===name)$(b).setAttribute?.('aria-current','page');else $(b).removeAttribute?.('aria-current');}
 if(name==='stories')refreshStories();
 if(name==='setup')loadSettings().catch(e=>{$('settingsStatus').className='error';$('settingsStatus').textContent='Saved settings could not be read. '+e.message;});
 publish();
}
$('navTale').onclick=()=>go('tale');$('navStories').onclick=()=>go('stories');$('navSetup').onclick=()=>go('setup');

// ---- the agent's functions
const FUNCTIONS={
 get_status:()=>snapshot(),
 get_orchestration:()=>({...FLOW,steps:FLOW.steps.map(s=>({...s,on:Settings.on(s,config),on_failure:Engine.policy(s,config),state:run?.steps[s.id]?.state||null})),run_id:run?.id||null}),
 get_topology:()=>({...TOPO,nodes:TOPO.nodes.map(n=>({...n,on:Settings.on(n,config)}))}),
 get_config:async()=>{await loadSettings();return describeConfig();},
 set_config:a=>saveSettings(a.changes),
 reset_config:async a=>{if(a.keys!==undefined&&(!Array.isArray(a.keys)||!a.keys.length))throw Error('keys must be a list of settings.');const changes=Settings.check(LIST,Object.fromEntries((a.keys||LIST.map(s=>s.key)).map(k=>[k,null])));await loadSettings();return row?saveSettings(changes):describeConfig();},
 start_tale:async a=>{if(!STYLES[a.style])throw Error('style must be kind or wild.');if(busy)throw Error('A tale is being made. Wait or call stop_tale.');if(!completed&&(frames.length||portrait))throw Error('The person has captures waiting. They finish or start over first.');await loadSettings();await startOver();go('tale');pickStyle(a.style,'agent');return {waiting_for:'scene',note:'The person films, takes the portrait and reveals the story.'};},
 stop_tale:async()=>{if(!busy)return {stopped:false,note:'Nothing is running.'};await stopNow();return {stopped:true};},
 show_view:a=>{if(!['tale','stories','setup'].includes(a.view))throw Error('view must be tale, stories or setup.');go(a.view);return {view};},
 open_story:async a=>{if(busy)throw Error('A tale is being made. Wait or call stop_tale.');const r=(await allRows('stories')).find(x=>x.id===a.id&&x.result);if(!r)throw Error('There is no story with that id.');openStory(r);return {title:r.result.title};}
};
try{for(const f of AGENT.functions)bridge.portal?.expose?.(f.name,{description:f.description,params:f.params||{}});bridge.portal?.on?.('call',async(name,args)=>{if(!Object.hasOwn(FUNCTIONS,name))throw Error('There is no function '+name+'.');return FUNCTIONS[name](args&&!Array.isArray(args)?args:{});});}catch(e){}

applySettings();drawAgent();lock(false);refreshStories();
loadSettings().catch(e=>{$('settingsStatus').className='error';$('settingsStatus').textContent='Saved settings could not be read; installed values apply. '+e.message;});
})();
