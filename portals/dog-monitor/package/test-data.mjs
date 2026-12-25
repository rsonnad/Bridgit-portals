// Made-up readings in the shapes the phone's sources return (WatchTally.summary, Watches.json, AppletTableStore.rows).
export function sample(now, config) {
  const ago = min => new Date(now - min * 60000).toISOString(), ms = min => now - min * 60000;
  const labels = o => Object.fromEntries(Object.entries(o).map(([k, [episodes, minutes]]) => [k, { episodes, minutes, readings: Math.round(minutes * 6) }]));
  return { taken_at: new Date(now - 60000).toISOString(), sources: {
    activity: { last_seen_at: ago(3), last: { eating: ago(394), drinking: ago(59), resting: ago(3) }, today: { checks: 1440, watched_minutes: 240, labels: labels({ resting: [4, 171.5], eating: [1, 6.2], drinking: [3, 2.5], playing: [2, 18], moving: [9, 40.1], other: [0, 0] }) },
      episodes: [{ label: 'eating', start: ago(400), minutes: 6.2 }, { label: 'playing', start: ago(95), minutes: 11 }, { label: 'drinking', start: ago(60), minutes: 0.8 }, { label: 'resting', start: ago(48), minutes: 45 }] },
    camera: { user_paused: false, last_check: { at: ago(3), answers: { activity: { choice: 'resting' }, dog_present: { noul: 0.97 } } }, spec: { camera: config.monitor_camera, additional_cameras: config.additional_cameras } },
    sounds: { last: { barking: ago(130) }, today: { checks: 5, labels: labels({ barking: [2, 0.2] }) }, episodes: [{ label: 'barking', start: ago(130), minutes: 0.1 }, { label: 'eating', start: ago(400), minutes: 0.2 }] },
    mic: { user_paused: true, last_check: null, spec: { sound: { sources: config.microphones } } },
    last_check: { answers: { bowl: 'eaten' } },
    owner_checks: { count: 3, items: [
      { id: 'r3', at: ms(50), kind: 'activity', outcome: 'camera_failed', activity: null, bowl: null },
      { id: 'r2', at: ms(399), kind: 'bowl', outcome: 'done', activity: null, bowl: 'eaten' },
      { id: 'r1', at: ms(700), kind: null, outcome: null, activity: 'moving', bowl: null } ] },
    moments: { count: 1, items: [{ id: 'm1', at: ms(20), outcome: 'done', activity: 'resting', mood: 'relaxed' }] },
    photos: { count: 2, items: [{ id: 'p2', at: ms(20), photo: 'kept:b2', kind: 'moment' }, { id: 'p1', at: ms(399), photo: 'kept:a1', kind: 'bowl' }] },
  } };
}
