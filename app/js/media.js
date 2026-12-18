// Images (downscaled before storing) and voice recording.
export async function processImage(file, max = 1800) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch (e) {
    bmp = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
  }
  const w = bmp.width, h = bmp.height;
  const k = Math.min(1, max / Math.max(w, h));
  if (k === 1 && file.size < 900_000 && /jpe?g|png|webp|gif/.test(file.type)) return file;
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  const ctx = c.getContext('2d');
  const png = file.type === 'image/png' && file.size < 3_000_000;
  if (!png) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob(res, png ? 'image/png' : 'image/jpeg', 0.86));
}

export class Recorder {
  async start() {
    if (!navigator.mediaDevices || !window.MediaRecorder) throw new Error('Recording is not supported in this browser');
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const types = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'];
    const mimeType = types.find((t) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t));
    this.rec = new MediaRecorder(this.stream, mimeType ? { mimeType } : undefined);
    this.chunks = [];
    this.rec.ondataavailable = (e) => { if (e.data && e.data.size) this.chunks.push(e.data); };
    this.t0 = Date.now();
    this.rec.start(1000);
  }
  elapsed() { return this.t0 ? (Date.now() - this.t0) / 1000 : 0; }
  stop() {
    return new Promise((resolve) => {
      const done = () => {
        this.stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(this.chunks, { type: this.rec.mimeType || 'audio/webm' });
        resolve({ blob, seconds: Math.round(this.elapsed()) });
        this.t0 = 0;
      };
      if (this.rec.state === 'inactive') done(); else { this.rec.onstop = done; this.rec.stop(); }
    });
  }
  cancel() { try { this.rec.stop(); } catch (_) {} this.stream && this.stream.getTracks().forEach((t) => t.stop()); this.t0 = 0; }
}

export const fmtDur = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
