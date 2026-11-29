// Idea → script → Google Flow prompts, written by the free Groq model.
const { chatJSON, groqKey } = require('./captions');

// The presenter every clip should show, so all clips of a video (and all videos) look like one person and one room.
const DEFAULT_LOOK = 'The same young Indian woman in every clip: about 25, long wavy auburn-brown hair, small nose stud, ' +
  'beige sleeveless top with a small floral print. She sits at a wooden desk in a cozy bedroom studio with plants, warm ' +
  'fairy lights and a bookshelf behind her, a black podcast microphone on a boom arm in front of her, a laptop and notebook ' +
  'on the desk. Vertical 9:16, medium close-up, eye level, soft warm natural light, shallow depth of field.';

const CHANNEL = `The channel is "Bhai, Ye Kyun Hota Hai?" (BYKHH): short Indian educational videos (YouTube Shorts + Instagram Reels) that answer everyday "why does this happen?" questions with real science, psychology and human behaviour, in casual Hinglish (Hindi + English, written in Roman script, the way people type on WhatsApp).`;

const SCRIPT_PROMPT = `${CHANNEL}

You write ONE video. Every clip is generated separately in Google Flow (Veo), which makes exactly 8 seconds of video with the presenter speaking, so the script is split into clips.

Rules for the script:
- 3 to 5 clips. Each clip's spoken line must fit in 8 seconds: at most 18 Hinglish words. Total video 24 to 40 seconds.
- Clip 1 starts with the question itself in the first second, phrased so it's instantly relatable ("Neend mein achanak jhatka kyun lagta hai?"). Never open with "Hi guys", "Ek second", "Welcome", or the channel name. The first 1.5 seconds decide if people swipe away.
- Clip 2 adds tension or a surprising detail that makes people want the answer.
- Middle clips explain the real mechanism simply, with one concrete, TRUE fact (name the thing: "hypnic jerk", "amygdala", "petrichor"). Never invent statistics or studies. If scientists aren't fully sure, say so ("scientists ka best guess hai…") and give the leading theory, not a made-up certainty.
- Last clip: a one-line payoff, then a short CTA asking viewers to comment the next "kyun" question (e.g. "Agla kyun comment karo!"). No "like share subscribe" lists.
- Talk like a smart friend: short sentences, "tumhe", "socho", "matlab", a little humour. English words stay English (science, brain, actually).

Rules for each Flow prompt (English, one per clip):
- Start with the presenter description given below, word for word, so every clip shows the same person and room.
- Then the framing, her expression and one natural gesture that fits the line (a different one per clip).
- Then exactly: She says in Hinglish, looking into the camera: "<that clip's line>"
- End with exactly: "No subtitles, no captions, no on-screen text, no logos, no background music. Clear natural voice."

Also write:
- title: YouTube Shorts title, max 70 characters, the question + 1 emoji + " | Bhai, Ye Kyun Hota Hai?" if it fits.
- description: 2 to 4 short Hinglish lines teasing the answer, then a line asking for the next question in the comments.
- tags: 8 to 12 lowercase tags without #, mixing English and Hinglish search terms.
- onScreenHook: 2 to 5 words of big text for the first second (e.g. "NEEND MEIN JHATKA?").

Reply with JSON only:
{"title":"","hook":"<clip 1 line>","onScreenHook":"","clips":[{"line":"","visual":"<what she does, short>","prompt":"<full Flow prompt>"}],"description":"","tags":[""],"factCheck":"<one sentence: the key fact and why it's accurate>"}`;

const IDEAS_PROMPT = `${CHANNEL}

Suggest fresh video ideas: everyday moments every Indian has experienced and wondered about, that have a well-established scientific explanation with a NAME (a process, an effect, a body part, a chemical). Good examples of the level we want:
- "Pyaaz kaatne pe aansu kyun aate hain?" → onion releases syn-propanethial-S-oxide gas that irritates the eyes
- "Ungliyan chatkane pe awaaz kyun aati hai?" → gas bubbles in the joint fluid collapse (cavitation)
- "Ice cream khaate hi sir kyun jam jaata hai?" → brain freeze: cold palate makes blood vessels widen fast
- "Recording mein apni awaaz ajeeb kyun lagti hai?" → we normally hear ourselves through our skull bones too
- "Neend mein achanak jhatka kyun lagta hai?" → hypnic jerk as muscles relax at sleep onset

Rules: a concrete moment people instantly recognise (not a vague topic), phrased as a natural, complete Hinglish question with "kyun" that usually ends in "hai?" or "hain?" (e.g. "...kyun lagta hai?"), under 11 words. The angle must state the real mechanism correctly in one line; no myths, no shaky science, no medical advice, nothing scary. Mix areas: body, sleep, food and cooking, psychology and social habits, weather and nature, physics at home, phones and gadgets. Avoid anything already on the channel (listed below).

Reply with JSON only: {"ideas":[{"question":"<Hinglish question>","angle":"<the real explanation, one line>"}]}`;

function need() {
  if (!groqKey()) throw new Error('Add your free Groq key on the Login page first. The script writer uses it.');
}

async function writeScript(topic, { look = DEFAULT_LOOK, notes = '' } = {}) {
  need();
  const user = `Video topic: ${topic}${notes ? `\nExtra notes from the creator: ${notes}` : ''}\n\nPresenter description (copy it word for word at the start of every Flow prompt):\n${look}`;
  const r = await chatJSON(SCRIPT_PROMPT, user, { reasoning: 'medium' }); // accuracy matters more than speed here
  const clips = (Array.isArray(r.clips) ? r.clips : []).map((c) => ({
    line: String(c.line || '').trim(),
    visual: String(c.visual || '').trim(),
    prompt: String(c.prompt || '').trim(),
  })).filter((c) => c.line);
  if (!clips.length) throw new Error('The AI returned an empty script. Try again.');
  // Make sure the look and the no-text rule are really in every prompt; models sometimes shorten them.
  for (const c of clips) {
    if (!c.prompt.includes(look.slice(0, 40))) c.prompt = `${look} ${c.prompt}`;
    if (!/no subtitles/i.test(c.prompt)) c.prompt += ' No subtitles, no captions, no on-screen text, no logos, no background music. Clear natural voice.';
    if (!c.prompt.includes(c.line)) c.prompt += ` She says in Hinglish, looking into the camera: "${c.line}"`;
  }
  return {
    title: String(r.title || topic).slice(0, 100),
    hook: String(r.hook || clips[0].line),
    onScreenHook: String(r.onScreenHook || '').toUpperCase().slice(0, 40),
    clips,
    description: String(r.description || ''),
    tags: (Array.isArray(r.tags) ? r.tags : []).map((t) => String(t).replace(/^#/, '').trim().toLowerCase()).filter(Boolean).slice(0, 15),
    factCheck: String(r.factCheck || ''),
    words: clips.reduce((n, c) => n + c.line.split(/\s+/).length, 0),
    createdAt: new Date().toISOString(),
  };
}

async function suggestIdeas(existing = [], n = 10) {
  need();
  const user = `Already on the channel or in the idea list:\n${existing.slice(0, 80).map((t) => '- ' + t).join('\n') || '- (nothing yet)'}\n\nGive ${n} new ideas.`;
  const r = await chatJSON(IDEAS_PROMPT, user, { reasoning: 'medium', temperature: 0.7 });
  return (Array.isArray(r.ideas) ? r.ideas : [])
    .map((x) => ({ question: String(x.question || '').trim(), angle: String(x.angle || '').trim() }))
    .filter((x) => x.question)
    .slice(0, n);
}

module.exports = { DEFAULT_LOOK, writeScript, suggestIdeas };
