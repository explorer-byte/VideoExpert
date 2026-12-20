'use strict';
const assert = require('assert');
const C = require('../core.js');
let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok -', name); }

// Build windows: 10s silence, 10s loud speech, 10s silence, 10s loud
function windows(pattern) {
  const out = [];
  pattern.forEach(([dur, audio, motion]) => {
    for (let t = 0; t < dur; t += 0.25) out.push({ t: out.length * 0.25, dur: 0.25, audio, motion });
  });
  return out;
}

test('freestyle cuts dead time, keeps activity', () => {
  const segs = C.classify(windows([[10, 0.02, 0.01], [10, 0.9, 0.6], [10, 0.01, 0.02], [10, 0.85, 0.7]]), 'freestyle');
  const st = C.stats(segs, 40);
  assert.ok(st.savedPct >= 35 && st.savedPct <= 60, 'saved ' + st.savedPct);
  assert.strictEqual(st.keepCount, 2);
});

test('meetings mode is audio-driven', () => {
  // High motion, no audio (muted screen share waving) -> mostly cut in meetings
  const segs = C.classify(windows([[20, 0.0, 1.0]]), 'meetings');
  assert.ok(C.stats(segs, 20).keptTime < 5);
  // Speech with no motion -> kept
  const segs2 = C.classify(windows([[20, 0.8, 0.0]]), 'meetings');
  assert.ok(C.stats(segs2, 20).keptTime > 15);
});

test('skipTarget jumps over cut zones only', () => {
  const segs = [
    { start: 0, end: 10, keep: false }, { start: 10, end: 20, keep: true },
    { start: 20, end: 30, keep: false },
  ];
  assert.strictEqual(C.skipTarget(segs, 5), 10);
  assert.strictEqual(C.skipTarget(segs, 15), null);
  assert.strictEqual(C.skipTarget(segs, 25), 30); // nothing after -> end
});

test('tennis winners-only keeps only peak points', () => {
  const w = windows([[8, 0.5, 0.5], [15, 0.02, 0.02], [8, 0.95, 0.95], [15, 0.02, 0.02]]);
  const all = C.classify(w, 'tennis');
  const winners = C.classify(w, 'tennis', { tennis: { winnersOnly: true } });
  assert.ok(C.stats(all, 46).keepCount >= 2);
  assert.strictEqual(C.stats(winners, 46).keepCount, 1);
});

test('tennis long rallies filter short points', () => {
  const w = windows([[5, 0.9, 0.9], [15, 0.02, 0.02], [20, 0.8, 0.8], [10, 0.02, 0.02]]);
  const segs = C.classify(w, 'tennis', { tennis: { longRallies: true } });
  assert.strictEqual(C.stats(segs, 50).keepCount, 1);
  assert.ok(C.stats(segs, 50).keptTime >= 18);
});

test('sensitivity: cutting harder keeps less', () => {
  const w = windows([[10, 0.25, 0.25], [10, 0.9, 0.9], [10, 0.25, 0.25]]);
  const gentle = C.stats(C.classify(w, 'freestyle', { sensitivity: 1 }), 30).keptTime;
  const hard = C.stats(C.classify(w, 'freestyle', { sensitivity: 0 }), 30).keptTime;
  assert.ok(gentle > hard, gentle + ' > ' + hard);
});

test('short blips are absorbed, no flickery edits', () => {
  const w = windows([[10, 0.9, 0.9], [0.5, 0.0, 0.0], [10, 0.9, 0.9]]);
  const segs = C.classify(w, 'freestyle');
  assert.strictEqual(segs.filter(s => s.keep).length, 1);
});

test('highlights ranked, returned in time order', () => {
  const segs = [
    { start: 0, end: 5, keep: true, score: 0.5 }, { start: 10, end: 15, keep: true, score: 0.99 },
    { start: 20, end: 25, keep: false, score: 0.1 },
  ];
  const top = C.highlights(segs, 1);
  assert.strictEqual(top[0].start, 10);
});

test('chat parsing: modes, tennis filters, questions', () => {
  assert.strictEqual(C.parseInstruction('Just show me the moments where a decision was made').mode, 'meetings');
  const t = C.parseInstruction('Isolate the backhand points, winners only');
  assert.strictEqual(t.mode, 'tennis'); assert.strictEqual(t.tennis.winnersOnly, true);
  assert.strictEqual(C.parseInstruction('cut more aggressively').type, 'sensitivity');
  assert.strictEqual(C.parseInstruction('how much did you save?').topic, 'stats');
  assert.strictEqual(C.parseInstruction('summarise this').topic, 'summary');
});

test('summary + answers mention savings', () => {
  const segs = C.classify(windows([[10, 0.01, 0.01], [10, 0.9, 0.9]]), 'freestyle');
  assert.ok(C.summarise(segs, 20, 'freestyle', 'match.mp4').includes('match.mp4'));
  assert.ok(C.answerQuestion('stats', segs, 20, 'freestyle').includes('%'));
});

test('export: EDL + ffmpeg command', () => {
  const segs = [{ start: 1, end: 5, keep: true, label: 'Play', reason: 'Peak' }, { start: 5, end: 9, keep: false }];
  assert.strictEqual(C.edl(segs, 'a.mp4').keep.length, 1);
  const cmd = C.ffmpegCommand(segs, 'a.mp4');
  assert.ok(cmd.startsWith('ffmpeg -i "a.mp4"') && cmd.includes('concat=n=1'));
});

test('fmtTime', () => {
  assert.strictEqual(C.fmtTime(65), '1:05');
  assert.strictEqual(C.fmtTime(3661), '1:01:01');
});

console.log(`\n${passed} tests passed`);
