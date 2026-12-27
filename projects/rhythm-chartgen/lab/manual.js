export function snapTime(time, grid, step, from, until) {
  let best = null;
  if (!step) return time >= from && time < until ? time : null;
  for (let i = 0; i < grid.length; i += step) {
    const point = grid[i];
    if (point < from) continue;
    if (point >= until) break;
    if (best === null || Math.abs(point - time) < Math.abs(best - time))
      best = point;
    if (point >= time) break;
  }
  return best;
}

function slotWidth(grid, i, duration) {
  return (grid[i + 1] ?? (i ? 2 * grid[i] - grid[i - 1] : duration)) - grid[i];
}

export function copyPattern(notes, grid, start, length, duration) {
  const pattern = [];
  for (const time of notes) {
    if (time < grid[start] || time >= (grid[start + length] ?? duration))
      continue;
    let i = start;
    while (grid[i + 1] <= time) i++;
    const width = slotWidth(grid, i, duration);
    pattern.push(i - start + (time - grid[i]) / width);
  }
  return pattern;
}

export function pastePattern(notes, grid, start, pattern, duration) {
  const merged = new Set(notes);
  const occupied = new Set(notes.map((t) => Math.round(t * 10000)));
  for (const offset of pattern) {
    const whole = Math.floor(offset);
    const i = start + whole;
    if (i >= grid.length) continue;
    const width = slotWidth(grid, i, duration);
    const time =
      Math.round((grid[i] + (offset - whole) * width) * 10000) / 10000;
    if (time >= 0 && time < duration && !occupied.has(Math.round(time * 10000)))
      merged.add(time);
  }
  return [...merged].sort((a, b) => a - b);
}

export function createEditor({ get, prepare, draw, now, move, stop, preview }) {
  const canvas = get("edit"),
    pen = canvas.getContext("2d");
  const undo = [],
    redo = [];
  let track,
    duration,
    peaks,
    storageKey,
    drag,
    view,
    notes = [];
  let clipboard = null;
  const unit = get("unit");
  function partAt(t) {
    const bar = track.barSteps ?? 16;
    const length = unit.value === "bar" ? bar : 4;
    const grid = track.grid;
    let lo = 0,
      hi = grid.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (grid[mid] <= t) lo = mid + 1;
      else hi = mid;
    }
    const last = lo - 1;
    const start = Math.max(0, Math.floor(last / length) * length);
    const name =
      `${Math.floor(start / bar) + 1}小節` +
      (unit.value === "beat" ? " " + ((start % bar) / 4 + 1) + "拍目" : "");
    return {
      start,
      length,
      name,
      from: grid[start],
      until: grid[start + length] ?? duration,
    };
  }
  function showPart(t) {
    const part = partAt(t);
    if (get("part").textContent !== part.name)
      get("part").textContent = part.name;
    get("prevPart").disabled = part.from <= 0 || !part.start;
    get("nextPart").disabled = part.until >= duration;
    get("copyPart").disabled = !notes.some(
      (time) => time >= part.from && time < part.until,
    );
    get("pastePart").disabled =
      !clipboard ||
      clipboard.length !== part.length ||
      clipboard.start === part.start;
    return part;
  }
  unit.onchange = () => {
    unit.blur();
    draw();
  };
  function jump(direction) {
    const part = partAt(now());
    const time = track.grid[part.start + direction * part.length];
    if (time === undefined) return;
    stop();
    move(Math.max(0, time));
  }
  get("prevPart").onclick = () => jump(-1);
  get("nextPart").onclick = () => jump(1);
  get("copyPart").onclick = () => {
    stop();
    const part = partAt(now());
    const pattern = copyPattern(
      notes,
      track.grid,
      part.start,
      part.length,
      duration,
    );
    clipboard = { ...part, pattern };
    get("copied").textContent =
      part.name + "・" + pattern.length + "音をコピー済み";
    draw();
  };
  get("pastePart").onclick = () => {
    stop();
    const part = partAt(now());
    const next = pastePattern(
      notes,
      track.grid,
      part.start,
      clipboard.pattern,
      duration,
    );
    if (next.length > notes.length) commit(next);
    else get("saved").textContent = "追加できる音がありません";
    draw();
  };
  function update() {
    get("undo").disabled = !undo.length;
    get("redo").disabled = !redo.length;
    get("clear").disabled = !notes.length;
    document.querySelector(".choices button:last-child span").textContent =
      notes.length + " 音";
  }
  function load(song, music) {
    track = song;
    clipboard = null;
    get("copied").textContent = "";
    get("fine").checked = false;
    duration = music.duration;
    storageKey =
      "rhythm:draft:1:" +
      JSON.stringify([track.id ?? track.name, music.length, music.sampleRate]);
    undo.length = redo.length = 0;
    notes = [];
    drag = view = null;
    get("saved").textContent = "このブラウザに自動保存";
    try {
      const stored = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
      notes = stored
        .filter((t) => Number.isFinite(t) && t >= 0 && t < duration)
        .sort((a, b) => a - b);
    } catch {
      get("saved").textContent = "下書きを読み込めませんでした";
    }
    peaks = null;
    update();
  }
  function waveform(music) {
    const samples = music.getChannelData(0);
    peaks = new Float32Array(Math.ceil(duration * 500));
    for (let i = 0; i < samples.length; i++) {
      const bin = Math.floor((i * 500) / music.sampleRate);
      peaks[bin] = Math.max(peaks[bin], Math.abs(samples[i]));
    }
  }
  function apply(next) {
    notes = next;
    try {
      localStorage.setItem(storageKey, JSON.stringify(notes));
      get("saved").textContent = "ブラウザに保存済み";
    } catch {
      get("saved").textContent = "保存できませんでした";
    }
    update();
    draw();
  }
  function change(index, time) {
    const next = notes.filter((_, i) => i !== index);
    if (time !== null && !next.includes(time)) next.push(time);
    next.sort((a, b) => a - b);
    if (next.length === notes.length && next.every((t, i) => t === notes[i]))
      return;
    commit(next);
  }
  function commit(next) {
    undo.push(notes);
    if (undo.length > 100) undo.shift();
    redo.length = 0;
    apply(next);
  }
  get("clear").onclick = () => {
    if (
      !window.confirm(
        `「${get("song").selectedOptions[0].text}」の手動入力（${notes.length}音）をすべて削除しますか？`,
      )
    )
      return;
    stop();
    commit([]);
  };
  get("undo").onclick = () => {
    redo.push(notes);
    apply(undo.pop());
  };
  get("redo").onclick = () => {
    undo.push(notes);
    apply(redo.pop());
  };
  get("snap").onchange = () => {
    get("snap").blur();
    draw();
  };
  function grid() {
    const fine =
      get("fine").checked && track.fineGrids ? get("fineSnap").value : null;
    const beat = fine ? Number(fine) / 4 : 4;
    return {
      points: fine ? track.fineGrids[fine] : track.grid,
      beat,
      bar: ((track.barSteps ?? 16) * beat) / 4,
    };
  }
  function step() {
    if (get("fine").checked) return 1;
    const value = get("snap").value;
    return value === "bar" ? (track.barSteps ?? 16) : Number(value) || 0;
  }
  function snap(t) {
    return snapTime(t, grid().points, step(), view.from, view.until);
  }
  function tap() {
    if (!view) return;
    const time = snap(now());
    if (time === null) return;
    preview(time);
    change(-1, time);
  }
  get("tap").onclick = tap;
  window.addEventListener("keydown", (event) => {
    if (
      !["Space", "KeyD", "KeyF", "KeyJ", "KeyK"].includes(event.code) ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      !canvas.clientWidth ||
      event.target.tagName === "SELECT"
    )
      return;
    event.preventDefault();
    if (event.repeat) return;
    if (event.code === "Space") get("play").click();
    else tap();
  });
  function hit(t, tolerance, min) {
    let index = -1,
      distance = tolerance;
    notes.forEach((time, i) => {
      if (time >= min && time < view.until && Math.abs(time - t) < distance) {
        distance = Math.abs(time - t);
        index = i;
      }
    });
    return index;
  }
  const lane = get("lane");
  let layout;
  function laneHit(e) {
    if (!layout || !view || Math.abs(e.offsetY - layout.y) > layout.radius + 4)
      return -1;
    const { t, speed, radius, target, playing } = layout;
    const time = t + (e.offsetX - target) / speed;
    let tolerance = (radius + 4) / speed;
    if (step()) {
      const points = grid().points;
      const i = points.findIndex((point) => point >= time);
      if (i > 0)
        tolerance = Math.min(tolerance, (points[i] - points[i - 1]) / 2);
    }
    return hit(time, tolerance, playing ? t : view.from);
  }
  lane.oncontextmenu = (e) => {
    if (layout) e.preventDefault();
  };
  lane.onpointerdown = (e) => {
    if (
      !layout ||
      !view ||
      drag ||
      !e.isPrimary ||
      Math.abs(e.offsetY - layout.y) > 30
    )
      return;
    const index = laneHit(e);
    if (e.button === 2) {
      if (index >= 0) {
        stop();
        change(index, null);
      }
      return;
    }
    if (e.button !== 0) return;
    const original =
      index >= 0
        ? notes[index]
        : layout.t + (e.offsetX - layout.target) / layout.speed;
    if (original < view.from || original >= view.until) return;
    stop();
    lane.setPointerCapture(e.pointerId);
    drag = {
      id: e.pointerId,
      index,
      original,
      start: e.clientX,
      speed: layout.speed,
    };
    drag.time = laneTime(e);
    lane.style.cursor = "grabbing";
    draw();
  };
  function laneTime(e) {
    const delta = e.clientX - drag.start;
    const original = drag.original;
    if (drag.index >= 0 && Math.abs(delta) < 1) return original;
    const t = original + delta / drag.speed;
    return e.shiftKey
      ? snapTime(t, track.grid, 0, view.from, view.until)
      : snap(t);
  }
  lane.onpointermove = (e) => {
    if (drag?.id !== e.pointerId) {
      lane.style.cursor = laneHit(e) >= 0 ? "grab" : "";
      return;
    }
    drag.time = laneTime(e);
    draw();
  };
  lane.onpointerup = (e) => {
    if (drag?.id !== e.pointerId) return;
    const time = laneTime(e),
      index = drag.index;
    drag = null;
    if (time !== null) change(index, time);
    draw();
  };
  lane.onlostpointercapture = () => {
    drag = null;
    lane.style.cursor = "";
    draw();
  };
  function render(t, repeat, music) {
    if (!peaks) waveform(music);
    const { w, h } = prepare(pen);
    const from = repeat ?? 0,
      until = repeat === null ? duration : Math.min(duration, repeat + 8);
    const span = Math.min(w < 600 ? 4 : 8, until - from);
    const left = Math.max(from, Math.min(t - span / 3, until - span));
    const scale = w / span;
    view = { from, until };
    const x = (time) => (time - left) * scale;
    const mid = h * 0.36,
      y = h * 0.78;
    pen.fillStyle = "#1b1b1f";
    pen.fillRect(0, y - 23, w, 46);
    const selected = showPart(t);
    pen.fillStyle = "rgba(92,225,214,0.10)";
    pen.fillRect(
      x(selected.from),
      17,
      (selected.until - selected.from) * scale,
      h - 22,
    );
    pen.fillStyle = "#787875";
    for (let i = 0; i < w; i++) {
      let peak = 0;
      for (
        let j = Math.floor((left + i / scale) * 500);
        j < (left + (i + 1) / scale) * 500;
        j++
      )
        peak = Math.max(peak, peaks[j] ?? 0);
      const height = Math.max(1, peak * h * 0.25);
      pen.fillRect(i, mid - height, 1, height * 2);
    }
    const { points, beat, bar } = grid(),
      division = step();
    pen.font = "12px monospace";
    for (const [i, time] of points.entries()) {
      if (time < left) continue;
      if (time > left + span) break;
      if (i % bar && (!division || i % division)) continue;
      pen.fillStyle =
        i % bar === 0 ? "#f4efe6" : i % beat === 0 ? "#a8a299" : "#535356";
      if (i % bar === 0) pen.fillText(String(i / bar + 1), x(time) + 4, 12);
      pen.fillRect(x(time), 17, 1, h - 22);
    }
    function note(time, color) {
      if (time < from || time >= until) return;
      pen.fillStyle = color;
      pen.beginPath();
      pen.arc(x(time), y, Math.min(9, scale * 0.05), 0, 2 * Math.PI);
      pen.fill();
    }
    notes.forEach((time, i) => {
      if (drag?.index !== i) note(time, "#5ce1d6");
    });
    if (drag && drag.time !== null) note(drag.time, "#ffc64d");
    pen.fillStyle = "#ff6a2b";
    pen.fillRect(x(t), 0, 2, h);
  }
  return {
    load,
    grid,
    render,
    setLane(value) {
      layout = value;
    },
    get drag() {
      return drag;
    },
    get notes() {
      return notes;
    },
  };
}
