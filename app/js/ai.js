// AI tools through the Claude API (online, user's own key). Nothing is sent unless an AI action runs.
import { renderStrokes } from './ink.js';
import { http } from './native.js';

export const MODELS = { 'claude-sonnet-5-5': 'Claude Sonnet 5.5 — best quality', 'claude-haiku-5-5': 'Claude Haiku 5.5 — faster, cheaper' };
export const INDEX_MODEL = 'claude-haiku-5-5';
const API = 'https://api.anthropic.com/v1/messages';

export async function ask({ key, model, system, content, maxTokens = 4096 }) {
  if (!key) throw new Error('Add your Claude API key in Settings → AI first');
  const body = JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: 'user', content }] });
  const headers = { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json', 'anthropic-dangerous-direct-browser-access': 'true' };
  let status, text;
  try {
    const r = await http('POST', API, headers, body);
    status = r.status; text = new TextDecoder().decode(r.body);
  } catch (e) { throw new Error('No connection to the Claude API. Check the internet connection.'); }
  let j = {};
  try { j = JSON.parse(text); } catch (_) {}
  if (status === 401) throw new Error('The Claude API key was rejected. Check it in Settings → AI.');
  if (status === 429) throw new Error('Claude API rate limit reached. Try again in a minute.');
  if (status < 200 || status >= 300) throw new Error((j.error && j.error.message) || `Claude API error ${status}`);
  return (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
}

export const imageBlock = (pngB64) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: pngB64 } });

// Render strokes of one page (or a region of a scroll note) to a PNG, black on white, for recognition.
export function inkPNG(strokes, region, pg = null, maxPx = 1400) {
  const [x0, y0, x1, y1] = region;
  const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
  const k = Math.min(maxPx / w, maxPx / h, 3);
  const c = document.createElement('canvas');
  c.width = Math.max(8, Math.round(w * k)); c.height = Math.max(8, Math.round(h * k));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  // light inks (highlighter, white) would vanish on white; draw everything dark except highlights
  const dark = strokes.map((s) => ({ ...s, c: s.t === 'hl' ? '#f4e27a' : (s.c === '#ffffff' ? '#000000' : s.c) }));
  renderStrokes(ctx, dark, k, y0, y0, y1, pg, x0);
  return c.toDataURL('image/png').split(',')[1];
}

// Regions with ink: whole pages for page notes; A4-sized bands for scroll notes.
export function inkRegions(strokes, pages) {
  const out = [];
  if (pages && pages.length) {
    for (const p of pages) if (strokes.some((s) => s.g === p.id)) out.push({ pg: p.id, region: [0, 0, 1000, p.h] });
    return out;
  }
  const free = strokes.filter((s) => s.g == null);
  if (!free.length) return out;
  const maxY = Math.max(...free.map((s) => s.bb[3]));
  for (let y = 0; y < maxY; y += 1414) if (free.some((s) => s.bb[3] > y && s.bb[1] < y + 1414)) out.push({ pg: null, region: [0, y, 1000, Math.min(maxY + 20, y + 1414)] });
  return out;
}

export const PROMPTS = {
  transcribe: 'Transcribe the handwriting in the image exactly as written. Keep the original language, wording and line breaks. Write mathematics as plain text or Unicode (for example x² + y² = r²). Output only the transcription with no commentary. If there is no handwriting, output nothing.',
  summarise: 'You summarise notes. Write a concise summary of the note: a one-line gist, then the key points as short bullet points ("- " at the start of each line). Use the language of the note. Output only the summary.',
  format: 'You tidy up notes. Rewrite the given note HTML into clean, well-structured HTML without changing its meaning or wording beyond fixing obvious typos. Use only these tags: h2, p, ul, ol, li, b, i, u, br. For to-do items use <ul class="checklist"><li>…</li></ul>, and keep data-checked="1" on items that were ticked. Output only the HTML, no code fences.',
  translate: (lang) => `Translate the note into ${lang}. Preserve paragraphs and lists (use "- " for bullet points). Output only the translation.`,
};
