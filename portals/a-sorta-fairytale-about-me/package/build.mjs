import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const dir=new URL('.',import.meta.url),html=readFileSync(new URL('card.html',dir),'utf8');
const pkg={format:'bridgit-template/1',id:'a-sorta-fairytale-about-me',version:'1.3.2',kind:'applet',name:'A Sorta Fairytale About Me',summary:'Record and review a video of your surroundings and a portrait. Choose a fireside or mischievous fairy tale. Hear your own one-minute adventure read aloud.',runtime:{adapter:'bridgit.package.v1',applet_key:'a-sorta-fairytale-about-me',supports_dynamic_execution:false},budget:{limits:[{id:'day',usd:2,per:'day'},{id:'month',usd:10,per:'month'}]},config_schema:{type:'object',properties:{},required:[],additionalProperties:false},defaults:{},processing:{tables:[{id:'stories',label:'My stories',keep_days:365,max_rows:200,columns:{result:{type:'json',label:'Story',description:'One completed story object: title, narration (spoken story text), and mode kind or wild. No coordinates, provider place data, photos or video.'},status:{type:'choice',label:'Status',options:['done','failed']}}}]},permissions:{required:['camera','video','location','judgment','speaker','interactions','applet_data','captures'],optional:[],remote:['After you approve, your location goes to Nearby Places and Air Quality; your video frames, portrait and what those services found go to a cloud AI model that writes your story (GLM 5.3 Flash via OpenRouter); the story text goes to cloud AI services that illustrate and read it (Azure GPT Image 2.5 Sunburst, Cloudflare Aura 2).'],automatic_grants:false},ui:{inputs:{},card:{title:'A Sorta Fairytale About Me',asset:'card.html',data:{}}},assets:{'card.html':{media_type:'text/html',text:html,sha256:createHash('sha256').update(html).digest('hex')}},data_policy:{backend_default:'device_only',scope:['device_id','applet_instance_id'],device_only:{server_registration:false,uploads:false,remote_models:true,derived_telemetry:false,queue:false},enable:'Owner-approved installation permits deliberate video/photo captures, location context and hosted generation when the portrait is accepted.',disable:'Stop cancels presentation and discards late story results. Pause or remove revokes applet execution.',sharing:{role:'none'},retention:{local:'Your accepted video, pictures selected from it, and your portrait stay in owner-configured capture memory until deleted or expired; completed story text stays in the declared stories table for 365 days.',server:'Frames and portrait are sent to GLM 5.3 Flash through OpenRouter. Nearby Places and Air Quality receive coordinates. Story text is sent to Cloudflare Aura 2 and to Azure GPT Image 2.5 Sunburst for an illustration. Image results are retained privately by the backend for up to 24 hours and shown in a device interaction card. Content is not stored in backend call logs.'},execution:'Native capture and frame extraction; signed and budgeted GLM, Google Maps Platform and Aura 2 requests. No microphone capture.'}};
pkg.migration = {
 strategy: 'explicit_owner_opt_in',
 from: '1.3.1',
 rules: [],
 rollback: 'Reinstall an earlier approved version.'
};
pkg.ui.practices = {
  "contract": "bridgit-practices/1",
  "catalog": "1.0.0",
  "review": {
    "decision": "no-new-practice",
    "reason": "The story flow preserves completed narration after an image or history failure and discards late results after Stop. Existing recovery and cancellation practices cover these cases.",
    "practice_ids": [
      "GOV-001",
      "recover-save-failures",
      "stop-on-close",
      "choose-before-work",
      "UI-001",
      "visible-review",
      "capture-when-ready",
      "frame-guidance",
      "one-primary-action",
      "UI-002",
      "UI-003",
      "A11Y-002",
      "LAYOUT-001",
      "UPGRADE-003"
    ]
  },
  "exceptions": [
    {
      "id": "a-sorta-fairytale-about-me-custom-card-1-3-1",
      "practice": "UI-001",
      "target": "/assets/card.html",
      "reason": "The custom card coordinates native capture with narration and illustration.",
      "alternative": "Move these controls to managed components when they support this interaction.",
      "acceptance": [
        "Verify capture, explicit stop and discard of late story results."
      ],
      "review_on": "next change to the custom card"
    }
  ]
};
writeFileSync(new URL('applet.json', dir), JSON.stringify(pkg, null, 1) + '\n');
