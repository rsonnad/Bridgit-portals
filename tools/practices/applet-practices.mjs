// Pure, bounded contract evaluator. This module is copied to the registry unchanged.
export const CONTRACT = 'bridgit-practices/1';
export const CATALOG_VERSION = '1.0.0';
export const STATUSES = ['fail','structural-pass','runtime-default','unverified','proposed-exception','legacy-debt','not-applicable'];
const MIN_REASON = 40;
export const GUIDE = 'https://bridgit.cc/learn/builder/applet-practices.md';
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
export const canonical = x => Array.isArray(x) ? '['+x.map(canonical).join(',')+']' : object(x) ? '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}' : JSON.stringify(x);
const text = (x,max=2000) => typeof x === 'string' && x.trim().length > 0 && x.length <= max;
const keys = (x,allowed) => object(x) && Object.keys(x).every(k=>allowed.includes(k));
export function atPointer(doc,path) {
 if(typeof path!=='string'||!/^\/(?:[^~]|~[01])*$/.test(path)||path.length>300||path.startsWith('/ui/practices')) throw Error('Exception target must be a package JSON pointer outside ui.practices.');
 let value=doc;
 for(const token of path.slice(1).split('/').map(k=>k.replace(/~1/g,'/').replace(/~0/g,'~'))) {
  if(value===null||typeof value!=='object'||Array.isArray(value)&&(!/^(0|[1-9]\d*)$/.test(token)||Number(token)>=value.length)||!Object.hasOwn(value,token)) throw Error('Exception target does not exist: '+path);
  value=value[token];
 }
 return value;
}
export function checkPracticeMetadata(d,catalog,previous=null) {
 const q=d?.ui?.practices; if(q===undefined) return;
 if(!keys(q,['contract','catalog','review','exceptions'])||q.contract!==CONTRACT||q.catalog!==CATALOG_VERSION) throw Error('Unsupported ui.practices contract/catalog. Read '+GUIDE);
 const review=q.review, ids=new Set(catalog.practices.map(p=>p.id));
 if(!keys(review,['decision','reason','practice_ids','proposal'])||!['no-new-practice','add','change'].includes(review.decision)||!text(review.reason)||!Array.isArray(review.practice_ids)||review.practice_ids.length<1||review.practice_ids.length>64||new Set(review.practice_ids).size!==review.practice_ids.length||review.practice_ids.some(id=>!ids.has(id))||review.decision!=='no-new-practice'&&!text(review.proposal)) throw Error('ui.practices.review needs a decision, reason, known practice_ids and a proposal for add/change.');
 const exceptions=Object.hasOwn(q,'exceptions')?q.exceptions:[];
 if(!Array.isArray(exceptions)||exceptions.length>32) throw Error('At most 32 practice exceptions.');
 const seen=new Set();
 for(const e of exceptions) {
  const p=catalog.practices.find(p=>p.id===e?.practice);
  if(!keys(e,['id','practice','target','reason','alternative','acceptance','review_on'])||!text(e.id,80)||seen.has(e.id)||!p||!p.exceptions_allowed||!text(e.reason)||!text(e.alternative)||!text(e.review_on,200)||!Array.isArray(e.acceptance)||e.acceptance.length<1||e.acceptance.length>20||e.acceptance.some(a=>!text(a,1000))) throw Error('Invalid, duplicate or non-waivable practice exception.');
  seen.add(e.id);const target=atPointer(d,e.target);
  const old=previous?.ui?.practices?.exceptions?.find(x=>x.id===e.id);
  if(old&&(canonical(old)!==canonical(e)||canonical(atPointer(previous,old.target))!==canonical(target))) throw Error('Changed exception '+e.id+' needs a new id and review.');
 }
}
export function practiceSurfaces(d) {
 const card=d.ui?.card, html=Object.values(d.assets??{}).filter(a=>a?.media_type==='text/html').map(a=>a.text??'').join('\n');
 const pieces=JSON.stringify(card?.pieces??[]), processing=JSON.stringify(d.processing??{});
 const ui=!!card||!!d.ui?.portal;
 // A table or picture written in markup or built by script counts: tags in markup or script strings, createElement and new Image.
 const scan=scanHtml(html), visible=scan.comments.reduceRight((t,[from,to])=>t.slice(0,from)+t.slice(to),html), anyCase=names=>names.replace(/[a-z]/g,c=>'['+c+c.toUpperCase()+']');
 const tag=names=>scan.elements.some(e=>new RegExp('^(?:'+names+')$').test(e.name))||new RegExp('(?:<|\\\\u003c|\\\\x3c|\\\\u\\{0*3c\\})(?:'+names+')(?=[\\t\\n\\f\\r />]|\\\\u003e|\\\\x3e)','i').test(visible)||new RegExp('(?<![\\w$])createElement(?:NS)?\\s*(?:\\?\\.\\s*)?\\((?:[^,()]{0,300},)?\\s*[\'"`](?:'+anyCase(names)+')[\'"`]\\s*[,)]').test(visible);
 return {all:true,ui,tables:/"type":"table"/.test(pieces)||tag('table')||!!d.ui?.portal?.tables?.length,
 media:/"type":"(?:gallery|photo|video)"/.test(pieces)||tag('img|image|video')||/(?<![\w$.])new\s+(?:(?:window|globalThis|self)\.)?Image\b/.test(visible)||/"type":"photo"/.test(processing),
 capture:/camera|capture|photo|video/.test(processing+pieces+html),async:!!d.processing?.workflow||!!d.processing?.flows?.length||!!d.processing?.watches?.length||/Bridgit\.act/.test(html),
 data:!!d.processing?.tables?.length,editable:Object.keys(d.config_schema?.properties??{}).length>0||!!d.processing?.tables?.length,upgrade:true};
}
const RAW=new Set(['script','style','textarea','title','xmp','iframe','noembed','noframes','noscript']);
const decoded=value=>value.replace(/&#(?:x([0-9a-f]+)|([0-9]+));?/gi,(_,hex,dec)=>{const n=parseInt(hex??dec,hex?16:10);return n>0&&n<=0x10ffff?String.fromCodePoint(n):'�';}).replace(/&(Tab|NewLine|quot|apos|amp);/g,(_,name)=>({Tab:'\t',NewLine:'\n',quot:'"',apos:"'",amp:'&'}[name]));
// Read markup left to right like a browser's tokenizer. Comments, raw-text bodies and template contents make no elements; a tag cut off by the end of the text is dropped.
export function scanHtml(html) {
 const elements=[], comments=[], scripts=[]; let i=0, template=0;
 while(i<html.length) {
  const lt=html.indexOf('<',i); if(lt<0) break;
  if(html.startsWith('<!--',lt)) {
   let end; const close=/--!?>/g; close.lastIndex=lt+4;
   if(html.startsWith('<!-->',lt)) end=lt+5; else if(html.startsWith('<!--->',lt)) end=lt+6; else {const m=close.exec(html); end=m?m.index+m[0].length:html.length;}
   comments.push([lt,end]); i=end; continue;
  }
  if(/^<(?:!|\?|\/[^a-zA-Z>])/.test(html.slice(lt,lt+3))) {const end=html.indexOf('>',lt+2); i=end<0?html.length:end+1; comments.push([lt,i]); continue;}
  const head=/^<(\/?)([a-zA-Z][^\t\n\f\r \/>]*)/.exec(html.slice(lt,lt+256)); if(!head) {i=lt+1; continue;}
  const name=head[2].toLowerCase(), attributes={}; let j=lt+head[0].length, done=false;
  const attribute=/[\t\n\f\r \/]*(?:(>)|([^\t\n\f\r \/>][^\t\n\f\r \/>=]*)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)(")?|'([^']*)(')?|([^\t\n\f\r >]*)))?)/y;
  for(let m; (attribute.lastIndex=j, m=attribute.exec(html)) && m[0].length;) {
   j=attribute.lastIndex; if(m[1]) {done=true; break;}
   if(m[3]!==undefined&&!m[4]||m[5]!==undefined&&!m[6]) break;
   const key=m[2].toLowerCase(); if(!Object.hasOwn(attributes,key)) attributes[key]=decoded(m[3]??m[5]??m[7]??'');
  }
  if(!done) break;
  i=j;
  if(head[1]) {if(name==='template'&&template) template--; continue;}
  if(!template) elements.push({name,attributes});
  if(name==='template') template++;
  else if(name==='plaintext') break;
  else if(RAW.has(name)) {const close=new RegExp('</'+name+'(?=[\\t\\n\\f\\r />])','ig'); close.lastIndex=i; const end=close.exec(html)?.index??html.length; if(name==='script'&&!template) scripts.push(html.slice(i,end)); i=end;}
 }
 return {elements,comments,scripts};
}
export const htmlElements=html=>scanHtml(html).elements;
export const hasAttribute=(html,name)=>htmlElements(html).some(e=>Object.hasOwn(e.attributes,name));
// An opt-out is an element attribute set to off, or a script that sets one; text in comments, other text or inert templates is not.
export function hasOffAttribute(html,name) {
 const {elements,scripts}=scanHtml(html), key=name.toLowerCase(), prop=key.replace(/^data-/,'').replace(/-([a-z])/g,(_,c)=>c.toUpperCase());
 return elements.some(e=>e.attributes[key]==='off')||scripts.some(t=>new RegExp('setAttribute\\s*\\(\\s*([\'"`])'+key+'\\1\\s*,\\s*([\'"`])off\\2\\s*\\)|dataset\\s*(?:\\.\\s*'+prop+'|\\[\\s*([\'"`])'+prop+'\\3\\s*\\])\\s*=\\s*([\'"`])off\\4','i').test(t));
}
export function practiceOptOuts(d) {
 const out=[];
 const walk=(v,path)=>{
  if(!v||typeof v!=='object')return;
  if(object(v)&&v.type==='table'&&/^\/ui\/card\/pieces\/\d+$/.test(path)&&v.sort===false)out.push({practice:'TABLE-001',target:path});
  if(path.startsWith('/assets/')&&object(v)&&v.media_type==='text/html'&&typeof v.text==='string'){
   if(d.ui?.card?.asset===path.slice('/assets/'.length).replace(/~1/g,'/').replace(/~0/g,'~')&&!hasAttribute(v.text,'data-bridgit-ui'))out.push({practice:'UI-001',target:path});
   if(hasOffAttribute(v.text,'data-bridgit-sort'))out.push({practice:'TABLE-001',target:path});
   if(hasOffAttribute(v.text,'data-bridgit-viewer'))out.push({practice:'MEDIA-001',target:path});
  }
  for(const [k,x] of Object.entries(v)){if(path==='/ui'&&k==='practices')continue;walk(x,path+'/'+k.replace(/~/g,'~0').replace(/\//g,'~1'));}
 };
 walk(d,'');return out;
}
// The record the cloud fork step gives a copy of a package that has none. It credits no review: GOV ids are never counted as reviewed.
// Forks made before 15 Dec 2026 carry the older form, which named UPGRADE-001; neither form counts as a review of anything.
export const FORK_REVIEW = {decision:'no-new-practice',reason:'Written by the fork step. No practice has been reviewed for this copy yet.',practice_ids:['GOV-001']};
const OLD_FORK_REVIEW = {decision:'no-new-practice',reason:'Fork of an unchanged accessible immutable definition. Reassess before any customization.',practice_ids:['UPGRADE-001','GOV-001']};
export const isForkReview = review => [FORK_REVIEW,OLD_FORK_REVIEW].some(f=>canonical(f)===canonical(review??null));
function reviewGaps(q,results,catalog) {
 const fork=isForkReview(q.review), named=new Set(fork?[]:q.review.practice_ids), open=r=>!r.practice.startsWith('GOV-')&&!named.has(r.practice);
 const missing=results.filter(r=>open(r)&&(r.applicable&&catalog.practices.find(p=>p.id===r.practice).enforcement==='review'||r.targets.length)).map(r=>r.practice);
 // A fork record reviewed nothing, so everything that applies to the copy is still to review, including what the runtime enforces.
 const unreviewed=fork?results.filter(r=>open(r)&&(r.applicable||r.targets.length)).map(r=>r.practice):missing;
 // Count what a reader sees: invisible characters and punctuation runs are not words.
 const reason=q.review.reason.normalize('NFKC').replace(/\p{Cf}/gu,'').trim();
 return {missing,unreviewed,short:reason.length<MIN_REASON||(reason.match(/[\p{L}\p{N}]+/gu)??[]).length<5};
}
export function assessPractices(d,catalog,previous=null) {
 checkPracticeMetadata(d,catalog,previous);
 const q=d.ui?.practices, surfaces=practiceSurfaces(d), results=[];
 const optouts=practiceOptOuts(d), oldOptouts=previous?practiceOptOuts(previous):[];
 // A card in its own HTML (UI-001 opt-out) draws its controls, states, secrets and readiness itself: the shared runtime's defaults do not reach it.
 const unmanaged=optouts.some(o=>o.practice==='UI-001'), cardSide=p=>['ui','tables','media','capture','async'].includes(p.applicability)||['DATA-003','API-002'].includes(p.id);
 const oldExceptions=previous?.ui?.practices?.exceptions??[], words=x=>String(x).normalize('NFKC').replace(/\p{Cf}/gu,'').toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ')??'', same=(a,b)=>words(a)===words(b);
 const changed=target=>{try{return canonical(atPointer(previous,target))!==canonical(atPointer(d,target));}catch{return false;}};
 for(const p of catalog.practices) {
  const applicable=surfaces[p.applicability]===true;
  const exceptions=(q?.exceptions??[]).filter(e=>e.practice===p.id), problems=[];
  // An exception waives one detected opt-out. One that points at nothing, or copies the reason of an exception whose target changed, is not a review.
  for(const e of exceptions) {
   if(!optouts.some(o=>o.practice===p.id&&o.target===e.target)) problems.push('Exception '+e.id+' matches no '+p.id+' opt-out at '+e.target+'.');
   else if(!oldExceptions.some(x=>x.id===e.id)&&oldExceptions.some(x=>x.practice===p.id&&x.target===e.target&&same(x.reason,e.reason))&&changed(e.target)) problems.push('Exception '+e.id+' repeats the reason of an exception whose target changed.');
  }
  let status=!applicable?'not-applicable':p.enforcement==='review'?'unverified':'runtime-default';
  if(p.id==='GOV-001') status=q?'structural-pass':'fail';
  if(p.id==='GOV-002') status='unverified'; // No trusted test runner produces evidence yet; the package's own claims are not one.
  if(status==='runtime-default'&&unmanaged&&cardSide(p)) status='unverified';
  const targets=optouts.filter(o=>o.practice===p.id).map(o=>o.target);
  const unexcepted=targets.filter(target=>!exceptions.some(e=>e.target===target));
  const inherited=target=>oldOptouts.some(o=>o.practice===p.id&&o.target===target)&&canonical(atPointer(previous,target))===canonical(atPointer(d,target));
  if(applicable&&targets.length)status=unexcepted.length?(previous&&unexcepted.every(inherited)?'legacy-debt':'fail'):'proposed-exception';
  if(problems.length)status='fail';
  results.push({practice:p.id,revision:p.revision,applicable,status,checks:p.checks,targets,exceptions:exceptions.map(e=>e.id),...(problems.length?{problems}:{})});
 }
 // The review record names what the author had to judge: every applicable review practice and every practice with an opt-out in this package.
 const gov=results.find(r=>r.practice==='GOV-001');
 if(q&&gov) {
  const {missing,unreviewed,short}=reviewGaps(q,results,catalog), oldReview=previous?.ui?.practices?.review;
  // Nobody has reviewed a record carried over unchanged, or the one the fork step wrote: what it already missed is legacy debt. A gap new in this revision fails.
  let old=null;
  if(oldReview!==undefined&&canonical(oldReview)===canonical(q.review)) {try{old=reviewGaps(previous.ui.practices,assessPractices(previous,catalog).results,catalog);}catch{}}
  // The fork step adds no exception but the preserved-HTML one; a first record with any other is the author's own.
  const fork=!previous&&isForkReview(q.review)&&(q.exceptions??[]).every(e=>e.practice==='UI-001'&&e.id.startsWith('preserved-html-'));
  const owed=fork?missing:old?missing.filter(id=>old.missing.includes(id)):[];
  const due=missing.filter(id=>!owed.includes(id)), problems=[], debt=[];
  const listed=fork||old&&isForkReview(q.review)?unreviewed.filter(id=>!due.includes(id)):owed;
  if(due.length) problems.push('Name these in ui.practices.review.practice_ids: '+due.join(', ')+'.');
  if(listed.length) debt.push('Not yet reviewed: '+listed.join(', ')+'.');
  if(short) (old?.short?debt:problems).push('Give a review reason of at least '+MIN_REASON+' characters and five words.');
  if(problems.length) {gov.status='fail';gov.problems=[...(gov.problems??[]),...problems];}
  else if(debt.length&&gov.status==='structural-pass') gov.status='legacy-debt';
  if(debt.length) gov.debt=debt;
 }
 return {contract:CONTRACT,catalog:CATALOG_VERSION,catalog_source:catalog.format,guide:GUIDE,
  valid:!results.some(r=>r.status==='fail'),summary:Object.fromEntries(STATUSES.map(s=>[s,results.filter(r=>r.status===s).length])),behavior_verified:false,verification:'Structural results and runtime defaults are not behavioral or device test passes.',results};
}
export function requirePracticeChange(d,catalog,previous=null) {
 const report=assessPractices(d,catalog,previous);
 if(!report.valid) {const error=Error('Applet practice review required: '+report.results.filter(r=>r.status==='fail').map(r=>r.practice).join(', ')+'. '+report.results.flatMap(r=>r.problems??[]).map(x=>x+' ').join('')+GUIDE);error.report=report;throw error;}
 return report;
}
