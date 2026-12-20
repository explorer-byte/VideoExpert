'use strict';
const C = window.VideoExpertCore;
const $ = (id) => document.getElementById(id);
const player = $('player');

const state = {
  file: null, fileName: '', duration: 0,
  mode: 'freestyle', windows: null, segments: [],
  sensitivity: 0.5, analysed: false,
};

/* ---------- loading ---------- */
function loadFile(file) {
  if (!file) return;
  state.file = file; state.fileName = file.name;
  state.windows = null; state.segments = []; state.analysed = false;
  player.src = URL.createObjectURL(file);
  $('emptyState').style.display = 'none';
  $('analyzeBtn').disabled = false;
  setStatus(`Loaded “${file.name}”. Pick a mode (Freestyle works on anything) and hit Smart Processing.`);
  renderAll();
}
$('fileInput').addEventListener('change', (e) => loadFile(e.target.files[0]));
const dz = $('dropZone');
['dragover', 'dragenter'].forEach(ev => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('dragover'); }));
['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('dragover'); }));
dz.addEventListener('drop', (e) => loadFile(e.dataTransfer.files[0]));
player.addEventListener('loadedmetadata', () => { state.duration = player.duration; renderTimeline(); });

/* ---------- modes ---------- */
function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll('.mode-tab').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
  $('modeBlurb').textContent = C.MODES[mode].blurb;
  $('tennisOptions').hidden = mode !== 'tennis';
  if (state.windows) reclassify();
}
document.querySelectorAll('.mode-tab').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
['optBetween', 'optFaults', 'optRallies', 'optWinners'].forEach(id => $(id).addEventListener('change', () => state.windows && reclassify()));
$('sensitivity').addEventListener('input', (e) => {
  state.sensitivity = 1 - e.target.value / 100; // slider right = cut harder = lower sensitivity
  if (state.windows) reclassify();
});

function tennisOpts() {
  return {
    betweenPoints: $('optBetween').checked,
    excludeFaults: $('optFaults').checked,
    longRallies: $('optRallies').checked,
    winnersOnly: $('optWinners').checked,
  };
}
function reclassify() {
  state.segments = C.classify(state.windows, state.mode, { sensitivity: state.sensitivity, tennis: tennisOpts() });
  renderAll();
}

/* ---------- analysis: audio energy + motion, fully local ---------- */
function setProgress(pct, text) {
  $('progressWrap').hidden = pct == null;
  if (pct != null) { $('progressBar').style.width = pct + '%'; $('progressText').textContent = text || ''; }
}
function setStatus(t) { $('statusLine').textContent = t; }

async function analyseAudio(file, duration) {
  const buf = await file.arrayBuffer();
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const audio = await ctx.decodeAudioData(buf);
  const winDur = 0.25, n = Math.ceil(duration / winDur), rms = new Array(n).fill(0);
  for (let ch = 0; ch < audio.numberOfChannels; ch++) {
    const data = audio.getChannelData(ch), sr = audio.sampleRate, per = Math.floor(sr * winDur);
    for (let i = 0; i < n; i++) {
      let sum = 0, count = 0;
      const start = i * per;
      for (let j = start; j < Math.min(start + per, data.length); j += 16) { sum += data[j] * data[j]; count++; }
      if (count) rms[i] += Math.sqrt(sum / count) / audio.numberOfChannels;
    }
  }
  await ctx.close();
  const sorted = [...rms].sort((a, b) => a - b);
  const p95 = sorted[Math.floor(sorted.length * 0.95)] || 1;
  return rms.map(v => Math.min(1, v / (p95 || 1)));
}

async function analyseMotion(duration, onProgress) {
  const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 36;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const step = Math.max(0.5, duration / 240); // cap at ~240 samples
  const samples = [];
  let prev = null;
  const wasPaused = player.paused, resumeAt = player.currentTime;
  player.pause();
  for (let t = 0; t < duration; t += step) {
    await seekTo(Math.min(t, duration - 0.05));
    try {
      g.drawImage(player, 0, 0, 64, 36);
      const px = g.getImageData(0, 0, 64, 36).data;
      const gray = new Float32Array(64 * 36);
      for (let i = 0; i < gray.length; i++) gray[i] = (px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2]) / 765;
      let diff = 0;
      if (prev) { for (let i = 0; i < gray.length; i++) diff += Math.abs(gray[i] - prev[i]); diff /= gray.length; }
      samples.push({ t, motion: Math.min(1, diff * 6) });
      prev = gray;
    } catch { samples.push({ t, motion: null }); } // tainted canvas etc.
    onProgress(t / duration);
  }
  await seekTo(resumeAt);
  if (!wasPaused) player.play();
  return { samples, step };
}
function seekTo(t) {
  return new Promise(res => {
    const done = () => { player.removeEventListener('seeked', done); res(); };
    player.addEventListener('seeked', done);
    player.currentTime = t;
    setTimeout(done, 1200); // never hang on a stubborn seek
  });
}

$('analyzeBtn').addEventListener('click', async () => {
  if (!state.file) return;
  $('analyzeBtn').disabled = true;
  const duration = state.duration || player.duration;
  try {
    setProgress(5, 'Listening to the audio track…');
    let audioScores = null;
    try { audioScores = await analyseAudio(state.file, duration); }
    catch { setStatus('No decodable audio track — analysing picture motion only.'); }

    setProgress(35, 'Watching for motion…');
    const { samples, step } = await analyseMotion(duration, p => setProgress(35 + p * 60, 'Watching for motion…'));

    const winDur = 0.25, windows = [];
    for (let t = 0; t < duration; t += winDur) {
      const s = samples[Math.min(samples.length - 1, Math.floor(t / step))];
      windows.push({
        t: Math.round(t * 100) / 100, dur: winDur,
        audio: audioScores ? audioScores[Math.min(audioScores.length - 1, Math.floor(t / winDur))] : null,
        motion: s ? s.motion : null,
      });
    }
    state.windows = windows; state.analysed = true;
    reclassify();
    const st = C.stats(state.segments, duration);
    setStatus(`Done. ${C.MODES[state.mode].name} keeps ${C.fmtTime(st.keptTime)} of ${C.fmtTime(st.duration)} — ${st.savedPct}% dead time removed. Press play and watch it skip.`);
    addMsg('ai', C.summarise(state.segments, duration, state.mode, state.fileName));
  } catch (err) {
    setStatus('Analysis hit a snag: ' + err.message);
  } finally {
    setProgress(null);
    $('analyzeBtn').disabled = false;
  }
});

/* ---------- playback skip logic ---------- */
player.addEventListener('timeupdate', () => {
  $('timeReadout').textContent = `${C.fmtTime(player.currentTime)} / ${C.fmtTime(state.duration)}`;
  const ph = $('playhead');
  if (state.duration) { ph.hidden = false; ph.style.left = (player.currentTime / state.duration * 100) + '%'; }
  if (!$('skipToggle').checked || player.paused || !state.segments.length) return;
  const target = C.skipTarget(state.segments, player.currentTime);
  if (target != null && target > player.currentTime + 0.05) {
    if (target >= state.duration - 0.1) { player.pause(); setStatus('Smart cut finished — that was the last kept moment.'); }
    else player.currentTime = target;
  }
});

/* ---------- rendering ---------- */
function renderTimeline() {
  const tl = $('timeline');
  tl.querySelectorAll('.seg').forEach(el => el.remove());
  if (!state.duration) return;
  for (const s of state.segments) {
    const el = document.createElement('div');
    el.className = 'seg ' + (s.keep ? 'keep' : 'cut');
    el.style.left = (s.start / state.duration * 100) + '%';
    el.style.width = ((s.end - s.start) / state.duration * 100) + '%';
    el.title = `${s.label} ${C.fmtTime(s.start)}–${C.fmtTime(s.end)} · ${s.reason} (double-click to flip)`;
    el.addEventListener('dblclick', (e) => { e.stopPropagation(); s.keep = !s.keep; renderAll(); });
    tl.appendChild(el);
  }
}
$('timeline').addEventListener('click', (e) => {
  if (!state.duration) return;
  const r = $('timeline').getBoundingClientRect();
  player.currentTime = (e.clientX - r.left) / r.width * state.duration;
});

function renderInsights() {
  const chips = $('statChips'), list = $('highlightList');
  $('exportBtn').disabled = !state.segments.length;
  if (!state.segments.length) {
    chips.innerHTML = ''; list.innerHTML = '<li class="muted">No highlights yet.</li>';
    return;
  }
  const st = C.stats(state.segments, state.duration);
  chips.innerHTML =
    `<span class="chip">Original <b>${C.fmtTime(st.duration)}</b></span>` +
    `<span class="chip">Smart cut <b>${C.fmtTime(st.keptTime)}</b></span>` +
    `<span class="chip">Dead time removed <b>${st.savedPct}%</b></span>` +
    `<span class="chip">Kept segments <b>${st.keepCount}</b></span>`;
  $('summaryText').textContent = C.summarise(state.segments, state.duration, state.mode, state.fileName);
  const top = C.highlights(state.segments, 8);
  list.innerHTML = top.length ? '' : '<li class="muted">Nothing kept at this sensitivity — slide toward “Keep more”.</li>';
  for (const s of top) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.innerHTML = `<span><span class="ts">▶ ${C.fmtTime(s.start)}</span> ${s.label}</span><span class="why">${s.reason} · ${C.fmtTime(s.end - s.start)}</span>`;
    btn.addEventListener('click', () => { player.currentTime = s.start; player.play(); });
    li.appendChild(btn); list.appendChild(li);
  }
}
function renderAll() { renderTimeline(); renderInsights(); }

/* ---------- export ---------- */
function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
}
function exportEdit() {
  if (!state.segments.length) return;
  download('videoexpert-edl.json', JSON.stringify(C.edl(state.segments, state.fileName), null, 2));
  download('videoexpert-render.sh', '#!/bin/sh\n# Render the smart-cut version with ffmpeg:\n' +
    C.ffmpegCommand(state.segments, state.fileName) + '\n');
  setStatus('Exported edit decision list (JSON) + an ffmpeg render script.');
}
$('exportBtn').addEventListener('click', exportEdit);

/* ---------- conversational tailoring ---------- */
function addMsg(who, text) {
  const div = document.createElement('div');
  div.className = 'msg ' + who; div.textContent = text;
  $('chatLog').appendChild(div);
  $('chatLog').scrollTop = $('chatLog').scrollHeight;
}
function handleInstruction(text) {
  addMsg('user', text);
  const action = C.parseInstruction(text);
  if (action.type === 'mode') {
    if (action.tennis) {
      if (action.tennis.winnersOnly) $('optWinners').checked = true;
      if (action.tennis.longRallies) $('optRallies').checked = true;
      if (action.tennis.excludeFaults) $('optFaults').checked = true;
      if (action.tennis.betweenPoints) $('optBetween').checked = true;
    }
    setMode(action.mode);
    if (!state.windows) addMsg('ai', action.reply + ' Load a video and run Smart Processing to apply it.');
    else addMsg('ai', action.reply);
  } else if (action.type === 'sensitivity') {
    state.sensitivity = Math.max(0, Math.min(1, state.sensitivity + action.delta));
    $('sensitivity').value = Math.round((1 - state.sensitivity) * 100);
    if (state.windows) reclassify();
    addMsg('ai', action.reply + (state.segments.length ? ' ' + C.answerQuestion('stats', state.segments, state.duration, state.mode) : ''));
  } else if (action.type === 'question') {
    addMsg('ai', state.segments.length
      ? C.answerQuestion(action.topic, state.segments, state.duration, state.mode, state.fileName)
      : 'Run Smart Processing first, then ask me that again.');
  } else if (action.type === 'export') { exportEdit(); addMsg('ai', action.reply); }
  else if (action.type === 'play') { player.play(); addMsg('ai', action.reply); }
  else if (action.type === 'pause') { player.pause(); addMsg('ai', action.reply); }
  else addMsg('ai', action.reply);
}
$('chatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('chatInput').value.trim();
  if (v) { handleInstruction(v); $('chatInput').value = ''; }
});
document.querySelectorAll('.chip-btn').forEach(b => b.addEventListener('click', () => handleInstruction(b.textContent)));

/* voice input */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
if (!SR) { $('micBtn').title = 'Voice input needs Chrome/Edge'; $('micBtn').disabled = true; }
else {
  const rec = new SR(); rec.lang = 'en-AU'; rec.interimResults = false;
  rec.addEventListener('result', (e) => handleInstruction(e.results[0][0].transcript));
  rec.addEventListener('end', () => $('micBtn').classList.remove('listening'));
  $('micBtn').addEventListener('click', () => { $('micBtn').classList.add('listening'); rec.start(); });
}

/* init */
setMode('freestyle');
addMsg('ai', 'Hi — drop in a video and hit Smart Processing. Then tell me how to tailor it: “just the decisions”, “tennis, winners only”, “cut more”, or ask “how much did you save?”');
