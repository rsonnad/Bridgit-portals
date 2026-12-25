// How the applet works, path by path: what starts it, its steps in order, what it needs, what happens when a step
// fails and what is kept. Shown in the card and the page; flow.test.mjs checks it against the definition.
const span = s => s % 3600 === 0 ? (s === 3600 ? 'hour' : `${s / 3600} hours`) : s % 60 === 0 ? (s === 60 ? 'minute' : `${s / 60} minutes`) : `${s} seconds`;

export function orchestration(c) {
  const saved = 'A row in Owner checks (30 days)' + (c.keep_photos ? ', and its photo in Kept photos (30 days).' : ', without the photo.');
  const failed = 'The row says Camera failed or No answer, and nothing is guessed. It is not retried, because each try is paid.';
  return [
    { id: 'camera', watch: 'main', title: 'Camera watch', starts: `Every ${span(c.interval_s)}, once the owner starts it`,
      steps: ['Take one photo; several cameras take turns.', 'Compare it with that camera’s last photo on the host. No change: reuse the last answer, free.', 'Changed: ask Clef if a dog is visible, what it is doing and its mood.', `Count the activity when a dog is visible and Clef is at least ${Math.round(c.min_confidence * 100)}% sure.`],
      needs: `Camera access, internet for Clef, at most ${c.max_paid_per_hour} paid checks an hour`, fails: 'The check is skipped and leaves a gap. Gaps are unknown, never “no dog”.', keeps: `Episodes and daily counts for ${c.history_days} days. No photos.` },
    { id: 'sound', watch: 'audio', title: 'Sound watch', starts: 'Each loud sound, once the owner starts it',
      steps: ['Compare loudness on the host; quiet rooms send nothing.', 'Send five seconds to Clef: barking, growling, eating, drinking, other or unclear.', 'Count it.'],
      needs: `A chosen microphone, internet for Clef, at most ${c.sound_paid_per_hour} paid checks an hour`, fails: 'The sound is not counted.', keeps: `Sound episodes for ${c.history_days} days. No recordings.` },
    { id: 'heard', watch: 'audio', flow: 'dinner', title: 'Bowl check after eating or drinking sounds', starts: `Eating or drinking heard, at most once every ${span(c.bowl_cooldown_s)} for each`,
      steps: ['Run the bowl check.'], needs: 'The sound watch started', fails: 'If a bowl check is already running, this one is dropped.', keeps: saved },
    { id: 'deadline', watch: 'main', flow: 'dinner', title: 'Bowl check when no meal was seen', starts: `${c.meal_deadline}, when the camera watch counted no meal today`,
      steps: ['Run the bowl check.'], needs: 'The camera watch started, with at least one check today', fails: 'With no checks today it stays quiet, because a missing meal cannot be told from a stopped camera.', keeps: saved },
    { id: 'bowl', flow: 'dinner', title: 'Bowl check', starts: 'Check bowl now, or one of the two paths above',
      steps: ['Open a row in Owner checks.', 'Take a photo with the bowl camera; a network camera first turns to its saved bowl position.', 'Ask Clef if the bowl is full, eaten from or not visible.', 'Finish the row.', ...(c.keep_photos ? ['Keep the photo.'] : []), ...(c.meal_notices ? ['Send a notice with the answer.'] : [])],
      needs: `The bowl camera, internet for Clef, at most ${c.checks_per_day} a day`, fails: failed, keeps: saved },
    { id: 'activity', flow: 'review', title: 'Activity check', starts: 'Check pet activity',
      steps: ['Open a row in Owner checks.', 'Take a photo with the foreground camera.', 'Ask Clef if a dog is visible, what it is doing and its mood.', 'Finish the row.', ...(c.keep_photos ? ['Keep the photo.'] : []), ...(c.activity_notices ? ['Send a notice with the answer.'] : [])],
      needs: `The foreground camera, internet for Clef, at most ${c.checks_per_day} a day`, fails: failed, keeps: saved },
    { id: 'moments', flow: 'moment', title: 'Moments', starts: c.keep_moments ? `Every ${span(c.moment_every_s)}` : 'Off. Turn on Moments through the day to use it',
      steps: ['Open a row in Moments.', 'Take a photo with the monitoring camera.', 'Ask Clef the same questions as an activity check.', 'Finish the row.', 'Keep the photo only when a dog is at least 75% likely.'],
      needs: 'An Android host, the monitoring camera, internet for Clef', fails: failed + ' No notice is sent.', keeps: 'A row for every moment (30 days); a photo only when a dog is clearly visible.' },
  ];
}
