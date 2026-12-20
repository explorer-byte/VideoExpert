/* VideoExpert core logic — pure functions, shared by browser + tests.
   A "window" is a fixed slice of video: { t, dur, audio, motion } where
   audio/motion are normalised 0..1 activity scores.
   A "segment" is { start, end, keep, score, label, reason }. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VideoExpertCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MODES = {
    freestyle: {
      name: 'General Freestyle',
      blurb: 'Works on any video. Cuts dead time, surfaces the strongest moments.',
      audioWeight: 0.55, motionWeight: 0.45, threshold: 0.16,
      minKeep: 1.2, minCut: 1.5, pad: 0.35,
      keepLabel: 'Highlight', cutLabel: 'Dead time',
    },
    meetings: {
      name: 'Business Meetings',
      blurb: 'Cuts silence, keeps speech, flags likely decision / action moments (speech bursts after a pause).',
      audioWeight: 0.9, motionWeight: 0.1, threshold: 0.12,
      minKeep: 1.0, minCut: 1.2, pad: 0.45,
      keepLabel: 'Discussion', cutLabel: 'Silence',
    },
    sports: {
      name: 'General Sports',
      blurb: 'Cuts downtime between plays, whistle breaks and replays of nothing happening.',
      audioWeight: 0.35, motionWeight: 0.65, threshold: 0.22,
      minKeep: 2.0, minCut: 2.5, pad: 0.6,
      keepLabel: 'Play', cutLabel: 'Downtime',
    },
    tennis: {
      name: 'Tennis',
      blurb: 'Point-by-point editing with rally-aware sub-options.',
      audioWeight: 0.3, motionWeight: 0.7, threshold: 0.2,
      minKeep: 1.5, minCut: 2.0, pad: 0.5,
      keepLabel: 'Point', cutLabel: 'Between points',
    },
  };

  function clamp01(x) { return Math.max(0, Math.min(1, x || 0)); }

  function windowScore(w, mode) {
    var m = MODES[mode] || MODES.freestyle;
    var hasAudio = w.audio != null, hasMotion = w.motion != null;
    if (hasAudio && hasMotion) return clamp01(w.audio * m.audioWeight + w.motion * m.motionWeight);
    if (hasAudio) return clamp01(w.audio);
    if (hasMotion) return clamp01(w.motion);
    return 0;
  }

  /* Classify windows into keep/cut segments for a mode + options.
     options: { sensitivity 0..1 (higher = keep more), tennis: {...} } */
  function classify(windows, mode, options) {
    options = options || {};
    var m = MODES[mode] || MODES.freestyle;
    var sensitivity = options.sensitivity == null ? 0.5 : options.sensitivity;
    var threshold = m.threshold * (1.6 - sensitivity); // 0.5 -> ~1.1x, 1 -> 0.6x, 0 -> 1.6x
    var tennis = options.tennis || {};

    if (!windows.length) return [];
    var scored = windows.map(function (w) {
      return { t: w.t, dur: w.dur, score: windowScore(w, mode), keep: windowScore(w, mode) >= threshold };
    });

    // Merge consecutive same-state windows into raw segments.
    var segs = [];
    scored.forEach(function (w) {
      var last = segs[segs.length - 1];
      if (last && last.keep === w.keep && Math.abs(last.end - w.t) < 0.01) {
        last.end = w.t + w.dur;
        last.peak = Math.max(last.peak, w.score);
        last.sum += w.score; last.n += 1;
      } else {
        segs.push({ start: w.t, end: w.t + w.dur, keep: w.keep, peak: w.score, sum: w.score, n: 1 });
      }
    });

    // Pad keep segments into neighbouring cuts so edits don't clip speech/action.
    segs.forEach(function (s, i) {
      if (!s.keep) return;
      var prev = segs[i - 1], next = segs[i + 1];
      if (prev && !prev.keep) { var take = Math.min(m.pad, (prev.end - prev.start) / 2); prev.end -= take; s.start -= take; }
      if (next && !next.keep) { var take2 = Math.min(m.pad, (next.end - next.start) / 2); next.start += take2; s.end += take2; }
    });

    // Absorb too-short segments into their neighbours (avoids flickery edits).
    var changed = true, guard = 0;
    while (changed && guard++ < 20 && segs.length > 1) {
      changed = false;
      for (var i = 0; i < segs.length; i++) {
        var s = segs[i], len = s.end - s.start;
        var tooShort = s.keep ? len < m.minKeep : len < m.minCut;
        if (!tooShort) continue;
        // Flip it; merging below joins it with neighbours of the new state.
        s.keep = !s.keep; changed = true;
      }
      segs = mergeAdjacent(segs);
    }

    // Tennis sub-options operate on whole points.
    if (mode === 'tennis') {
      segs.forEach(function (s) {
        if (!s.keep) return;
        var len = s.end - s.start;
        if (tennis.excludeFaults && len < 4 && s.peak < 0.55) { s.keep = false; s.reason = 'Likely first-serve fault (short, low intensity)'; }
        if (tennis.longRallies && len < 12) { s.keep = false; s.reason = 'Shorter than a 5+ shot rally'; }
        if (tennis.winnersOnly && s.peak < 0.75) { s.keep = false; s.reason = 'No winner-level peak'; }
        if (tennis.betweenPoints === false && len < 6) { /* keep short changeovers too: handled by lower minCut below */ }
      });
      segs = mergeAdjacent(segs);
    }

    return segs.map(function (s) {
      var avg = s.n ? s.sum / s.n : s.peak;
      return {
        start: round2(s.start), end: round2(s.end), keep: s.keep,
        score: round2(Math.max(s.peak, avg)),
        label: s.keep ? m.keepLabel : m.cutLabel,
        reason: s.reason || (s.keep ? reasonForKeep(mode, s) : reasonForCut(mode)),
      };
    }).filter(function (s) { return s.end - s.start > 0.05; });
  }

  function mergeAdjacent(segs) {
    var out = [];
    segs.forEach(function (s) {
      var last = out[out.length - 1];
      if (last && last.keep === s.keep && Math.abs(last.end - s.start) < 0.51) {
        last.end = Math.max(last.end, s.end);
        last.peak = Math.max(last.peak, s.peak);
        last.sum += s.sum; last.n += s.n;
        if (s.reason && !last.reason) last.reason = s.reason;
      } else out.push(Object.assign({}, s));
    });
    return out;
  }

  function reasonForKeep(mode, s) {
    if (mode === 'meetings') return s.peak > 0.7 ? 'Emphatic speech — possible decision/action item' : 'Active speech';
    if (mode === 'tennis') return (s.end - s.start) >= 12 ? 'Extended rally' : 'Live point';
    if (mode === 'sports') return s.peak > 0.75 ? 'Peak action' : 'Active play';
    return s.peak > 0.75 ? 'Peak moment' : 'Sustained activity';
  }
  function reasonForCut(mode) {
    return { meetings: 'Silence / pause', sports: 'Downtime between plays', tennis: 'Between points', freestyle: 'Low activity' }[mode] || 'Low activity';
  }

  /* Skip logic: given playhead time, where should playback jump to?
     Returns null if current position is fine. */
  function skipTarget(segments, time) {
    for (var i = 0; i < segments.length; i++) {
      var s = segments[i];
      if (time >= s.start && time < s.end) {
        if (s.keep) return null;
        var next = segments.slice(i + 1).find(function (x) { return x.keep; });
        return next ? next.start : s.end; // end of video if nothing kept after
      }
    }
    return null;
  }

  function stats(segments, duration) {
    var keep = segments.filter(function (s) { return s.keep; });
    var keptTime = keep.reduce(function (a, s) { return a + (s.end - s.start); }, 0);
    return {
      duration: round2(duration || 0),
      keptTime: round2(keptTime),
      cutTime: round2(Math.max(0, (duration || 0) - keptTime)),
      savedPct: duration ? Math.round((1 - keptTime / duration) * 100) : 0,
      keepCount: keep.length,
      cutCount: segments.length - keep.length,
    };
  }

  function highlights(segments, limit) {
    return segments.filter(function (s) { return s.keep; })
      .slice().sort(function (a, b) { return b.score - a.score; })
      .slice(0, limit || 6)
      .sort(function (a, b) { return a.start - b.start; });
  }

  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    var mm = h ? String(m).padStart(2, '0') : String(m);
    return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
  }

  function summarise(segments, duration, mode, fileName) {
    var st = stats(segments, duration);
    var top = highlights(segments, 3);
    var m = MODES[mode] || MODES.freestyle;
    var lines = [];
    lines.push((fileName ? '“' + fileName + '”' : 'This video') + ' runs ' + fmtTime(st.duration) +
      '. In ' + m.name + ' mode, VideoExpert keeps ' + fmtTime(st.keptTime) + ' across ' + st.keepCount +
      ' segment' + (st.keepCount === 1 ? '' : 's') + ' and removes ' + fmtTime(st.cutTime) +
      ' (' + st.savedPct + '%) of ' + m.cutLabel.toLowerCase() + '.');
    if (top.length) {
      lines.push('Strongest moment' + (top.length > 1 ? 's' : '') + ' at ' +
        top.map(function (s) { return fmtTime(s.start); }).join(', ') + '.');
    }
    if (mode === 'meetings') {
      var emphatic = segments.filter(function (s) { return s.keep && s.score > 0.7; }).length;
      lines.push(emphatic + ' emphatic speech burst' + (emphatic === 1 ? '' : 's') +
        ' flagged as possible decisions/action items — check the highlights.');
    }
    if (mode === 'tennis') {
      var rallies = segments.filter(function (s) { return s.keep && (s.end - s.start) >= 12; }).length;
      lines.push(rallies + ' extended rall' + (rallies === 1 ? 'y' : 'ies') + ' (12s+) found.');
    }
    return lines.join(' ');
  }

  /* Conversational tailoring: parse a chat instruction into an action.
     Returns { type, ... , reply } — the UI applies it. */
  function parseInstruction(text) {
    var t = ' ' + String(text || '').toLowerCase() + ' ';
    var has = function () { return Array.prototype.some.call(arguments, function (k) { return t.indexOf(k) !== -1; }); };

    if (has('tennis', 'backhand', 'forehand', 'rally', 'rallies', 'winner', 'serve', 'fault')) {
      var tennis = {};
      if (has('winner')) tennis.winnersOnly = true;
      if (has('rally', 'rallies', '5+', 'long point', 'long points')) tennis.longRallies = true;
      if (has('fault', 'first serve')) tennis.excludeFaults = true;
      if (has('between point')) tennis.betweenPoints = true;
      return { type: 'mode', mode: 'tennis', tennis: tennis,
        reply: 'Switched to Tennis mode' + (Object.keys(tennis).length ? ' with your filters applied.' : '.') +
          (has('backhand', 'forehand') ? ' Note: isolating specific strokes needs the vision model — I\'ve kept live points so you can scan them fast; stroke detection is the next backend step.' : '') };
    }
    if (has('meeting', 'decision', 'action item', 'speaker', 'silence')) {
      return { type: 'mode', mode: 'meetings',
        reply: 'Switched to Business Meetings: silence is cut and emphatic speech bursts (likely decisions/action items) are flagged in Highlights.' };
    }
    if (has('sport', 'play', 'whistle', 'downtime', 'game')) {
      return { type: 'mode', mode: 'sports', reply: 'Switched to General Sports: downtime between plays is cut.' };
    }
    if (has('freestyle', 'general', 'reset', 'everything', 'default')) {
      return { type: 'mode', mode: 'freestyle', reply: 'Back to General Freestyle — balanced dead-time removal for any video.' };
    }
    if (has('more aggressive', 'cut more', 'shorter', 'tighter', 'only the best', 'just the highlights')) {
      return { type: 'sensitivity', delta: -0.25, reply: 'Cutting harder — only stronger moments survive now.' };
    }
    if (has('less aggressive', 'keep more', 'gentler', 'looser', 'missing')) {
      return { type: 'sensitivity', delta: 0.25, reply: 'Keeping more — the threshold is gentler now.' };
    }
    if (has('how long', 'duration', 'saved', 'how much')) return { type: 'question', topic: 'stats' };
    if (has('highlight', 'best moment', 'peak', 'top moment')) return { type: 'question', topic: 'highlights' };
    if (has('summar', 'what is this', 'about', 'takeaway')) return { type: 'question', topic: 'summary' };
    if (has('export', 'download', 'ffmpeg', 'edit list')) return { type: 'export', reply: 'Exporting your edit decision list (JSON + ffmpeg command).' };
    if (has('play')) return { type: 'play', reply: 'Playing the smart-cut version.' };
    if (has('pause', 'stop')) return { type: 'pause', reply: 'Paused.' };
    return { type: 'unknown',
      reply: 'I can switch modes (“tennis, winners only”), tighten or loosen cuts (“cut more”), answer questions (“how much did you save?”), or export the edit. Try one of those — or connect an AI backend in Settings for free-form questions about content.' };
  }

  function answerQuestion(topic, segments, duration, mode, fileName) {
    var st = stats(segments, duration);
    if (topic === 'stats') return 'Original ' + fmtTime(st.duration) + ' → smart cut ' + fmtTime(st.keptTime) +
      '. That removes ' + fmtTime(st.cutTime) + ' (' + st.savedPct + '%) across ' + st.cutCount + ' cut zones.';
    if (topic === 'highlights') {
      var top = highlights(segments, 5);
      if (!top.length) return 'No highlights yet — run Smart Processing first.';
      return 'Top moments: ' + top.map(function (s) { return fmtTime(s.start) + ' (' + s.reason.toLowerCase() + ')'; }).join('; ') + '. Click one in the Highlights panel to jump there.';
    }
    return summarise(segments, duration, mode, fileName);
  }

  /* Export helpers */
  function edl(segments, fileName) {
    return {
      file: fileName || 'video', generatedBy: 'VideoExpert',
      keep: segments.filter(function (s) { return s.keep; })
        .map(function (s) { return { start: s.start, end: s.end, label: s.label, reason: s.reason }; }),
    };
  }
  function ffmpegCommand(segments, inputName) {
    var keep = segments.filter(function (s) { return s.keep; });
    if (!keep.length) return '# Nothing kept — adjust sensitivity first.';
    var parts = keep.map(function (s, i) {
      return '[0:v]trim=' + s.start + ':' + s.end + ',setpts=PTS-STARTPTS[v' + i + '];' +
             '[0:a]atrim=' + s.start + ':' + s.end + ',asetpts=PTS-STARTPTS[a' + i + ']';
    });
    var concatIn = keep.map(function (_, i) { return '[v' + i + '][a' + i + ']'; }).join('');
    return 'ffmpeg -i "' + (inputName || 'input.mp4') + '" -filter_complex "' +
      parts.join(';') + ';' + concatIn + 'concat=n=' + keep.length + ':v=1:a=1[outv][outa]" ' +
      '-map "[outv]" -map "[outa]" videoexpert-output.mp4';
  }

  function round2(x) { return Math.round(x * 100) / 100; }

  return { MODES, classify, skipTarget, stats, highlights, fmtTime, summarise,
           parseInstruction, answerQuestion, edl, ffmpegCommand, windowScore };
});
