# HRV Reader

Resting heart-rate variability from a Garmin HRM 600 chest strap, in the browser, plus a ramp-test mode that estimates aerobic and anaerobic thresholds from DFA a1 and a drift-test mode that estimates LT1 from steady-state cardiac drift. The page talks to the strap with Web Bluetooth and keeps every session on the device. A demo mode generates synthetic beats so the whole flow works without hardware.

Nothing is uploaded to a server. Sessions are cached in `localStorage`. Chrome and Edge can also keep `hrv-data.json` in a folder you choose, such as Dropbox, OneDrive, or iCloud.

## Use it

1. Open the site in **Chrome or Edge on a computer**. Safari and Firefox do not implement Web Bluetooth; the page says so, and demo mode still works.
2. Unsnap the strap from your watch and disconnect it in Garmin Connect. The HRM 600 holds one Bluetooth link, and the watch will keep it.
3. Wet the electrodes, wear the strap snug, and tap the module if it is asleep.
4. Choose **Connect strap** and pick the HRM 600. Battery level is read when the strap exposes the standard Battery Service.
5. Pick a length (1, 2, 3, or 5 minutes; 2 is the default) and start. Sit still and breathe normally.
6. Save the result, with optional sleep, soreness, stress (each 1–5), and a note.

**Simulate strap** runs the same session on a synthetic RR series: a resting rhythm, respiratory sinus arrhythmia, a slower wave, and a few ectopic beats for the artifact filter.

The tab has to stay open. Web Bluetooth needs a secure context (HTTPS, or `localhost` during development). On a phone, use Bluefy. Locking the screen or switching apps can drop the Bluetooth link.

## Ramp test and DFA a1

Choose **Ramp test** on the measure page. The default protocol is a 2-minute lead-in at 7.5 mph, then 3-minute treadmill steps on a 0.1 mph ladder aimed at a fast runner (8.0, 8.5, 9.0, 9.5, 9.7, 10.0, 10.3 … 11.5 mph). A custom ladder can start at any 0.1 mph speed and climb by 0.1–0.5 mph. The live screen shows the current target speed and pace in large type, a countdown, and the next speed so you can change the treadmill before the step ends. At 15 seconds the next-step banner highlights. **−0.1 mph** and **+0.1 mph** record the speed you actually set. **Next step** is a full-width control. **Finish & Save** sits in a separate card at the bottom of the screen and only opens a confirmation: **Keep recording** returns to the live ramp with every beat kept, **Stop & Save session** ends the recording, and **Discard & lose data** is labelled as a wipe. **Start timer only** runs the coach with no strap; heart rate and RR stay blank unless a strap is paired or you match a Garmin FIT later. Where the browser allows it, a screen wake lock stays on and is requested again if you come back to the page.

DFA a1 is the slope of a log-log plot: integrate the mean-centred RR series, remove a straight line inside each box of 4 to 16 beats, and fit fluctuation against box size. It is recalculated on a rolling 2-minute window about every 8 seconds while recording, and every 10 seconds in the saved trace. Beats more than 20% from the local median (or outside 300–2000 ms) are replaced by interpolation. A window where more than 5% of beats were corrected is left out of the threshold fit and drawn in grey.

On a finished session with at least two minutes of RR, history plots DFA a1 with heart rate, reference lines at 0.75 and 0.5, and the step marks. Guided ramps also list each step’s speed, duration, average heart rate, average DFA a1, and artifact share. The aerobic threshold (LT1) is the heart rate where a1 crosses about 0.75. The anaerobic threshold (LT2) is where it crosses about 0.5. When the session stored treadmill speeds, LT1 and LT2 also show mph and min/mi. Lead-in windows are left out of that speed fit. A speed is reported only when DFA a1 falls as treadmill speed rises, and only inside the speeds that were actually run. If the fit is flat, inverted, or would place LT1 at the same or a faster speed than LT2, the cards show **Speed uncertain** instead of a backwards pace. LT1 heart rate is likewise withheld when it is not below LT2. LT2 from this method is less reliable. The heart rates come from a straight line through the valid windows, or from the first time the trace actually crosses, and only when heart rate rose enough for that line to land inside the recording. A short test, a flat heart rate, a noisy trace, or a test that never reaches the line is labelled as such.

Warm up before you start; the default lead-in is only two easy minutes. Hold each treadmill speed for the coached step. Repeat the test another day before trusting the heart rates. **Preview a demo ramp** saves nothing until you ask; it draws a synthetic step test so the chart can be inspected without 20 minutes of running.

Ramp tests, drift tests, and FIT imports stay off the resting HRV trend.

## Drift test and LT1

Choose **Drift test** on the measure page. The default protocol is a 15-minute warmup, then 60 minutes at 9.2 mph (6:31/mi). Warmup can be 0, 10, 15, or 20 minutes; the steady block can be 30, 45, or 60 minutes. Speed moves in 0.1 mph steps. An optional target heart rate is shown while you run. **Start timer only** runs the clock with no strap so a Garmin watch can hold the HRM 600.

The live screen shows **Warmup**, **Test · First Half**, or **Test · Second Half**. During warmup, **Start Test Now** is a tall control if you are ready early. **−0.1 mph** and **+0.1 mph** record speed changes with timestamps. After the first half, the screen shows live heart rate, first-half average HR (locked), second-half average HR, and cardiac drift % `((HR2 − HR1) / HR1) × 100`. **Finish & Save** sits in a separate card and only opens a confirmation: **Keep recording**, **Stop & Save session**, or **Discard & lose data**. Recording continues until you confirm.

A finished drift test stores first-half and second-half average HR, drift in bpm and percent, optional RMSSD for each half, and Pa:Hr decoupling when speed is present. Under 3.5% drift is **Below or at LT1**. 3.5–5.0% is **Right at LT1 ceiling**. Over 5.0% is **Above LT1**. History draws heart rate with warmup, first half, and second half shaded.

## Garmin FIT import

History has **Import FIT**. A watch activity recorded with **Log HRV** on (Settings → System → Data Recording) and the chest strap connected to the watch contains HRV messages (FIT global message 78). Those RR intervals, in milliseconds, are analysed the same way and can be saved as a session. Record messages supply heart rate, speed, and power when the file has them. A file with heart-rate records can also be imported as a **Drift test**, even without HRV messages: skip a warmup, set the test-block length, and preview first-half vs second-half drift before saving. If the file has speed, Pa:Hr decoupling is shown with a note that Garmin treadmill speed may be uncalibrated. A file with no heart rate and no HRV messages explains that Log HRV has to be on and that the strap has to be linked to the watch. The raw RR export for Kubios is unchanged.

## What the numbers mean

Intervals outside **300–2000 ms** are dropped. A remaining beat is dropped when it differs by **more than 20%** from the median of the in-range beats up to two places on either side (the beat itself is excluded; an exact 20% difference is kept). **Beats removed** is that count as a percentage of every RR interval in the session.

Time-domain results use the cleaned intervals, in order:

| Result | Definition |
| --- | --- |
| Mean HR | 60 000 / mean NN interval. This is the resting HR on the history chart. |
| RMSSD | Root mean square of successive differences (ms). |
| ln(RMSSD) | Natural log of RMSSD. |
| HRV score (Elite-style approximation) | `ln(RMSSD) × 20`. This is not the official Elite HRV score. |
| SDNN | Sample standard deviation of NN intervals (n − 1). |
| pNN50 | Percent of successive absolute differences greater than 50 ms. |
| SD1, SD2 | Sample standard deviations of the Poincaré pairs, perpendicular to and along the line of identity. |
| LF/HF | Welch PSD of the NN tachogram after linear interpolation to 4 Hz. LF is 0.04–0.15 Hz, HF is 0.15–0.40 Hz. Hann window, 50% overlap, segments of 256 samples (64 s) or the longest shorter power of two that fits. |

LF/HF is marked **unreliable under 2 minutes**. A completed 2, 3, or 5 minute session is treated as long enough; a 1 minute session is not.

Live RMSSD and the tachogram update from the cleaned beats while the clock runs. The strap’s heart-rate field is the live bpm; mean HR in the results comes from the RR intervals.

## History

The history view charts HRV score and resting HR, plus a **7-day rolling average** of each (a session exactly seven days earlier still counts). Export JSON or CSV, including raw and filtered RR. Import merges by id and skips duplicates. Tags can be edited later. Delete removes a session here and records a tombstone, so cloud sync and a connected folder drop that session on the other device too.

## Cloud sync

Phone and desktop share one history through `api/sessions`, a Vercel Function that stores a single JSON document in Vercel Blob. The object pathname is fixed and not a public filename (`addRandomSuffix: false`, overwrite allowed, private access). The client never talks to Blob directly.

Set these environment variables on the Vercel project. Names are exact:

| Name | Where | Purpose |
| --- | --- | --- |
| `BLOB_READ_WRITE_TOKEN` | Server only | Read-write token for the Blob store. `@vercel/blob` uses it for `get` and `put`. |
| `HRV_PASSPHRASE` | Server only | Shared secret. The function rejects any request whose `x-hrv-passphrase` header does not match, compared with a SHA-256 digest and `timingSafeEqual`. |

Create a **private** Blob store and connect it so the token is available. Do not prefix either name with `VITE_` — that would expose them in the browser bundle. Each device types the same passphrase into **Cloud sync** (saved in `localStorage` on that device) and turns the toggle on.

On load, and after every save, edit, delete, or import, the app GETs the document, merges it with the local cache, and PUTs the result. The merge is the folder-sync union by session id (this browser’s copy wins when both still have the session). Deletes are tombstones: if either side has deleted an id, that session is removed and the tombstone is kept, so the delete propagates. `localStorage` remains the cache. The card shows syncing, the last synced time, and errors.

`npm run dev` does not serve `/api/sessions`. `npm run build` bundles the function to `api/sessions.mjs` (one ESM file, `@vercel/blob` left external) so Node can load it when `package.json` has `"type": "module"`. The route is deployed with the site on Vercel. Locally, `vercel dev` serves it when the env vars are present.

## Sync folder

**Sync folder** uses the File System Access API (`showDirectoryPicker`) in Chrome or Edge. Pick a directory that your cloud drive already syncs. The app reads and writes `hrv-data.json` in that directory. The file is the same JSON export: every session, including raw RR.

The directory handle is stored in IndexedDB. After a restart the browser usually forgets write permission until you click **Reconnect folder**. Permission is requested only from that click. If the API is missing, the control explains that and the app keeps using `localStorage`.

On connect and on load (once permission is already granted), the file and the `localStorage` cache are merged by session id:

- Every id from either side is kept once.
- When both sides have the same id, this browser’s copy wins, so an edit that has not been written yet is not replaced by an older file.
- Sessions that exist only in the file are added, which is how a cleared browser gets its history back.
- The combined list is written back to the folder and saved to `localStorage`.

Saving a session, editing tags or notes, deleting, and importing all write the file again. Each session is also written beside it as `hrv-YYYY-MM-DD-HHMM.txt` (raw RR, one integer millisecond per line, for Kubios HRV Scientific Lite) and a matching `.json`. Deleting a session removes that pair. The card shows the folder name, the last synced time, and the error if a read or write fails.

History has **Export for Kubios** on each session and **Export all for Kubios**, which is a zip of those text files. On iPhone and Bluefy, if the download attribute is ignored, the file is offered through the share sheet or opened as a blob. A session under five minutes notes that Kubios wants that long for frequency-domain results. Possible Bluetooth gaps in the raw series are counted, and the exported numbers are left unchanged so Kubios can correct them.

## Develop

```bash
npm install
npm test
npm run dev
npm run build
```

`npm run build` typechecks and writes a static site to `dist/`. Vitest covers the Heart Rate Measurement parser (flags, 8- and 16-bit HR, energy expended, multiple RR intervals in 1/1024 s units), the HRV math (filter, time domain, Poincaré, 4 Hz interpolation, Welch LF/HF), DFA a1 (white, pink, and Brownian series, artifact correction, window exclusion, threshold regression), FIT parsing (synthetic HRV messages and a real Forerunner file recorded without Log HRV), the folder and cloud merge (union by session id, local copy wins, tombstones propagate deletes, raw RR kept), and API auth (missing token, missing passphrase, wrong passphrase, PUT then GET).

## Deploy

Vercel detects Vite and publishes `dist` with no extra configuration. Navigation uses the URL hash (`#history`), so the site does not need a rewrite rule and does not ship a `vercel.json`. Import the repository, leave the framework preset on Vite, and deploy.
