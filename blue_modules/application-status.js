// Sending back an application, and the applicant's side of it. A citizen who
// sees that an applicant's photo or video is unusable sends the application
// back: the Republic clears that part so the applicant uploads it again, and
// tells them why. The server contract is martianrepublic's
// docs/APPLICATION_SENT_BACK.md.
//
// User-facing words say "sent back", never "rejected", apart from the reason.
export const APPLICATION_STATUS_URL = 'https://martianrepublic.org/api/application/status';
export const SEND_BACK_URL = 'https://martianrepublic.org/api/applications/reject';

// The parts a citizen can send back, with the reason the applicant is shown.
export const SEND_BACK_REASONS = [
  { part: 'photo', reason: 'Photo is missing or not a real person' },
  { part: 'video', reason: 'Video is missing or incomplete' },
];
const PARTS = SEND_BACK_REASONS.map(item => item.part);
const reasonFor = part => SEND_BACK_REASONS.find(item => item.part === part)?.reason;

// The newest time the signed-in applicant's application was sent back and not
// answered yet: { part: 'photo' | 'video', reason, at }, or null. Throws when
// the Republic cannot be reached.
export async function fetchApplicationStatus({ token, get }) {
  const response = await get(APPLICATION_STATUS_URL, { headers: { Authorization: `Bearer ${token}` }, timeout: 15000 });
  const sentBack = response?.data?.sent_back;
  if (!sentBack || typeof sentBack !== 'object' || !PARTS.includes(sentBack.field)) return null;
  const reason =
    typeof sentBack.reason === 'string' && sentBack.reason.trim() ? sentBack.reason.trim().slice(0, 200) : reasonFor(sentBack.field);
  return { part: sentBack.field, reason, at: typeof sentBack.at === 'string' ? sentBack.at : null };
}

// "Your application was sent back: Photo is missing or not a real person.
// Update your photo and publish it again."
export function sentBackMessage({ part, reason }) {
  return `Your application was sent back: ${String(reason || reasonFor(part) || '').replace(/[.\s]+$/, '')}. Update your ${part} and publish it again.`;
}

// Where the applicant changes that part, and what the button says.
export const UPDATE_ACTIONS = {
  photo: 'Take a new photo',
  video: 'Record your video again',
};

// A citizen sends back an applicant's photo or video. Resolves to
// 'sent_back' or 'already_sent_back'; throws with a plain message otherwise.
export async function sendBackApplication({ token, post, applicant, part }) {
  if (!PARTS.includes(part)) throw new Error('Choose the photo or the video.');
  try {
    const response = await post(
      SEND_BACK_URL,
      { applicant, reason: part },
      { headers: { Authorization: `Bearer ${token}` }, timeout: 15000 },
    );
    const status = response?.data?.status;
    if (status !== 'sent_back' && status !== 'already_sent_back') throw new Error('The Republic did not confirm it.');
    return status;
  } catch (error) {
    throw new Error(sendBackError(error));
  }
}

function sendBackError(error) {
  const status = error?.response?.status;
  const message = error?.response?.data?.error;
  if (status === 429) return 'You have sent back several applications just now. Please wait a minute and try again.';
  if (status === 401) return 'Your sign-in to the Republic has ended. Open the app again and try once more.';
  if (typeof message === 'string' && message.trim()) return message.trim().slice(0, 200);
  if (error?.response) return 'The Republic could not send back this application. Please try again later.';
  return error?.message === 'The Republic did not confirm it.' ? error.message : 'Check your connection and try again.';
}

const hasLink = link => typeof link === 'string' && link.trim() !== '';

// The application screen keeps the photo and video on this phone. A part the
// Republic no longer has was sent back, so the copy here must not be used
// again, and an application already published must be published anew with the
// new part. `server` is the citizen record from the Republic; without an
// answer nothing changes. Returns the changes for the saved draft, or null.
export function sentBackDraftChanges(draft = {}, server) {
  if (!server || typeof server !== 'object') return null;
  const changes = {};
  if (draft.photo && !hasLink(server.avatar_link)) changes.photo = null;
  if (draft.video && !hasLink(server.liveness_link)) changes.video = null;
  if (!Object.keys(changes).length) return null;
  // The application was published with the part sent back: publish it anew.
  // A publication still on its way ('pending') is kept, never two at once.
  if (draft.publication?.status === 'submitted') changes.publication = null;
  return changes;
}
