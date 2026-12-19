// ELEVEX Apps videos: intro card, live-app screen captures in a phone frame, outro card, with a voice-over,
// the ELEVEX header (below the platform's top bar), the website link as a footer, music and slick transitions.
// Spec (POST /render with "format": "elevexapps"):
// { format:"elevexapps", seed, accent:"#F5A623", bg:"#0b1424", url:"elevexapps.elevex.digital",
//   voice:"bm_daniel", speed:1.0 (stock voice; or give a part "audio":"https://...mp3" to use a recorded voice-over), music:"upbeat"|"calm"|"none", crf:19, icon_from:"https://app/" | icon_file:"assets/apps/x.webp",
//   intro:{ headline:"Heading *abroad*?|Travel informed.", kicker:"ELEVEX APPS", app:"Travel Safety Watch", say:"..." },
//   scenes:[ { headline:"Alerts *near you*", url:"https://...", viewport:[360,778], settle:1.5, localStorage:{k:"v"}, hide:"css selector",
//              steps:[ {wait:1}, {click:"text=Play"}, {type:"input", text:"hi"}, {scroll:600, over:1.5}, {eval:"js"} ], say:"narration" } ],
//   outro:{ name:"Travel Safety Watch", line:"Try it and tell us what you think", url:"travelsafetywatch.com", note:"...",
//           tester:{ title:"Want to be a tester on Google Play?", text:"Send us your email" }, say:"..." } }
// Each part lasts as long as its narration (plus a short pause); parts overlap by TRANS seconds in a transition (no sound).
import { chromium } from "playwright";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { run, sleep, launch, captureScene, fetchIcon } from "./freeapps.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FPS = 30;
const PY = process.env.PYTHON || "python3";
const PRESET = process.env.RENDER_PRESET || "medium";
const TRANS = 0.32;
const SCREEN = { x: 270, y: 470, w: 540, h: 1170 }; // the phone screen hole in elevexapps.html
const MIN = { intro: 2.4, scene: 3.4, outro: 3.6 };
const TRANSITIONS = ["smoothleft", "fade", "smoothright", "circleopen", "slideup", "fade"];

// on-screen caption text: the spoken URL ("Elevex apps dot Elevex dot digital") is written as the real address
const capText = (p) => p.spec.caption || (p.say || "").replace(/elevex apps dot elevex dot digital/gi, "elevexapps.elevex.digital");

export async function renderElevexApps(spec, { workDir, outFile, log = () => {} }) {
  await fs.mkdir(workDir, { recursive: true });
  const CRF = String(spec.crf || process.env.RENDER_CRF || "17");
  const warnings = [];
  const seed = Number(spec.seed ?? Math.floor(Math.random() * 1e6));
  const url = spec.url || "elevexapps.elevex.digital";
  const common = { accent: spec.accent, bg: spec.bg, url, site: spec.site_accent || "#9D7BFF" };

  // ---- 1. the parts, in order ------------------------------------------------------------
  const parts = [];
  if (spec.intro) parts.push({ kind: "intro", say: spec.intro.say || "", spec: spec.intro });
  for (const s of spec.scenes || []) parts.push({ kind: "scene", say: s.say || "", spec: s });
  if (spec.outro) parts.push({ kind: "outro", say: spec.outro.say || "", spec: spec.outro });
  if (!parts.some((p) => p.kind === "scene")) throw new Error("spec.scenes is required");

  // ---- 2. the voice-over decides how long every part is -----------------------------------
  const job = { voice: spec.voice || "bm_daniel", speed: spec.speed ?? 1.02, lang: spec.lang || "en-us", scenes: parts.map((p) => ({ say: p.spec.audio ? "" : p.say, caption: capText(p), hold: MIN[p.kind] })) };
  await fs.writeFile(path.join(workDir, "job.json"), JSON.stringify(job));
  await run(PY, [path.join(HERE, "tts.py"), path.join(workDir, "job.json"), workDir]);
  const timed = JSON.parse(await fs.readFile(path.join(workDir, "timed.json"), "utf8"));
  // pre-recorded voice-over (the same Noah voice as the HeyGen videos): spec.audio = URL of an mp3/wav/m4a for that part
  for (let i = 0; i < parts.length; i++) {
    const a = parts[i].spec.audio; if (!a) continue;
    const src = path.join(workDir, `vo_${i}.src`), wav = path.join(workDir, `scene_${i}.wav`);
    const r = await fetch(a); if (!r.ok) throw new Error(`voice-over download failed (${r.status}): ${a}`);
    await fs.writeFile(src, Buffer.from(await r.arrayBuffer()));
    await run("ffmpeg", ["-loglevel", "error", "-y", "-i", src, "-af", "silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse", "-ac", "1", "-ar", String(timed.sr), wav]);
    const speech = parseFloat((await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", wav])).trim());
    timed.scenes[i] = { dur: Math.round((0.25 + speech + 0.45) * 100) / 100, speech, words: [], wav };
  }
  parts.forEach((p, i) => { p.dur = Math.max(timed.scenes[i].dur, MIN[p.kind]); timed.scenes[i].dur = p.dur; });
  await fs.writeFile(path.join(workDir, "timed.json"), JSON.stringify(timed));
  // closed-caption words per part: the TTS timings, or an even spread over a recorded voice-over
  parts.forEach((p, i) => {
    const ts = timed.scenes[i]; let w = ts.words && ts.words.length ? ts.words : null;
    if (!w) { const txt = capText(p).split(/\s+/).filter(Boolean); const wt = txt.map((x) => x.length + 2 + (/[.,?!:]$/.test(x) ? 3 : 0)), tot = wt.reduce((a, b) => a + b, 0); let tt = 0.25; w = txt.map((x, k) => { const r = [x, Math.round(tt * 1000) / 1000]; tt += (ts.speech || 0) * wt[k] / (tot || 1); return r; }); }
    p.words = w; p.speechEnd = 0.25 + (ts.speech || 0);
  });
  let t = 0; parts.forEach((p) => { p.start = t; t += p.dur; });
  const total = t;
  parts.forEach((p, i) => { p.len = p.dur + (i < parts.length - 1 ? TRANS : 0); }); // overlap for the transition
  log(`voice-over done: ${parts.map((p) => p.dur.toFixed(1)).join(" + ")} = ${total.toFixed(1)}s`);

  const capEvents = [];
  const browser = await launch();
  let coverJpg = null;
  try {
    // ---- 3. app icon ---------------------------------------------------------------------
    let icon = null;
    if (spec.icon_file) { const f = path.join(HERE, spec.icon_file); const ext = path.extname(f).slice(1).replace("jpg", "jpeg"); try { icon = `data:image/${ext};base64,` + (await fs.readFile(f)).toString("base64"); } catch (e) { warnings.push("icon file: " + e.message); } }
    if (!icon) icon = await fetchIcon(browser, spec.icon_from || parts.find((p) => p.kind === "scene")?.spec.url);

    // A scene can show finished screens instead of a live capture: { image:"assets/apps/spaflow/g1.jpg" } or
    // { images:[...] } (shown one after another, evenly, each with a slow push-in). Screens are 540x1170-ratio stills.
    const stillScene = async (p, i) => {
      const list = (p.spec.images || [p.spec.image]).map((f) => path.join(HERE, f));
      for (const f of list) await fs.access(f);
      const per = p.len / list.length, W = SCREEN.w * 2, H = SCREEN.h * 2, nfr = Math.max(2, Math.round(per * FPS));
      const segs = [];
      for (let k = 0; k < list.length; k++) {
        const seg = path.join(workDir, `still${i}_${k}.mp4`);
        await run("ffmpeg", ["-loglevel", "error", "-y", "-i", list[k], "-vf", `scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},zoompan=z='1.0+0.0006*on':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${nfr}:s=${W}x${H}:fps=${FPS},format=yuv420p`,
          "-frames:v", String(nfr), "-c:v", "libx264", "-preset", PRESET, "-crf", CRF, "-pix_fmt", "yuv420p", "-r", String(FPS), seg]);
        segs.push(seg);
      }
      const out = path.join(workDir, `cap${i}.mp4`);
      await fs.writeFile(path.join(workDir, `still${i}.txt`), segs.map((f) => `file '${f}'\n`).join(""));
      await run("ffmpeg", ["-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", path.join(workDir, `still${i}.txt`), "-c", "copy", out]);
      return out;
    };

    // ---- 4. capture every app scene from the live app -----------------------------------------
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (p.kind !== "scene") continue;
      const sc = { ...p.spec, dur: p.len, screen: SCREEN };
      try {
        if (process.env.STUB_CAPTURE) { // local layout test only: a still instead of a live capture
          const out = path.join(workDir, `cap${i}.mp4`);
          await run("ffmpeg", ["-loglevel", "error", "-y", "-loop", "1", "-framerate", String(FPS), "-i", process.env.STUB_CAPTURE, "-vf", `scale=${SCREEN.w * 2}:${SCREEN.h * 2}:force_original_aspect_ratio=increase,crop=${SCREEN.w * 2}:${SCREEN.h * 2}`, "-t", String(p.len), "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", out]);
          p.cap = out;
        } else if (p.spec.image || p.spec.images) p.cap = await stillScene(p, i);
        else p.cap = await captureScene(browser, sc, workDir, i, warnings, log);
      } catch (e) { warnings.push(`scene ${i + 1} failed: ${e.message}`); p.cap = null; }
    }
    if (parts.filter((p) => p.kind === "scene").every((p) => !p.cap)) throw new Error("no scene could be captured: " + warnings.join(" | "));

    // ---- 5. static layers from the design page -------------------------------------------------
    const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 2 });
    await page.goto("file://" + path.join(HERE, "elevexapps.html"));
    await page.evaluate(() => Promise.all(["400 30px Inter", "600 30px Inter", "700 30px Inter", "800 90px Inter", "900 96px Inter"].map((f) => document.fonts.load(f, "Aa0"))));
    await page.waitForFunction(() => [...document.images].every((i) => i.complete), null, { timeout: 5000 }).catch(() => {});
    const shot = async (layer, data, file, alpha) => {
      await page.evaluate(([l, d]) => window.draw(l, d), [layer, data]);
      await page.waitForFunction(() => [...document.images].every((i) => i.complete), null, { timeout: 5000 }).catch(() => {});
      const bad = await page.evaluate(() => window.__problems || []);
      if (bad.length) throw new Error(`layout check failed (${layer}): ` + bad.join("; "));
      await page.waitForTimeout(150);
      await page.screenshot({ path: file, type: "png", omitBackground: !!alpha, scale: "device" });
    };
    await shot("bg", common, path.join(workDir, "bg.png"), false);

    // closed captions: one transparent strip per spoken word (3-word chunks, the spoken word in the site colour)
    const CAPY = 1300, CAPH = 260;
    for (const p of parts) {
      const ws = p.words || []; const chunks = []; let cur = [];
      ws.forEach((w, i) => { cur.push(i); const nx = ws[i + 1]; if (cur.length >= 3 || /[.?!:,]$/.test(w[0]) || (nx && cur.reduce((q, j) => q + ws[j][0].length, 0) + nx[0].length > 14)) { chunks.push(cur); cur = []; } });
      if (cur.length) chunks.push(cur);
      for (const ch of chunks) for (const i of ch) {
        const a = p.start + ws[i][1];
        let e = i + 1 < ws.length ? p.start + ws[i + 1][1] : p.start + Math.min(p.dur, p.speechEnd + 0.2);
        if (i === ch[ch.length - 1]) e = Math.min(e, p.start + Math.min(p.dur, p.speechEnd + 0.2));
        if (e - a < 0.05) continue;
        capEvents.push({ a, e, words: ch.map((j) => ws[j][0].replace(/[.,?!:;]+$/, "")), active: ch.indexOf(i) });
      }
    }
    for (let k = 0; k < capEvents.length; k++) {
      const f = path.join(workDir, `cap_${k}.png`); capEvents[k].file = f;
      await page.evaluate(([l, d]) => window.draw(l, d), ["cap", { ...common, words: capEvents[k].words, active: capEvents[k].active }]);
      await page.screenshot({ path: f, type: "png", omitBackground: true, scale: "device", clip: { x: 0, y: CAPY, width: 1080, height: CAPH } });
    }

    // ---- 6. compose every part ------------------------------------------------------------------
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      const out = path.join(workDir, `part_${i}.mp4`);
      const enc = ["-c:v", "libx264", "-preset", PRESET, "-crf", CRF, "-tune", "animation", "-pix_fmt", "yuv420p", "-r", String(FPS), "-t", String(p.len), out];
      if (p.kind === "scene") {
        if (!p.cap) { parts[i] = null; continue; }
        const front = path.join(workDir, `front${i}.png`);
        await shot("frame", { ...common, headline: p.spec.headline }, front, true);
        const filter = `[0:v]scale=1080:1920:flags=lanczos[bg];[1:v]scale=${SCREEN.w}:${SCREEN.h}:flags=lanczos[c];[bg][c]overlay=${SCREEN.x}:${SCREEN.y}[a];[2:v]scale=1080:1920:flags=lanczos,format=rgba[f];[a][f]overlay=0:0:format=auto,format=yuv420p[v]`;
        await run("ffmpeg", ["-loglevel", "error", "-y", "-framerate", String(FPS), "-loop", "1", "-t", String(p.len), "-i", path.join(workDir, "bg.png"),
          "-i", p.cap, "-framerate", String(FPS), "-loop", "1", "-t", String(p.len), "-i", front, "-filter_complex", filter, "-map", "[v]", ...enc]);
      } else {
        const png = path.join(workDir, `${p.kind}.png`);
        if (p.kind === "intro") await shot("intro", { ...common, ...p.spec, icon }, png, false);
        else await shot("outro", { ...common, end: { icon, url, ...p.spec } }, png, false);
        const nfr = Math.round(p.len * FPS);
        // a slow push-in keeps the card alive
        await run("ffmpeg", ["-loglevel", "error", "-y", "-i", png, "-vf", `scale=2160:3840:flags=lanczos,zoompan=z='1.0+0.00045*on':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${nfr}:s=1080x1920:fps=${FPS},format=yuv420p`,
          "-frames:v", String(nfr), "-c:v", "libx264", "-preset", PRESET, "-crf", CRF, "-pix_fmt", "yuv420p", "-r", String(FPS), out]);
        if (p.kind === "intro") coverJpg = png;
      }
      log(`composed part ${i + 1}/${parts.length} (${p.kind})`);
    }
    await page.close();
  } finally { await browser.close(); }

  // a scene that could not be captured is dropped: rebuild timings without it
  const live = parts.filter(Boolean);
  if (live.length !== parts.length) {
    warnings.push("some scenes were dropped; voice-over timing re-aligned");
    throw new Error("a scene failed to capture, nothing was rendered: " + warnings.join(" | "));
  }

  // ---- 7. join with transitions (visual only) ---------------------------------------------------
  const inputs = []; live.forEach((_, i) => inputs.push("-i", path.join(workDir, `part_${i}.mp4`)));
  let filter = "", prev = "[0:v]";
  for (let k = 1; k < live.length; k++) {
    const tr = TRANSITIONS[(seed + k) % TRANSITIONS.length];
    filter += `${prev}[${k}:v]xfade=transition=${tr}:duration=${TRANS}:offset=${live[k].start.toFixed(3)}[x${k}];`;
    prev = `[x${k}]`;
  }
  filter = filter.replace(/;$/, "").replace(/\[x(\d+)\]$/, "[vc]");
  if (live.length === 1) filter = "[0:v]null[vc]";
  let last = "[vc]";
  capEvents.forEach((c, k) => {
    inputs.push("-i", c.file);
    filter += `;[${live.length + k}:v]scale=1080:260,format=rgba[cp${k}];${last}[cp${k}]overlay=0:1300:enable='gte(t,${c.a.toFixed(2)})*lt(t,${c.e.toFixed(2)})':eof_action=repeat[o${k}]`; last = `[o${k}]`;
  });
  filter += `;${last}null[vout]`;
  await run("ffmpeg", ["-loglevel", "error", "-y", ...inputs, "-filter_complex", filter, "-map", "[vout]", "-c:v", "libx264", "-preset", PRESET, "-crf", CRF, "-pix_fmt", "yuv420p", "-r", String(FPS), "-t", String(total.toFixed(3)), path.join(workDir, "video_only.mp4")]);

  // ---- 8. voice + music, finish ------------------------------------------------------------------------
  const music = spec.music || "upbeat";
  await run(PY, [path.join(HERE, "audio.py"), workDir, String(seed), music === "none" ? "none" : music === "calm" ? "calm" : "upbeat"]);  // "none" = voice only
  await run("ffmpeg", ["-loglevel", "error", "-y", "-i", path.join(workDir, "mix.wav"), "-af", "loudnorm=I=-14:TP=-1.5:LRA=7", "-ar", "48000", path.join(workDir, "mix14.wav")]);
  const tmpOut = outFile.replace(/\.mp4$/, ".tmp.mp4");
  await run("ffmpeg", ["-loglevel", "error", "-y", "-i", path.join(workDir, "video_only.mp4"), "-i", path.join(workDir, "mix14.wav"),
    "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-t", String(total.toFixed(3)), "-movflags", "+faststart", "-f", "mp4", tmpOut]);
  await fs.rename(tmpOut, outFile);
  const cover = outFile.replace(/\.mp4$/, "-cover.jpg");
  if (coverJpg) await run("ffmpeg", ["-loglevel", "error", "-y", "-i", coverJpg, "-q:v", "2", cover]);
  else await run("ffmpeg", ["-loglevel", "error", "-y", "-ss", "0.5", "-i", outFile, "-frames:v", "1", "-q:v", "2", cover]);
  return { file: outFile, cover, duration: Math.round(total * 10) / 10, scenes: live.length, warnings };
}
