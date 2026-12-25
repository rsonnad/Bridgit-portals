// The applet's declarations. build.mjs puts them in the package (ui.card.data) and derives the install
// inputs and the settings table from them; the card runs, draws and reports exactly these.

export const SETTINGS = [
  { key: 'default_style', group: 'Story', label: 'Story style', help: 'Ask each time, or go straight to filming with one style.', type: 'choice', options: ['ask', 'kind', 'wild'], names: { ask: 'Ask each time', kind: 'Fireside', wild: 'Mischievous' }, default: 'ask' },
  { key: 'scene_camera', group: 'Filming', label: 'Camera for the surroundings', help: 'You can still switch in the viewfinder.', type: 'choice', options: ['rear', 'front'], names: { rear: 'Rear', front: 'Front' }, default: 'rear' },
  { key: 'video_seconds', group: 'Filming', label: 'Video length, seconds', help: '5 to 30.', type: 'integer', min: 5, max: 30, default: 20 },
  { key: 'frame_count', group: 'Filming', label: 'Pictures taken from the video', help: '2 to 8. These go to the story model.', type: 'integer', min: 2, max: 8, default: 6 },
  { key: 'portrait_camera', group: 'Filming', label: 'Camera for the portrait', help: 'You can still switch in the viewfinder.', type: 'choice', options: ['front', 'rear'], names: { rear: 'Rear', front: 'Front' }, default: 'front' },
  { key: 'portrait_timer', group: 'Filming', label: 'Portrait self-timer, seconds', help: '0 to 10. Starts when you tap the shutter.', type: 'integer', min: 0, max: 10, default: 0 },
  { key: 'use_places', group: 'Place', label: 'Use nearby places', help: 'Sends your location to Nearby Places.', type: 'boolean', default: true },
  { key: 'places_radius_m', group: 'Place', label: 'How far to look, metres', help: '50 to 1000.', type: 'integer', min: 50, max: 1000, default: 500 },
  { key: 'places_limit', group: 'Place', label: 'Places to look up', help: '1 to 10.', type: 'integer', min: 1, max: 10, default: 5 },
  { key: 'use_air', group: 'Place', label: 'Use air quality', help: 'Sends your location to Air Quality.', type: 'boolean', default: true },
  { key: 'if_place_fails', group: 'Place', label: 'If location or place services fail', help: 'Stop and say why, or write the story without them.', type: 'choice', options: ['stop', 'continue'], names: { stop: 'Stop', continue: 'Carry on' }, default: 'stop' },
  { key: 'intro_music', group: 'Telling', label: 'Play music while it is made', type: 'boolean', default: true },
  { key: 'narrate', group: 'Telling', label: 'Read the story aloud', help: 'Sends the story text to the voice service.', type: 'boolean', default: true },
  { key: 'illustrate', group: 'Telling', label: 'Draw an illustration', help: 'Sends the story text to the picture service.', type: 'boolean', default: true },
  { key: 'delete_captures', group: 'Privacy', label: 'Delete video and portrait after the tale', help: 'When off, they stay until you start a new tale or your capture memory expires.', type: 'boolean', default: false }
];

// by: who does it (you | device | cloud). needs: earlier steps that must have ended. when: settings, any of which turns it on.
// on_failure: stop ends the run, continue goes on without it; {setting} reads the choice from a setting.
export const ORCHESTRATION = {
  triggers: [
    { id: 'person', label: 'You choose a style, or start filming when a style is set.' },
    { id: 'agent', label: 'Your agent can open the filming step for you. You still film, take the portrait and reveal the story.' }
  ],
  automatic_from: 'check',
  steps: [
    { id: 'style', label: 'Choose a style', by: 'you', needs: [], gives: 'Fireside or mischievous', on_failure: 'wait' },
    { id: 'scene', label: 'Film the surroundings', by: 'you', needs: ['style'], call: 'POST /v1/camera/video', gives: 'A video and pictures from it', on_failure: 'wait', if_fails: 'The last accepted video stays selected. Film again.' },
    { id: 'portrait', label: 'Take a portrait', by: 'you', needs: ['scene'], call: 'POST /v1/camera/snapshot', gives: 'A portrait. Accepting it starts the rest.', on_failure: 'wait', if_fails: 'The last accepted portrait stays selected. Take it again.' },
    { id: 'check', label: 'Check this device', by: 'device', needs: ['portrait'], call: 'GET /v1/health', gives: 'Bridgit is new enough', timeout_s: 20, on_failure: 'stop' },
    { id: 'music', label: 'Play the opening music', by: 'device', needs: ['check'], when: ['intro_music'], call: 'POST /v1/speaker/play', timeout_s: 45, on_failure: 'continue', if_fails: 'The tale goes on in silence.' },
    { id: 'location', label: 'Find where you are', by: 'device', needs: ['check'], when: ['use_places', 'use_air'], call: 'GET /v1/location', gives: 'Coordinates, never saved', timeout_s: 60, on_failure: { setting: 'if_place_fails' } },
    { id: 'places', label: 'Look up nearby places', by: 'cloud', needs: ['location'], when: ['use_places'], call: 'POST /v1/services/context', gives: 'Place names for the story', timeout_s: 60, on_failure: { setting: 'if_place_fails' } },
    { id: 'air', label: 'Look up the air quality', by: 'cloud', needs: ['location'], when: ['use_air'], call: 'POST /v1/services/context', gives: 'Air conditions for the story', timeout_s: 60, on_failure: { setting: 'if_place_fails' } },
    { id: 'story', label: 'Write the story', by: 'cloud', needs: ['scene', 'portrait', 'places', 'air'], call: 'POST /v1/story/generate', gives: 'A title and about a minute of text', timeout_s: 240, on_failure: 'stop', if_fails: 'Your captures and place results are kept, so trying again starts here.' },
    { id: 'save', label: 'Save the story', by: 'device', needs: ['story'], call: 'POST /v1/applet/tables/stories/rows', gives: 'A row in My stories', timeout_s: 30, on_failure: 'continue', if_fails: 'The story stays on screen with the reason. It is not written again.' },
    { id: 'narration', label: 'Read it aloud', by: 'cloud', needs: ['save', 'music'], when: ['narrate'], call: 'POST /v1/speech/speak', gives: 'Audio, held until you reveal the story', timeout_s: 300, on_failure: 'continue', if_fails: 'The text still appears. Tap Listen again to retry.' },
    { id: 'illustration', label: 'Draw the illustration', by: 'cloud', needs: ['save'], when: ['illustrate'], call: 'POST /v1/story/image', gives: 'A full-screen picture card, held until the reveal', timeout_s: 480, on_failure: 'continue', if_fails: 'The story and narration are kept.' },
    { id: 'reveal', label: 'Reveal the story', by: 'you', needs: ['save'], call: 'POST /v1/story/reveal', gives: 'Text, voice and picture together', timeout_s: 30, on_failure: 'stop', if_fails: 'The story is saved in Stories.' },
    { id: 'cleanup', label: 'Delete the captures', by: 'device', needs: ['reveal', 'narration', 'illustration'], when: ['delete_captures'], call: 'DELETE /v1/captures/{id}', timeout_s: 30, on_failure: 'continue', if_fails: 'They expire with your capture memory.' }
  ]
};

// tier: agent | device | relay | service. when: settings, any of which turns it on.
export const TOPOLOGY = {
  hosts: 'One Android phone or tablet with cameras, a speaker and Bridgit device API 124 or newer. Bridgit 4.x, iPhone and Mac cannot show this card yet.',
  nodes: [
    { id: 'agent', tier: 'agent', kind: 'Managing agent', name: 'Your agent', role: 'Changes settings, reads stories and runs, starts or stops a tale.' },
    { id: 'device', tier: 'device', kind: 'Phone or tablet', name: 'This device', role: 'Runs every step in order and keeps the results.', parts: ['Cameras: surroundings and portrait', 'Location', 'Speaker: music and narration', 'Screen: story and picture', 'Storage: stories, runs, settings, capture memory'] },
    { id: 'relay', tier: 'relay', kind: 'Hosted service', name: 'Bridgit Cloud', role: 'Checks the signature and budget, then passes each request on.' },
    { id: 'places', tier: 'service', kind: 'Place service', name: 'Google Nearby Places', role: 'Names what is around you.', when: ['use_places'] },
    { id: 'air', tier: 'service', kind: 'Place service', name: 'Google Air Quality', role: 'Describes the air.', when: ['use_air'] },
    { id: 'writer', tier: 'service', kind: 'AI model', name: 'GLM 5.3 Flash (OpenRouter)', role: 'Looks at the pictures and writes the story.' },
    { id: 'voice', tier: 'service', kind: 'AI model', name: 'Cloudflare Aura 2', role: 'Reads the story aloud.', when: ['narrate'] },
    { id: 'artist', tier: 'service', kind: 'AI model', name: 'Azure GPT Image 2.5 Sunburst', role: 'Draws the illustration.', when: ['illustrate'] },
    { id: 'music', tier: 'service', kind: 'Audio file', name: 'bridgit.cc', role: 'Holds the opening music.', when: ['intro_music'] }
  ],
  links: [
    { from: 'agent', to: 'device', over: 'Bridgit API with your agent’s key', carries: 'Settings, status and history' },
    { from: 'device', to: 'relay', over: 'Signed HTTPS', carries: 'Only what each service below needs' },
    { from: 'relay', to: 'places', over: 'HTTPS', carries: 'Coordinates' },
    { from: 'relay', to: 'air', over: 'HTTPS', carries: 'Coordinates' },
    { from: 'relay', to: 'writer', over: 'HTTPS', carries: 'Video pictures, portrait, place and air results' },
    { from: 'relay', to: 'voice', over: 'HTTPS', carries: 'Story text' },
    { from: 'relay', to: 'artist', over: 'HTTPS', carries: 'Story title and text' },
    { from: 'device', to: 'music', over: 'HTTPS, straight from this device', carries: 'A request for the music, nothing about you' }
  ]
};

// functions work while the applet is open (POST /v1/applets/{id}/portal/call). None of them films, spends or reveals.
// routes work whether or not it is open.
export const AGENT = {
  functions: [
    { name: 'get_status', description: 'What is happening now: step, run, what it waits for, last problem' },
    { name: 'get_orchestration', description: 'The declared steps and triggers with the state of the current run' },
    { name: 'get_topology', description: 'Devices and services, what runs where, what each link carries, on or off' },
    { name: 'get_config', description: 'Every setting: value, where it came from, allowed values, problems' },
    { name: 'set_config', description: 'Change settings; checked as a whole, then saved and read back', params: { changes: 'object of setting to value' } },
    { name: 'reset_config', description: 'Return settings to their installed values', params: { keys: 'array of settings; leave out for all' } },
    { name: 'start_tale', description: 'Open the filming step. The person films and reveals', params: { style: 'kind or wild' } },
    { name: 'stop_tale', description: 'Stop the current run and its audio' },
    { name: 'show_view', description: 'Show one part of the applet', params: { view: 'tale, stories or setup' } },
    { name: 'open_story', description: 'Show a saved story', params: { id: 'row id in the stories table' } }
  ],
  routes: [
    { use: 'Read settings', call: 'GET /v1/applets/installed/{id}/tables/settings/rows' },
    { use: 'Set all settings', call: 'POST /v1/applets/installed/{id}/tables/settings/rows' },
    { use: 'Change some settings', call: 'PATCH /v1/applets/installed/{id}/tables/settings/rows/{row}' },
    { use: 'Read runs', call: 'GET /v1/applets/installed/{id}/tables/runs/rows' },
    { use: 'Read stories', call: 'GET /v1/applets/installed/{id}/tables/stories/rows' },
    { use: 'Installed values', call: 'POST /v1/applets/installed/{id}/update (you approve)' },
    { use: 'Read the budget', call: 'GET /v1/applets/{id}/budget' },
    { use: 'Open the applet', call: 'POST /v1/applets/{id}/portal/open' }
  ]
};
