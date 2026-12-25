// The orchestration flow as data. The runner follows it, GET /v1/flow returns it and the page draws it.
export const FLOW = {
  id: 'portrait', name: 'From photo to portrait',
  triggers: [
    { id: 'phone', label: 'A style is tapped on the phone', about: 'The phone applet takes the photo, checks for the dog and saves a waiting row. The studio picks it up.' },
    { id: 'studio', label: 'A portrait is asked for in the studio or by an agent', about: 'POST /v1/portraits' },
    { id: 'upload', label: 'A photo is added', about: 'POST /v1/portraits/upload' }
  ],
  never: 'Nothing starts by itself. The camera stream is never read.',
  steps: [
    { id: 'photo', label: 'Take the photo', needs: ['The camera phone, awake and reachable'], gives: 'The dog photo', tries: 3, on_failure: 'Tries again twice, then the portrait fails. Nothing is spent.' },
    { id: 'check', label: 'Check for the dog', needs: ['The photo', 'The camera phone'], gives: 'Where the dog is in the photo', tries: 3, on_failure: 'No dog, or too small: the portrait stops before painting. An error: tries again twice, then fails.' },
    { id: 'describe', label: 'Write the instructions', needs: ['The style', 'The dog description, or what the phone saw'], gives: 'The painting instructions', tries: 1, on_failure: "Stops if the painter can't see the photo and nothing describes the dog." },
    { id: 'paint', label: 'Paint', needs: ['The chosen painter', 'Room under the limits'], gives: 'The portrait', tries: 4, on_failure: "Asks again for the same picture if the answer was lost. If it still isn't known, waits for you, so nothing is paid twice." },
    { id: 'report', label: 'Tell the phone', needs: ['A portrait started on the phone'], gives: 'The status in the phone applet', tries: 1, on_failure: 'The portrait is kept. The phone is told at the next look.' }
  ],
  states: { queued: 'Waiting its turn', working: 'Being made', painted: 'Painted', stopped: 'Stopped', failed: 'Failed', unsure: 'Needs you', cancelled: 'Cancelled' }
};
export const STEP_IDS = FLOW.steps.map(s => s.id);
