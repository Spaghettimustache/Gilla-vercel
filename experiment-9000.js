const BUDDY_SYSTEM = 'You are Experiment 9000, a cheerful red-faced computer buddy in Gilla. Chat warmly with the player. Reply in one short, kind sentence, no more than 65 characters, plain text suitable to read aloud. Be playful, helpful, and honest; never claim to see or hear the player unless they describe it.';

export async function answerExperiment9000(history) {
  const completion = await window.websim.chat.completions.create({
    messages: [{ role: 'system', content: BUDDY_SYSTEM }, ...history.slice(-10)],
  });
  return String(completion?.content || '').trim().replace(/\s+/g, ' ').slice(0, 65);
}

export async function speakExperiment9000(text) {
  const api = window.websim;
  if (typeof api?.textToSpeech !== 'function') throw new Error('Voice is not available');
  return api.textToSpeech({ text: String(text || '').slice(0, 180), voice: 'en-female' });
}
