<div align="center">

# Resona

**Where Staff Notation, `alphaTex`, and Your Piano Resonate in Unison**

English | [简体中文](./README.zh-CN.md)

[![Live Demo](https://img.shields.io/badge/Live%20Demo-resona.honkai.today-2563eb?style=flat-square)](https://resona.honkai.today/)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981?style=flat-square)](./LICENSE)
[![React](https://img.shields.io/badge/React-19-61dafb?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-6-646cff?style=flat-square&logo=vite&logoColor=white)](https://vite.dev/)
[![alphaTab](https://img.shields.io/badge/alphaTab-1.9-f59e0b?style=flat-square)](https://alphatab.net/)
[![PWA](https://img.shields.io/badge/PWA-Offline%20Ready-14b8a6?style=flat-square)](https://vite-pwa-org.netlify.app/)
[![Web MIDI](https://img.shields.io/badge/Web%20MIDI-Digital%20Piano-8b5cf6?style=flat-square)](https://developer.mozilla.org/en-US/docs/Web/API/Web_MIDI_API)

A mobile-first, local-first PWA for reading grand-staff scores, editing `alphaTex` with character-level bidirectional sync, playing on a polyphonic virtual keyboard, connecting a USB digital piano via Web MIDI, and practicing with Synthesia-style **Wait Mode** — free, open-source, and offline-ready.

</div>

---

## Live Demo

Try it online at **[https://resona.honkai.today/](https://resona.honkai.today/)** (installable as an offline PWA with direct USB Web MIDI support over HTTPS).

---

## Features

### 1. Bidirectional Grand Staff ↔ `alphaTex` Sync
- **Character-to-Staff Linking**: Tap any note or beat on the rendered grand staff to highlight and scroll to its exact `alphaTex` token; move the cursor in the editor to highlight the simultaneous right-hand (RH) and left-hand (LH) beats on the staff and audition the chord.
- **Note Theory HUD**: Displays current measure & voice (`M1·V2`), chord symbol, pitch names, rhythm duration, key signature, and **Movable-Do / Fixed-Do** solfege & Jianpu (numbered notation).
- **Read Mode & Edit Mode**: Read Mode keeps tapping responsive on phones without popping up the soft keyboard; Edit Mode unlocks a **CodeMirror 6** editor with custom `alphaTex` syntax highlighting, live lexer/parser/semantic diagnostics, and undo/redo.
- **Flexible Viewing**: Page and Horizontal staff layouts, `65%–135%` zoom, draggable split-pane ratio, and Light / Dark themes.

### 2. Interactive Wait Mode (Synthesia-Style Practice)
- **Zero-Jitter Dedicated Sequencer**: Drives accompaniment MIDI and the score sync index directly at millisecond precision — avoiding AudioWorklet restarts, repeated count-ins, or abruptly cut accompaniment tails when pausing for user input.
- **Per-Hand Tracking & Error Attribution**: Practice **Right Hand** (auto-plays LH), **Left Hand** (auto-plays RH), **Both Hands**, or **Smart Follow Mute**.
  - In **Both Hands** mode, the treble (blue) and bass (orange) staff boxes are tracked independently: whichever hand lands first locks **green**, and mistakes highlight **only the offending hand's staff box in red** while the other stays intact.
  - Multi-note chords lock green key-by-key (no millisecond-exact simultaneous strike required); tie destinations are skipped automatically; includes an early-strike tolerance window, mechanical key debounce, live streak/accuracy bar, and one-tap **Skip**.
- Works with a USB digital piano (Web MIDI), the on-screen touch keyboard, or a desktop computer keyboard.

### 3. Bidirectional Web MIDI Electric Piano Integration
- **MIDI Out (Play Accompaniment on Your Piano)**: Routes unmuted accompaniment hand(s) straight to a connected USB digital piano while muting the browser synth and keeping score scrolling in lockstep.
  - Automatically detects **Roland SuperNATURAL** pianos (e.g., FP-10 / FP-30 / FP-30X / FP-60X / FP-90X, RP/HP/LX/GP/RD series) and selects **Channel 4** by default, while filtering out OS virtual loopback ports (`Midi Through`, etc.).
  - **Zero-Stuck-Note Tracking**: Releases only the notes triggered by Resona on stop or mid-playback hand mute — never cutting off keys the pianist is physically holding.
  - **Pedal Conflict Protection**: Defaults to `note-extend` sustain (avoiding `CC64` fights with your physical damper pedal), with optional raw `CC64` passthrough, `30%–120%` velocity scaling, test arpeggio, and one-click **MIDI Panic** (`CC64=0` + `CC123`).
- **MIDI In (Real-Time Input)**: Lights up played keys and sustain pedal state on the virtual keyboard in real time, drives Wait Mode judging, and optionally triggers the local SoundFont engine for silent MIDI controllers.

### 4. Multi-Piano / Band & Guitar TAB Mixer, Dual-Hand Audio & Practice Controls
- **Multi-Piano, Guitar TAB & Band Ensemble Support**: Natively parses multi-track `alphaTex` (`\track`) scores — two pianos, four-hand duets, or full bands (Piano + Acoustic/Electric Guitar TAB + Bass + Strings + Drums) — with instant **Full Score / Part View** switching, **Score+TAB / TAB-only / Score-only** toggle for stringed tracks, instrument-family tags, independent per-track **Mute / Solo / Volume** mixer, per-piano **RH / LH** hand isolation, independent sustain pedals, and automatic channel allocation skipping GM Percussion (`Ch 9`) with dedicated drum auditioning.
- **True Dual-Channel Hand Mute/Solo**: Splits each two-staff piano track into independent RH and LH MIDI channels so you can mute or solo any piano or hand live mid-playback without breaking grand-staff braces.
- **Multi-Part Interactive Wait Mode**: Pick any piano/part as your practice focus, mute it while keeping other pianos/parts audible, and Wait Mode smoothly plays the rest of the ensemble as live accompaniment while pausing at every note/chord of your part.
- **Realistic Sustain Pedal Rendering**: Parses `Ped. ... *` markings per track and applies smart `NoteOff` extension (clamped cleanly before pitch re-strikes) alongside standard `CC64` events, ensuring authentic damper resonance even inside TinySoundFont.
- **Tempo, Loop, Count-in & Metronome**: `50%–125%` tempo control, A–B measure looping, and a zero-dependency Web Audio woodblock count-in & metronome (works with piano-only SoundFonts that omit GM percussion Bank 128).
- **Mobile-Friendly Practice Bar**: Compact 7-button bottom bar with unified **Tempo & Loop** and **Parts / Hands & Wait** popovers that fit cleanly on 360px–390px screens.

### 5. Low-Latency Polyphonic Virtual Keyboard
- **32-Voice Web Audio Piano Engine**: Reuses the active `.sf2` / `.sf3` SoundFont via single-velocity-layer pruning (~80% lower RAM and decode overhead) with native `decodeAudioData` and an automatic chunked JS Vorbis fallback for iOS Safari.
- **Playability**: Multi-touch chords, scroll-lock glissando mode, virtual sustain pedal, Fit-All range overview, smart Auto-Center, and desktop keyboard mapping.

### 6. On-Demand SoundFont Manager (`.sf2` / `.sf3`)
- **Zero-Download Startup + Full GM & Solo Piano Catalog**: Launches instantly with bundled lightweight `SONiVOX` (1.3 MB, 132 full-GM presets + drum kits) and lets you download and cache curated open-source SoundFonts in IndexedDB (`MuseScore 3 Piano SF3`, `MS Basic GM SF3`, `FluidR3 Mono GM SF3`, `Abbey Steinway D SF2`, `GeneralUser GS GM SF2`), or import any local `.sf2` / `.sf3` file. Automatically detects when a multi-instrument score is opened under a piano-only SoundFont and offers one-click switching to full GM, while applying FluidSynth attenuation & SF2.01 filter compatibility patches across all GM presets.
- **Automatic Compatibility Patching**: Normalizes stereo sample types, missing Bank 0 Preset 0 headers, and FluidSynth/MuseScore attenuation & filter curves for TinySoundFont.
- **Whitelisted Streaming Proxy**: Built-in `/api/soundfont-proxy` (both Node.js and Cloudflare Pages Function) streams whitelisted open-source SoundFonts cleanly without CORS errors or bloating the frontend bundle.

### 7. Local Folder Direct Connect & Remote Git Libraries
- **Local Folder Direct Connect (File System Access API)**: Mount any local folder on disk (including your Obsidian Vault or personal score folders) directly inside the **Local** tab. Recursively indexes `.atex` / `.alphatex` across nested subfolders (skipping `.git`, `.obsidian`, `node_modules`), detects external edits on disk, and supports optional **auto write-back** or one-click manual write-back straight to disk. Falls back cleanly to batch folder import on browsers without `showDirectoryPicker`.
- **Zero-Backend Multi-Device Git Sync (GitHub & Self-Hosted Gitea / Forgejo)**: Connect public or private **GitHub** repositories and self-hosted **Gitea / Forgejo** instances (including private LAN / Tailscale HTTPS servers unreachable from the public internet — requests go straight from your device's browser).
- **Subfolder Scopes & Tree Filtering**: Point directly at a whole repo or any nested subfolder (e.g., `https://github.com/user/my-music/hoyomix`, `/tree/main/hoyomix`, or Gitea `/src/branch/main/hoyomix`). Indexes `.atex` / `.alphatex` scores in 1 recursive tree call with instant subfolder chips and search.
- **SHA Incremental Offline Cache**: Tracks Git blob SHAs in IndexedDB — already-cached scores open instantaneously offline with zero network calls, detects upstream changes (`Update available`), supports one-tap batch offline caching, and protects local edits from accidental overwrites.
- **Privacy First**: Optional Personal Access Tokens (PAT) and OS directory handles are stored strictly in local browser storage and are never included in JSON backup exports.

### 8. Multi-Format Score Import (MuseScore / MusicXML / Guitar Pro), Library & Serverless Share Links
- **Zero-Dependency External Score Import (Practice-First)**: Directly imports **MuseScore 3/4 native projects (`.mscz` / `.mscx`)**, **MusicXML (`.mxl` / `.musicxml` / `.xml`)**, **Guitar Pro (`.gp` / `.gpx` / `.gp5` / `.gp4` / `.gp3`)**, and **Capella (`.cap` / `.capx`)** 100% offline in the browser (plus raw MusicXML / `.mscx` paste). Features a preview dialog with **per-track selection & 15 melodic channel budget warnings**, **automatic repeat/volta/D.C./D.S. linear unrolling** (keeping Wait Mode & accompaniment strictly aligned); native MuseScore parsing preserves exact `<tpc>` enharmonic spelling, hybrid sustain pedals, cross-staff (`<staffMove>`) relocation, merged linked guitar TAB, and 23 GM drum articulations.
- **Built-in Solo Piano Scores + Official Git Collection**: Ships with 6 complete two-hand solo piano `alphaTex` scores in [`scores/`](./scores) and comes pre-seeded with the official public-domain Git collection ([`qrzbing/resona-collections`](https://github.com/qrzbing/resona-collections), including the two-piano Canon in D duet and more ensemble/public-domain pieces with lazy sync & offline caching), plus one-click Single Piano, Two-Piano Duet, and Band templates.
- **IndexedDB Storage + Backup**: Full score library with favorites, per-score fingering/study notes, and one-click JSON backup & restore (merge or overwrite).
- **Obsidian Tab Flow Compatible**: Import/export standalone `.atex` files (embeddable via `![[score.atex]]`) and `.md` files (losslessly preserves surrounding Markdown notes above ` ```alphatex ` blocks; batch-imports multiple `alphatex` blocks from a single Markdown document).
- **Serverless Compressed Share Links**: Encodes scores (and optional notes) into self-contained URL hashes (`#s=1.<deflate-raw+base64url>` or `#p=<presetId>`) — zero backend database required. Supports copying raw URLs, Markdown links, Web Share API, and instant preview with one-tap save.

---

## Keyboard Shortcuts

### Read Mode Navigation
| Key | Action |
| --- | --- |
| `Space` | Play / Pause (also starts/pauses Wait Mode) |
| `←` / `→` | Previous / Next measure |
| `↑` / `↓` | Volume +10% / -10% (while playing) |

### Virtual Keyboard (Desktop)
When the virtual keyboard is open in Read Mode (with no drawer open):

| Range | Keys |
| --- | --- |
| Lower octave white keys (`C3`–`B3`) | `Z` `X` `C` `V` `B` `N` `M` |
| Main octave white keys (`C4`–`E5`) | `A` `S` `D` `F` `G` `H` `J` `K` `L` `;` |
| Main octave black keys (`C#4`–`D#5`) | `W` `E` `T` `Y` `U` `O` `P` |

---

## Web MIDI Compatibility

Web MIDI requires a **secure context** (`https://` or `http://localhost`).

| Platform & Browser | Web MIDI Support | Notes |
| --- | --- | --- |
| Windows / macOS / Linux — Chrome, Edge, Firefox | Supported | Connect via USB-B / USB-C MIDI cable; grant MIDI permission when prompted |
| Android — Chrome, Edge | Supported | Connect via USB OTG cable |
| iOS / iPadOS — Safari (WebKit) | Not supported | Apple WebKit currently lacks Web MIDI API; score reading, SoundFonts, virtual keyboard & Wait Mode (touch) work normally |

> **Roland FP-30X / SuperNATURAL Tip**: Roland's built-in SuperNATURAL Piano engine listens on **MIDI Channel 4** for external MIDI playback (Channels 1–3 use the lighter GM2 tone generator). Resona detects Roland devices automatically and defaults MIDI Out to Channel 4 with `note-extend` sustain to prevent pedal conflicts while you play along.

---

## Quick Start

### Prerequisites
- **Node.js 18+** (Node.js 20+ recommended) and `npm`

### 1. Clone & Install

```bash
git clone https://github.com/qrzbing/resona.git
cd resona
npm install
```

> **Note on Fonts & SoundFonts**: `@coderline/alphatab-vite` automatically provisions Bravura SMuFL music fonts and the default `sonivox.sf2` during `dev` and `build`. The recommended pruned `musescore-piano.sf3` (14.4 MB, MIT) is served directly from Cloudflare R2 CDN (`cdnUrl` in `src/data/soundfontCatalog.json`), with automatic fallback to `/api/soundfont-proxy` and official mirrors.

### 2. Develop, Typecheck & Build

```bash
# Start Vite dev server (accessible on LAN via --host, includes /api/soundfont-proxy)
npm run dev

# Run TypeScript type check
npm run typecheck

# Production build (outputs to dist/)
npm run build

# Preview with Vite
npm run preview
```

### 3. Local Production Server (with SoundFont Proxy)

```bash
npm run build
HOST=127.0.0.1 PORT=4173 node server.mjs
```

`server.mjs` serves `dist/` with SPA fallback, immutable asset caching, and the whitelisted `/api/soundfont-proxy` endpoint (respects `http_proxy` / `https_proxy` environment variables if set).

---

## Deployment

### Cloudflare Pages (Recommended)

Resona ships with a ready-to-use Cloudflare Pages Function at [`functions/api/soundfont-proxy.js`](./functions/api/soundfont-proxy.js), giving you free global HTTPS (required for PWA installation and Web MIDI) plus zero-buffering edge streaming for SoundFont downloads.

**Option A — Git Integration (Dashboard):**
- **Build command**: `npm run build`
- **Build output directory**: `dist`

**Option B — Wrangler CLI:**
```bash
npm run build
npx wrangler pages deploy dist --project-name=resona
```

---

## Project Structure

```text
resona/
├── functions/
│   └── api/soundfont-proxy.js   # Cloudflare Pages Function: whitelisted SoundFont proxy
├── public/                      # PWA icons & optional self-hosted SoundFont assets
├── scores/                      # Built-in two-hand piano .atex preset scores
├── server.mjs                   # Standalone Node.js production server
├── soundfontProxy.mjs           # Shared Node.js SoundFont streaming proxy (Vite dev & server.mjs)
├── vite.config.ts               # Vite + alphaTab + vite-plugin-pwa configuration
└── src/
    ├── App.tsx                  # Main orchestrator (sync, audio, MIDI, Wait Mode, drawers)
    ├── types.ts                 # Shared TypeScript domain interfaces
    ├── components/
    │   ├── TopBar.tsx           # Title/library trigger, SoundFont, MIDI, Notes, Share, mode & theme
    │   ├── ScorePane.tsx        # alphaTab grand-staff renderer, per-hand Wait Mode overlays
    │   ├── SyncBar.tsx          # Note theory HUD (pitch, solfege/Jianpu, RH/LH code chips)
    │   ├── TextPane.tsx         # CodeMirror 6 alphaTex editor with syntax & live diagnostics
    │   ├── PianoKeyboard.tsx    # Multi-touch + desktop polyphonic keyboard with Wait Mode feedback
    │   ├── PracticeBar.tsx      # Compact 7-button practice bar + Tempo/Loop & Hands/Wait popovers
    │   ├── LibraryDrawer.tsx    # Score library, .mscz/.mxl/.gp/.md/.atex import/export, Git/local sources & backup
    │   ├── MidiDrawer.tsx       # Web MIDI I/O device selector, Roland Ch 4 preset, sustain & panic
    │   ├── SoundFontDrawer.tsx  # Curated catalog download & local .sf2/.sf3 importer
    │   ├── NotesDrawer.tsx      # Per-score Markdown notes & fingering editor
    │   └── ShareSheet.tsx       # Serverless hash link generator & Markdown link exporter
    ├── data/
    │   ├── db.ts                # IndexedDB persistence (scores, prefs, cached SoundFonts) + fallback
    │   ├── presets.ts           # Built-in preset score registry & blank template
    │   ├── soundfontCatalog.json# Curated open-source SoundFont catalog & mirrors
    │   └── soundfontCatalog.ts  # Catalog helpers & built-in SONiVOX metadata
    └── engine/
        ├── alphatexSync.ts      # alphaTex AST -> character/beat/note bidirectional sync index
        ├── handAudio.ts         # Dual-channel RH/LH MIDI splitting & sustain pedal NoteOff extension
        ├── waitMode.ts          # Millisecond-precision interactive Wait Mode sequencer
        ├── webMidi.ts           # Web MIDI controller (targeted NoteOff, Roland detection, MIDI In)
        ├── livePianoAudio.ts    # 32-voice Web Audio live piano synth with limiter & sustain
        ├── livePianoPruner.ts   # Single-velocity-layer SF2/SF3 pruner for low-RAM live playback
        ├── livePianoDecoder.ts  # Native decodeAudioData + chunked JS Vorbis fallback for iOS
        ├── metronomeAudio.ts    # Zero-dependency Web Audio woodblock count-in & metronome
        ├── soundfontCompat.ts   # SF2/SF3 validator, TinySoundFont normalizer & mirror downloader
        ├── musicTheory.ts       # Key signatures, Movable/Fixed-Do solfege, Jianpu, pitch helpers
        ├── markdownCodec.ts     # .md / .atex parser & Obsidian-compatible lossless exporter
        ├── scoreImport.ts       # Unified MusicXML / Guitar Pro / Capella / MuseScore import & repeat unrolling
        ├── zipReader.ts         # Zero-dependency ZIP Central Directory reader + DecompressionStream inflate
        ├── mscz/                # Native MuseScore 3/4 (.mscz/.mscx) parser, cross-staff/pedal/TAB/drums & emitter
        ├── shareLink.ts         # deflate-raw + Base64URL hash encoder/decoder
        ├── gitSource.ts         # GitHub & Gitea/Forgejo URL parser, tree indexer & raw fetcher
        └── localDirSource.ts    # File System Access API local folder scanner, reader & write-back
```

---

## Tech Stack

- **Framework**: React 19, TypeScript 5.8, Vite 6
- **Music Rendering & Synth**: [`@coderline/alphatab`](https://alphatab.net/) 1.9 + `@coderline/alphatab-vite`
- **Code Editor**: CodeMirror 6 (`@codemirror/state`, `@codemirror/view`, `@codemirror/language`, `@codemirror/lint`, `@codemirror/commands`)
- **Offline & Storage**: `vite-plugin-pwa` (Workbox), `idb` (IndexedDB)
- **Audio & Hardware**: Web Audio API, Web MIDI API, native `CompressionStream` / `DecompressionStream`
- **Icons**: `lucide-react`

---

## Credits & Third-Party Assets

- **[alphaTab](https://alphatab.net/)** — Sheet music engraving, `alphaTex` parser, and TinySoundFont synthesizer.
- **[Bravura](https://github.com/steinbergmedia/bravura)** — SMuFL music font by Steinberg Media Technologies GmbH (SIL Open Font License 1.1).
- **[SONiVOX EAS SoundFont](https://android.googlesource.com/platform/external/sonivox/+/refs/heads/master)** — Bundled lightweight fallback SoundFont (Apache License 2.0).
- **Curated SoundFont Catalog** (downloaded on demand, not bundled in Git):
  - **MuseScore General / MS Basic / FluidR3 Mono** — MIT License (MuseScore / S. Christian Collins)
  - **Abbey Steinway D** — Free / Creative Commons (SoundFonts4U)
  - **GeneralUser GS** — Free / Open License (S. Christian Collins)
- **Built-in Sample Scores** (`scores/*.atex`) — Non-commercial piano arrangements of original compositions by HOYO-MiX, transcribed/arranged by 梅特纳的萍卡美娜, included solely for free personal study and piano practice.

---

## License

Source code is licensed under the [MIT License](./LICENSE). Third-party fonts, SoundFonts, and musical compositions remain under their respective licenses and attributions listed above.
