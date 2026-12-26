const get = (id) => document.getElementById(id);
const song = get("song"),
  seek = get("seek"),
  loop = get("loop"),
  play = get("play");
const buttons = [...document.querySelectorAll(".choices button")];
const panel = document.querySelector("fieldset");
const canvas = document.querySelector("canvas");
const pen = canvas.getContext("2d");
const audio = new AudioContext();
const gains = Array.from({ length: 4 }, () => audio.createGain());
gains.forEach((g) => g.connect(audio.destination));
let mode = 1,
  track,
  buffers,
  duration = 0,
  position = 0,
  origin = 0;
let sources = [],
  repeat = null;

function synth(notes) {
  const rate = 16000;
  const buffer = audio.createBuffer(1, Math.ceil(duration * rate), rate);
  const data = buffer.getChannelData(0);
  for (const [start, end, key] of notes) {
    const phase = (2 * Math.PI * 440 * 2 ** ((key - 69) / 12)) / rate;
    const length = Math.floor((end - start) * rate);
    const offset = Math.floor(start * rate);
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
  position = now();
  sources.forEach((s) => s.stop());
  sources = [];
  play.textContent = "▶ 再生";
}
function start() {
  if (position >= duration) position = 0;
  const at = audio.currentTime;
  origin = at - position;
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
function draw() {
  if (!duration) return;
  const t = now();
  seek.value = t;
  get("clock").textContent = clock(t) + " / " + clock(duration);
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
  const left = repeat ?? Math.max(0, Math.min(t - 2, duration - 8));
  const x = (time) => 34 + ((time - left) * (w - 34)) / 8;
  const step = (h - 24) / 88;
  const y = (key) => (108 - key) * step;
  pen.font = "11px monospace";
  for (let key = 24; key <= 108; key += 12) {
    pen.fillStyle = "#263851";
    pen.fillRect(34, y(key), w, 1);
    pen.fillStyle = "#9db3ce";
    pen.fillText("C" + (key / 12 - 1), 2, y(key) + 9);
  }
  for (let s = Math.ceil(left); s < left + 8; s++) {
    pen.fillStyle = "#24344c";
    pen.fillRect(x(s), 0, 1, h - 22);
    if (w > 500 || s % 2 === 0) {
      pen.fillStyle = "#9db3ce";
      pen.fillText(clock(s), x(s), h - 4);
    }
  }
  pen.fillStyle = "#68e4c7";
  for (const [a, b, k] of track.paths[mode]) {
    if (a > left + 8) break;
    if (b > left)
      pen.fillRect(
        x(Math.max(a, left)),
        y(k),
        Math.max(1, x(b) - x(Math.max(a, left)) - 1),
        Math.max(3, step),
      );
  }
  pen.fillStyle = "#ffb874";
  pen.fillRect(x(t) - 1, 0, 2, h - 20);
}
async function load() {
  stop();
  duration = 0;
  panel.disabled = song.disabled = true;
  get("status").textContent = "音源を読み込み中…";
  try {
    track = tracks[song.selectedIndex];
    const response = await fetch(track.name + ".mp3");
    const music = await audio.decodeAudioData(await response.arrayBuffer());
    duration = music.duration;
    buffers = [music, ...track.paths.map(synth)];
    seek.max = duration;
    buttons.forEach(
      (b, i) =>
        (b.querySelector("span").textContent = track.paths[i].length + " 音"),
    );
    get("status").textContent =
      "方式Bはピアノの右手を想定し、C3 未満を除外します。";
    panel.disabled = false;
    move(0);
    mix();
  } catch {
    get("status").textContent = "音源を読み込めません。再生成してください。";
  } finally {
    song.disabled = false;
  }
}
let tracks;
try {
  tracks = await (await fetch("tracks.json")).json();
  for (const { name } of tracks)
    song.add(
      new Option(
        name.replaceAll("-", " ").replace(/\b\w/g, (c) => c.toUpperCase()),
        name,
      ),
    );
  song.value = "ascent-of-the-ivory-key";
  if (song.selectedIndex < 0) song.selectedIndex = 0;
  await load();
} catch {
  get("status").textContent =
    "解析結果を読み込めません。生成手順を確認してください。";
}
song.onchange = load;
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
      mode = i;
      mix();
    }),
);
document.querySelector(".mix").oninput = mix;
window.onresize = draw;
function tick() {
  if (sources.length) {
    if (now() >= duration) stop();
    draw();
  }
  requestAnimationFrame(tick);
}
tick();
