const express = require('express');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const ffmpeg = require('ffmpeg-static');
const { randomUUID } = require('crypto');

const { HF_TOKEN, ACCESS_CODE, PORT = 3000 } = process.env;
const jobs = new Map();
const SPACE = process.env.HF_SPACE || 'zerogpu-aoti/wan2-2-fp8da-aoti-faster';

const { SUPABASE_URL: SU, SUPABASE_SERVICE_KEY: SK } = process.env;
const bucket = SU && SK ? require('@supabase/supabase-js').createClient(SU, SK).storage.from('videos') : null;

const app = express();
app.use(express.json({ limit: '8mb' }));
app.use(express.static('public'));
app.use('/api', (req, res, next) =>
  ACCESS_CODE && req.get('x-code') === ACCESS_CODE ? next() : res.status(401).json({ error: 'Wrong access code.' }));

async function make(photo, action) {
  const { Client, handle_file } = await import('@gradio/client');
  const hf = await Client.connect(SPACE, { token: HF_TOKEN, hf_token: HF_TOKEN });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-'));
  try {
    const styles = ['facing the camera', 'smiling gently', 'looking warmly at the camera'];
    let list = '';
    for (let i = 0; i < 3; i++) {
      const { data } = await hf.predict('/generate_video', {
        input_image: handle_file(photo),
        prompt: `The person is ${action}, ${styles[i]}. Same face, realistic, face clearly visible, gentle movement.`,
        steps: 4, duration_seconds: 5, randomize_seed: true
      });
      const link = data[0]?.video?.url || data[0]?.url;
      const clip = await fetch(link);
      if (!clip.ok) throw new Error('Clip download failed');
      await fs.writeFile(path.join(dir, `${i}.mp4`), Buffer.from(await clip.arrayBuffer()));
      list += `file '${i}.mp4'\n`;
    }
    await fs.writeFile(path.join(dir, 'list.txt'), list);
    const out = path.join(dir, 'out.mp4');
    await new Promise((ok, no) => execFile(ffmpeg, ['-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt'), '-c', 'copy', out], e => e ? no(e) : ok()));
    return await fs.readFile(out);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

app.post('/api/generate', (req, res) => {
  const { shots, action } = req.body;
  if (!HF_TOKEN) return res.status(503).json({ error: 'Add HF_TOKEN on the server to turn on automatic video.' });
  if (!Array.isArray(shots) || !String(shots[0]).startsWith('data:image/jpeg;base64,') || !action)
    return res.status(400).json({ error: 'A photo and an action are needed.' });
  const id = randomUUID();
  jobs.set(id, {});
  setTimeout(() => jobs.delete(id), 30 * 60 * 1000).unref();
  make(Buffer.from(shots[0].split(',')[1], 'base64'), String(action).slice(0, 100))
    .then(video => Object.assign(jobs.get(id) || {}, { video }))
    .catch(e => { console.error(e.message || e); Object.assign(jobs.get(id) || {}, { failed: true }); });
  res.json({ id });
});

app.get('/api/result/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'That video is no longer here. Try again.' });
  if (job.failed) return res.status(502).json({ error: 'The video was not made. Today’s free limit may be used up, or the video service is busy. Check the server log.' });
  if (!job.video) return res.status(202).json({});
  res.type('video/mp4').send(job.video);
});

app.use('/api/cloud', (req, res, next) =>
  bucket ? next() : res.status(503).json({ error: 'Cloud storage is not set up.' }));
const fail = res => e => { console.error(e.message); res.status(502).json({ error: 'Cloud storage failed.' }); };
const must = ({ data, error }) => { if (error) throw error; return data; };
const safe = n => String(n).replace(/[^a-zA-Z0-9._-]/g, '_');

app.post('/api/cloud', express.raw({ type: 'video/*', limit: '50mb' }), (req, res) =>
  bucket.upload(`${Date.now()}-${safe(req.query.name)}.mp4`, req.body, { contentType: req.get('content-type') })
    .then(must).then(() => res.json({ ok: true })).catch(fail(res)));
app.get('/api/cloud', (req, res) => bucket.list('', { limit: 100 }).then(must).then(async files => {
  const out = [];
  for (const f of files.filter(f => f.name.endsWith('.mp4')))
    out.push({ name: f.name, url: must(await bucket.createSignedUrl(f.name, 3600)).signedUrl });
  res.json(out);
}).catch(fail(res)));
app.delete('/api/cloud/:name', (req, res) =>
  bucket.remove([safe(req.params.name)]).then(must).then(() => res.json({ ok: true })).catch(fail(res)));

app.listen(PORT, () => console.log('Running on port ' + PORT));
