# VideoExpert

A browser-based video viewer and editor that highlights key moments and
removes dead time. Load a video, run Smart Processing, and the timeline
splits into green Keep zones and greyed-out Dead time zones; playback then
skips the dead time automatically. Analysis runs locally in your browser,
so videos never leave your machine.

**What it does**

- Unified player and interactive timeline with auto-skip playback
- Freestyle, Meetings, Sports and Tennis modes (tennis includes
  between-points, first-serve faults, 5+ shot rallies and winners only)
- Mode switching re-edits instantly from the cached analysis
- Text and voice conversational sidebar for tailoring the edit
- Summary and highlights panel with clickable highlight clips
- Export as an edit decision list (JSON) plus a ready-to-run ffmpeg script

**Run it** (no build step, no dependencies; Chrome/Edge recommended)

```sh
python3 -m http.server 8000
# then visit http://localhost:8000
```

---

# VideoExpert

A modern, AI-assisted video viewer and editor. Load a video, hit
**Smart Processing**, and the timeline segments into green **Keep** zones and
greyed-out **Dead time / Cut** zones. Press play and playback automatically
skips the dead time — an instantly edited version.

## Run it

No build step, no dependencies. Either open `index.html` in Chrome/Edge, or:

```sh
python3 -m http.server 8000   # then visit http://localhost:8000
```

(A local server is recommended so voice input and audio decoding behave.)

## Features

- **Unified workspace** — player + interactive timeline (click to seek,
  double-click a zone to flip keep/cut), auto-skip playback toggle,
  keep-more/cut-harder sensitivity slider.
- **Modes** — General Freestyle (default, any video), Business Meetings
  (silence cutting, emphatic-speech/decision flagging), General Sports
  (downtime between plays), Tennis (between-points, first-serve faults,
  5+ shot rallies, winners only). Switching modes re-edits instantly from the
  cached analysis — no re-processing.
- **Conversational tailoring** — sidebar chat with text + voice input
  (Web Speech API, Chrome/Edge): "just show me decisions", "tennis, winners
  only", "cut more", "how much did you save?", "summarise this".
- **AI Summary & Highlights** — auto summary, time-saved stats, and a
  clickable Top Highlight Clips list that jumps the player to each moment.
- **Export** — edit decision list (JSON) + a ready-to-run ffmpeg script that
  renders the smart-cut video file.

## How the analysis works (and its honest limits)

This MVP is **local-first**: analysis runs entirely in the browser, so videos
never leave the user's machine (a real selling point for meetings).

- **Audio energy** — the audio track is decoded with WebAudio and RMS-scored
  in 0.25s windows (silence vs speech/action).
- **Motion** — frames are sampled on a canvas and frame-difference scored
  (live play vs static downtime).
- Each mode weights audio vs motion differently and applies its own
  thresholds, padding, and minimum segment lengths (`core.js`).

What this layer *cannot* do is understand content: it can't transcribe speech,
identify speakers, or tell a backhand from a forehand. That's the **AI
backend** step, designed to slot in behind the same UI:

1. Upload (or stream) audio → Whisper-style transcription → decisions/action
   items/speaker changes for Meetings; semantic search for chat Q&A.
2. Frame sampling → vision model → stroke/point classification for Tennis,
   play-type detection for Sports.
3. The backend returns the same segment format `core.js` already produces
   (`{start, end, keep, score, label, reason}`), so timeline, skip logic,
   highlights, chat and export all work unchanged.

## Tests

```sh
node tests/core.test.js
```

## Files

- `index.html` / `styles.css` — UI
- `app.js` — player, analysis pipeline, rendering, chat, voice
- `core.js` — pure editing logic (classification, skip logic, summaries,
  chat parsing, export), shared by browser and tests
