const express = require('express');
const { GEMINI_API_KEY, GEMINI_MODEL = 'gemini-flash-latest', PORT = 3000 } = process.env;
const app = express();
app.use(express.json({ limit: '10kb' }));
app.use(express.static('public'));

const RULES = `You animate a cartoon character on a 480x640 canvas (y grows downward, ground at y=560).
Reply with JSON only:
{"sky":"#hex","ground":"#hex","loop":seconds,
"frames":[{"head":[x,y],"tilt":radians,"hip":[x,y],"lh":[x,y],"rh":[x,y],"lf":[x,y],"rf":[x,y],
"props":[{"e":"emoji","x":0,"y":0,"s":60}]}]}
Standing pose: head [240,210], hip [240,420], lh [150,400], rh [330,400], lf [200,555], rf [280,555].
The neck is 90 below the head. Keep arms under 160 long and legs under 150.
Give 6 to 12 frames that loop smoothly and show the requested action clearly with large movements.
Use emoji props for objects and places, the same number in the same order in every frame.
If the request is sexual, violent or humiliating, show the character shaking its head instead.`;

app.post('/api/animate', async (req, res) => {
  const action = String(req.body.action || '').slice(0, 200);
  if (!GEMINI_API_KEY) return res.status(503).json({ error: 'GEMINI_API_KEY is missing on the server.' });
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: RULES }] },
        contents: [{ parts: [{ text: 'Action: ' + action }] }],
        generationConfig: { responseMimeType: 'application/json' }
      })
    });
    const data = await r.json();
    if (!r.ok) throw new Error(r.status + ' ' + data.error?.message);
    const plan = JSON.parse(data.candidates[0].content.parts.map(p => p.text || '').join(''));
    const ok = f => ['head', 'hip', 'lh', 'rh', 'lf', 'rf'].every(k => Array.isArray(f[k]) && f[k].every(Number.isFinite));
    if (!plan.frames?.length || !plan.frames.every(ok)) throw new Error('Bad animation data');
    res.json(plan);
  } catch (e) {
    console.error(e.message);
    res.status(502).json({ error: 'Could not make that animation. Wait a minute and try again.' });
  }
});
app.listen(PORT, () => console.log('Running on port ' + PORT));
