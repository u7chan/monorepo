import { createEditor } from "./manual.js";
const get = (id) => document.getElementById(id);
const song = get("song"),
  seek = get("seek"),
  loop = get("loop"),
  play = get("play");
const buttons = [...document.querySelectorAll(".choices button")];
const sounds = [...document.querySelectorAll(".sounds button")];
let rhythm = true;
const panel = document.querySelector("fieldset");
const roll = get("roll").getContext("2d");
const lane = get("lane").getContext("2d");
const audio = new AudioContext();
const gains = Array.from({ length: 4 }, () => audio.createGain());
gains.forEach((g) => g.connect(audio.destination));
let mode = location.hash === "#manual" ? 3 : 1,
  track,
  paths,
  buffers,
  duration = 0,
  position = 0,
  origin = 0;
let sources = [],
  repeat = null;

const rate = 16000;
function makeClap() {
  const sample = new Float32Array(rate * 0.14);
  let low = 0,
    high = 0;
  for (let i = 0; i < sample.length; i++) {
    const noise = Math.random() * 2 - 1;
    low += 0.82 * (noise - low);
    high += 0.32 * (noise - high);
    const t = i / rate;
    const envelope =
      t < 0.024
        ? Math.exp(-350 * (t % 0.008))
        : 0.8 * Math.exp(-42 * (t - 0.024));
    sample[i] = (low - high) * envelope;
  }
  return sample;
}
const clap = makeClap();

const manual = 3;
const click = audio.createBuffer(1, clap.length, rate);
click.copyToChannel(clap, 0);
const manualGain = audio.createGain();
manualGain.connect(audio.destination);
const previewed = new Set();
const editor = createEditor({
  get,
  prepare,
  draw,
  now,
  move,
  stop,
  preview: (time) => {
    audio.resume();
    const ahead = time - now();
    if (sources.length && ahead > 0) {
      if (ahead >= scheduledUntil - audio.currentTime) previewed.add(time);
      else if (editor.notes.includes(time)) return;
    }
    playClap(audio.currentTime);
  },
});
function playClap(at) {
  const source = audio.createBufferSource();
  source.buffer = click;
  source.connect(manualGain);
  source.start(at);
  return source;
}
let scheduledUntil = 0;
const scheduled = new Set();
function resetClaps() {
  for (const source of scheduled) source.stop();
  scheduled.clear();
  previewed.clear();
  scheduledUntil = audio.currentTime;
}
function scheduleClaps() {
  if (mode !== manual || !sources.length) return;
  const end = audio.currentTime + 0.12;
  const period = repeat === null ? 0 : Math.min(8, duration - repeat);
  const cycle = period
    ? Math.floor((scheduledUntil - origin - repeat) / period)
    : 0;
  for (const time of editor.notes) {
    if (period && (time < repeat || time >= repeat + period)) continue;
    let at = origin + time + cycle * period;
    if (period && at < scheduledUntil) at += period;
    if (at < scheduledUntil || at >= end) continue;
    // 入力時に鳴らした音は次の反復まで重ねて鳴らさない
    if (previewed.delete(time)) continue;
    const source = playClap(at);
    scheduled.add(source);
    source.onended = () => scheduled.delete(source);
  }
  scheduledUntil = end;
}

function synth(notes) {
  const buffer = audio.createBuffer(1, Math.ceil(duration * rate), rate);
  const data = buffer.getChannelData(0);
  for (const [start, end, key] of notes) {
    const offset = Math.floor(start * rate);
    if (rhythm) {
      for (let i = 0; i < clap.length && offset + i < data.length; i++)
        data[offset + i] += clap[i];
      continue;
    }
    const phase = (2 * Math.PI * 440 * 2 ** ((key - 69) / 12)) / rate;
    const length = Math.floor((end - start) * rate);
    for (let i = 0; i < length; i++) {
      const envelope = Math.min(1, i / 80, (length - i) / 200);
      data[offset + i] = 0.32 * envelope * Math.sin(i * phase);
    }
  }
  return buffer;
}

function mix() {
  const level = (check, slider) =>
    get(check).checked ? get(slider).value / 100 : 0;
  const editing = mode === manual;
  updateSnapControls();
  get("dragHint").hidden = !editing;
  lane.canvas.classList.toggle("editable", editing);
  get("editor").hidden = !editing;
  get("piano").hidden = editing;
  get("hint").textContent = editing
    ? "Space で再生・一時停止。D・F・J・K で入力。速い交互押しには16分かOFFがおすすめ。上段で波形を確認し、下段で編集できます。"
    : "方式Bはピアノの右手を想定し、C3 未満を除外します。";
  sounds.forEach((b, i) => {
    b.disabled = editing;
    b.setAttribute(
      "aria-pressed",
      String(i === 0 ? editing || rhythm : !editing && !rhythm),
    );
  });
  get("sound").textContent = editing || rhythm ? "クラップ" : "旋律音";
  manualGain.gain.value = editing ? level("melody", "tone") : 0;
  gains.forEach((g, i) => {
    const volume =
      i === 0
        ? level("original", "music")
        : i === mode + 1
          ? level("melody", "tone")
          : 0;
    g.gain.setTargetAtTime(volume, audio.currentTime, 0.005);
  });
  buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(i === mode)));
  get("mode").textContent = buttons[mode].firstChild.textContent;
  draw();
}
function now() {
  if (!sources.length) return position;
  const t = audio.currentTime - origin;
  return repeat === null
    ? Math.min(t, duration)
    : repeat + ((t - repeat) % Math.min(8, duration - repeat));
}
function stop() {
  resetClaps();
  position = now();
  sources.forEach((s) => s.stop());
  sources = [];
  play.textContent = "▶ 再生";
}
function start() {
  if (position >= duration) position = 0;
  const at = audio.currentTime;
  origin = at - position;
  scheduledUntil = at;
  sources = buffers.map((buffer, i) => {
    const source = audio.createBufferSource();
    source.buffer = buffer;
    source.connect(gains[i]);
    if (repeat !== null) {
      source.loop = true;
      source.loopStart = repeat;
      source.loopEnd = Math.min(duration, repeat + 8);
    }
    source.start(at, position);
    return source;
  });
  scheduleClaps();
  play.textContent = "Ⅱ 停止";
}
function move(t, anchor = null) {
  const running = sources.length;
  stop();
  position = t;
  repeat = anchor;
  loop.setAttribute("aria-pressed", String(anchor !== null));
  loop.textContent = anchor === null ? "ここから8秒反復" : "反復を解除";
  if (running) start();
  draw();
}
const clock = (t) =>
  Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");
function updateSnapControls() {
  const editing = mode === manual;
  const fine = editing && get("fine").checked;
  get("snapControl").hidden = !editing || fine;
  get("fineControl").hidden = !editing || !track.fineGrids;
  get("fineSnapControl").hidden = !fine;
  get("fineLine").textContent = (fine ? get("fineSnap").value : "16") + "分";
}
for (const control of [get("fine"), get("fineSnap")]) {
  control.onchange = () => {
    control.blur();
    updateSnapControls();
    draw();
  };
}
get("lines").onchange = draw;

const speedControl = get("speed");
speedControl.onchange = () => {
  speedControl.blur();
  draw();
};
function drawLane(t) {
  const pen = lane;
  const { w, h } = prepare(pen);
  const target = Math.min(84, w * 0.16);
  const baseSpeed = Math.max(200, w / 3);
  const speed = baseSpeed * Number(speedControl.value);
  const radius = Math.min(17, baseSpeed * 0.045);
  const y = h / 2;
  const editing = mode === manual;
  editor.setLane(
    editing ? { t, target, speed, radius, y, playing: !!sources.length } : null,
  );
  const drag = editing ? editor.drag : null;
  function circle(x, r, fill, stroke) {
    pen.beginPath();
    pen.arc(x, y, r, 0, Math.PI * 2);
    pen.fillStyle = fill;
    pen.fill();
    pen.lineWidth = 2;
    pen.strokeStyle = stroke;
    pen.stroke();
  }
  pen.fillStyle = "#1b1b1f";
  pen.fillRect(0, y - 30, w, 60);
  pen.fillStyle = "#39393d";
  pen.fillRect(0, y, w, 1);
  pen.font = "12px monospace";
  pen.textAlign = "center";
  const {
    points,
    beat,
    bar: barSteps,
  } = editing
    ? editor.grid()
    : { points: track.grid, beat: 4, bar: track.barSteps ?? 16 };
  const lines = [
    [0, get("bar"), "#f4efe6", 36],
    [beat, get("quarter"), "#a8a299", 30],
    [beat / 2, get("eighth"), "#787875", 26],
    [1, get("sixteenth"), "#535356", 21],
  ];
  for (const [index, start] of points.entries()) {
    if (repeat !== null && (start < repeat || start >= repeat + 8)) continue;
    const x = target + (start - t) * speed;
    if (x < 0) continue;
    if (x > w) break;
    const line = lines.find(
      ([step, input]) => index % (step || barSteps) === 0 && input.checked,
    );
    if (!line) continue;
    const [step, , color, height] = line;
    pen.fillStyle = color;
    pen.fillRect(
      x - (step === 0 ? 1 : 0.5),
      y - height,
      step === 0 ? 2 : 1,
      2 * height,
    );
    if (step === 0) pen.fillText(String(index / barSteps + 1), x, y - 40);
  }
  let flash = 0;
  for (const [index, note] of (editing
    ? editor.notes
    : paths[mode]
  ).entries()) {
    if (drag?.index === index) continue;
    const start = typeof note === "number" ? note : note[0];
    if (repeat !== null && (start < repeat || start >= repeat + 8)) continue;
    const x = target + (start - t) * speed;
    if (x > w + radius) break;
    if (x < target && (!editing || sources.length)) {
      flash = Math.max(0, 1 - (t - start) / 0.12);
      continue;
    }
    circle(x, radius, "#5ce1d6", "#0b0b0c");
    circle(x, radius * 0.36, "#123434", "#123434");
  }
  if (drag && drag.time !== null) {
    const x = target + (drag.time - t) * speed;
    circle(x, radius, "#ffc64d", "#0b0b0c");
    const delta = Math.round((drag.time - drag.original) * 1000);
    pen.fillStyle = "#ffc64d";
    pen.fillText(
      drag.index < 0
        ? drag.time.toFixed(3) + " s"
        : (delta > 0 ? "+" : "") + delta + " ms",
      Math.max(34, Math.min(w - 34, x)),
      h - 5,
    );
  }
  circle(target, radius + 6, "transparent", "#ff6a2b");
  if (flash) {
    pen.globalAlpha = flash;
    circle(target, radius + 12 * (1 - flash), "#ff6a2b", "#ffdfad");
    pen.globalAlpha = 1;
  }
}
function prepare(pen) {
  const canvas = pen.canvas;
  const w = canvas.clientWidth,
    h = canvas.clientHeight,
    d = devicePixelRatio;
  if (
    canvas.width !== Math.round(w * d) ||
    canvas.height !== Math.round(h * d)
  ) {
    canvas.width = Math.round(w * d);
    canvas.height = Math.round(h * d);
  }
  pen.setTransform(d, 0, 0, d, 0, 0);
  pen.clearRect(0, 0, w, h);
  return { w, h };
}
function draw() {
  if (!duration) return;
  const t = now();
  seek.value = t;
  get("clock").textContent = clock(t) + " / " + clock(duration);
  drawLane(t);
  if (mode === manual) return editor.render(t, repeat, buffers[0]);
  const next = track.paths[mode].findIndex(([start]) => start >= t);
  const ms = get("align").checked ? (track.offsets[mode].at(next) ?? 0) : 0;
  const label = (ms > 0 ? "+" : "") + ms + " ms";
  if (get("shift").textContent !== label) get("shift").textContent = label;
  const pen = roll;
  const { w, h } = prepare(pen);
  const left = repeat ?? Math.max(0, Math.min(t - 2, duration - 8));
  const x = (time) => 34 + ((time - left) * (w - 34)) / 8;
  const step = (h - 24) / 88;
  const y = (key) => (108 - key) * step;
  pen.font = "11px monospace";
  for (let key = 24; key <= 108; key += 12) {
    pen.fillStyle = "#29292d";
    pen.fillRect(34, y(key), w, 1);
    pen.fillStyle = "#a8a299";
    pen.fillText("C" + (key / 12 - 1), 2, y(key) + 9);
  }
  for (let s = Math.ceil(left); s < left + 8; s++) {
    pen.fillStyle = "#222225";
    pen.fillRect(x(s), 0, 1, h - 22);
    if (w > 500 || s % 2 === 0) {
      pen.fillStyle = "#a8a299";
      pen.fillText(clock(s), x(s), h - 4);
    }
  }
  pen.fillStyle = "#5ce1d6";
  for (const [a, b, k] of paths[mode]) {
    if (a > left + 8) break;
    if (b > left)
      pen.fillRect(
        x(Math.max(a, left)),
        y(k),
        Math.max(1, x(b) - x(Math.max(a, left)) - 1),
        Math.max(3, step),
      );
  }
  pen.fillStyle = "#ff6a2b";
  pen.fillRect(x(t) - 1, 0, 2, h - 20);
}
function rebuild(music) {
  paths = track.paths.map((notes, i) => {
    if (!get("align").checked) return notes;
    return notes
      .map(([a, b, key], j) => {
        const shift = track.offsets[i][j] / 1000;
        return [Math.max(0, a + shift), Math.min(duration, b + shift), key];
      })
      .filter(([a, b]) => b > a);
  });
  buffers = [music, ...paths.map(synth)];
}

function refresh() {
  const running = sources.length;
  stop();
  rebuild(buffers[0]);
  if (running) start();
  draw();
}
get("align").onchange = refresh;

const loading = get("loading");
const status = get("status");
function fail(message) {
  loading.classList.remove("busy");
  status.textContent = message;
  get("retry").hidden = false;
}
get("retry").onclick = () => location.reload();

async function load() {
  loading.hidden = false;
  loading.classList.add("busy");
  get("retry").hidden = true;
  stop();
  duration = 0;
  panel.disabled = song.disabled = true;
  panel.hidden = true;
  get("bpm").textContent = "";
  status.textContent = "音源を読み込み中…";
  try {
    track = tracks[song.selectedIndex];
    if (track.id && !track.paths) {
      status.textContent = "主旋律を解析中…";
      const result = await fetch(
        "/api/songs/" + encodeURIComponent(track.id) + "/melody",
        {
          method: "POST",
          headers: { "X-Chartgen": "melody" },
        },
      );
      if (!result.ok) {
        fail((await result.json()).error);
        return;
      }
      Object.assign(track, await result.json());
    }
    get("meter").textContent = (track.barSteps ?? 16) / 4 + "拍子";
    get("bpm").textContent = Math.round(track.bpm * 10) / 10 + " BPM";
    const response = await fetch(
      track.id
        ? "/songs/" + encodeURIComponent(track.id) + "/" + track.audioFile
        : track.name + ".mp3",
    );
    status.textContent = "音源を準備中…";
    const music = await audio.decodeAudioData(await response.arrayBuffer());
    duration = music.duration;
    rebuild(music);
    seek.max = duration;
    editor.load(track, music);
    buttons
      .slice(0, manual)
      .forEach(
        (b, i) =>
          (b.querySelector("span").textContent = track.paths[i].length + " 音"),
      );
    loading.hidden = true;
    panel.hidden = false;
    panel.disabled = false;
    move(0);
    mix();
  } catch {
    fail("音源を読み込めませんでした。");
  } finally {
    song.disabled = false;
  }
}

sounds.forEach((button, index) => {
  button.onclick = () => {
    if (rhythm === (index === 0)) return;
    rhythm = index === 0;
    sounds.forEach((b) => b.setAttribute("aria-pressed", String(b === button)));
    get("sound").textContent = rhythm ? "クラップ" : "旋律音";
    refresh();
  };
});
let tracks;
const simulator = location.pathname === "/melody/";
try {
  tracks = await (await fetch(simulator ? "/api/songs" : "tracks.json")).json();
  if (simulator) {
    for (const { id } of tracks) song.add(new Option(id, id));
    song.value = new URLSearchParams(location.search).get("song");
  } else {
    for (const { name } of tracks)
      song.add(
        new Option(
          name.replaceAll("-", " ").replace(/\b\w/g, (c) => c.toUpperCase()),
          name,
        ),
      );
    song.value = "ascent-of-the-ivory-key";
  }
  if (song.selectedIndex < 0) song.selectedIndex = 0;
  if (tracks.length) await load();
  else fail("シミュレーターで曲を追加してください。");
} catch {
  fail("曲の一覧を読み込めませんでした。");
}
song.onchange = () => {
  if (simulator)
    history.replaceState(
      null,
      "",
      "?song=" + encodeURIComponent(song.value) + location.hash,
    );
  load();
};
play.onclick = () => {
  audio.resume();
  if (sources.length) stop();
  else start();
};
seek.oninput = () => move(Number(seek.value));
loop.onclick = () => {
  const anchor =
    repeat === null ? Math.min(now(), Math.max(0, duration - 8)) : null;
  move(anchor ?? now(), anchor);
};
buttons.forEach(
  (b, i) =>
    (b.onclick = () => {
      resetClaps();
      mode = i;
      history.replaceState(
        null,
        "",
        location.pathname +
          location.search +
          (mode === manual ? "#manual" : ""),
      );
      scheduleClaps();
      mix();
    }),
);
document.querySelector(".mix").oninput = mix;
window.onresize = draw;
setInterval(scheduleClaps, 35);
function tick() {
  if (sources.length) {
    if (now() >= duration) stop();
    draw();
  }
  requestAnimationFrame(tick);
}
tick();
