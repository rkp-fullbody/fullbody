(function(){
"use strict";
const P = window.PROGRAM, EX = window.EX;
Object.keys(EX).forEach(k => EX[k].id = k);

/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const num = v => { if (v === "" || v == null) return NaN; const n = parseFloat(String(v).replace(",", ".")); return isFinite(n) ? n : NaN; };
const fmt = v => { if (v === "" || v == null || !isFinite(v)) return ""; return String(Math.round(v * 100) / 100).replace(".", ","); };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = n => String(n).padStart(2, "0");
const mmss = s => `${Math.floor(s / 60)}:${pad(Math.abs(s % 60))}`;
const dur = ms => { const m = Math.floor(ms / 60000); return m >= 60 ? `${Math.floor(m / 60)} год ${m % 60} хв` : `${m} хв`; };
const durClock = ms => { const s = Math.floor(ms / 1000); const h = Math.floor(s / 3600); return (h ? h + ":" + pad(Math.floor(s % 3600 / 60)) : Math.floor(s / 60)) + ":" + pad(s % 60); };
const DOW = ["нд","пн","вт","ср","чт","пт","сб"];
const MON = ["січ","лют","бер","квіт","трав","черв","лип","серп","вер","жовт","лист","груд"];
const dateLabel = t => { const d = new Date(t); return `${DOW[d.getDay()]}, ${d.getDate()} ${MON[d.getMonth()]}`; };
const isoDate = d => { const x = new Date(d); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; };
const parseISO = s => { const [y, m, d] = String(s).split("-").map(Number); return new Date(y, m - 1, d); };
const dayStart = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const e1rm = (w, r) => (!isFinite(w) || !isFinite(r) || r <= 0) ? 0 : (r === 1 ? w : w * (1 + r / 30));
const img = n => n ? `img/${n}.jpg` : null;
const clean = o => JSON.parse(JSON.stringify(o));
const isLoad = ex => ex.type === "weight" || ex.type === "assist";

/* ---------- state ---------- */
const LS_KEY = "fullbody_tracker_v1";
let S = { settings: { heightCm: 186, weightKg: 83, startDate: null, weekOverride: null, sound: true }, sessions: [], active: null, updatedAt: 0 };
let view = "today";
const ui = { progEx: "squat", openHist: null, confirmDel: null, confirmReset: false, notes: {} };

const Local = {
  load() { try { const j = localStorage.getItem(LS_KEY); return j ? JSON.parse(j) : null; } catch (e) { return null; } },
  save() { try { localStorage.setItem(LS_KEY, JSON.stringify(S)); } catch (e) {} }
};

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);

const Cloud = {
  db: null, uid: null, ready: false, status: "local", writing: false, pending: false, timer: null,
  path(id) { return `data/users/${this.uid}/${id}`; },
  async init() {
    if (!(window.claude && typeof window.claude.use === "function")) return;
    this.status = "connecting"; renderSync();
    try {
      const [db, user] = await Promise.all([window.claude.use("db"), window.claude.use("user")]);
      if (!db || !user) { this.status = "local"; renderSync(); return; }
      const id = await user.id();
      if (!id) { this.status = "local"; renderSync(); return; }
      this.db = db; this.uid = id;
      const snap = await withTimeout(db.collection("data/users/" + id).get(), 12000);
      const cloud = []; let st = null;
      snap.docs.forEach(d => { const v = d.data(); if (!v) return; if (d.id === "state") st = v; else if (d.id.indexOf("s-") === 0) cloud.push(clean(v)); });
      const map = new Map();
      S.sessions.forEach(s => map.set(s.id, s));
      const localOnly = S.sessions.filter(s => !cloud.some(c => c.id === s.id));
      cloud.forEach(s => map.set(s.id, s));
      S.sessions = [...map.values()].sort((a, b) => a.startedAt - b.startedAt);
      let pushState = !st;
      if (st) {
        if ((st.updatedAt || 0) >= (S.updatedAt || 0)) {
          S.settings = Object.assign({}, S.settings, st.settings || {});
          S.active = st.active || null; S.updatedAt = st.updatedAt || 0;
        } else pushState = true;
      }
      this.ready = true; this.status = "cloud";
      Local.save();
      for (const s of localOnly) await this.putSession(s);
      if (pushState) await this.putState();
      if (S.active && view !== "workout") view = "workout";
      render();
    } catch (e) {
      console.warn("[gym] cloud init", e);
      this.status = "local"; renderSync();
    }
  },
  async putSession(s) { if (!this.ready) return; try { await this.db.doc(this.path("s-" + s.id)).set(clean(s)); } catch (e) { console.warn("[gym]", e); this.status = "error"; renderSync(); } },
  async delSession(id) { if (!this.ready) return; try { await this.db.doc(this.path("s-" + id)).delete(); } catch (e) { console.warn("[gym]", e); } },
  async putState() {
    if (!this.ready) return;
    if (this.writing) { this.pending = true; return; }
    this.writing = true;
    try { await this.db.doc(this.path("state")).set(clean({ settings: S.settings, active: S.active, updatedAt: S.updatedAt || Date.now() })); this.status = "cloud"; }
    catch (e) { console.warn("[gym]", e); this.status = "error"; }
    this.writing = false; renderSync();
    if (this.pending) { this.pending = false; this.putState(); }
  },
  soon() { clearTimeout(this.timer); this.timer = setTimeout(() => this.putState(), 1200); }
};

function save() { S.updatedAt = Date.now(); Local.save(); Cloud.soon(); }
let saveT = null;
function saveSoon() { clearTimeout(saveT); saveT = setTimeout(save, 400); }

/* ---------- program logic ---------- */
function mondayOf(d) { const x = dayStart(d); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
function weekAt(t) {
  if (!S.settings.startDate) return 1;
  return Math.floor(Math.round((dayStart(t) - mondayOf(parseISO(S.settings.startDate))) / 864e5) / 7) + 1;
}
function rawWeek() {
  if (!S.settings.startDate) return 1;
  const days = Math.round((dayStart(new Date()) - mondayOf(parseISO(S.settings.startDate))) / 864e5);
  return Math.floor(days / 7) + 1;
}
function curWeek() { if (S.settings.weekOverride) return +S.settings.weekOverride; return Math.min(Math.max(rawWeek(), 1), P.weeks); }
function cycleOver() { return !S.settings.weekOverride && S.settings.startDate && rawWeek() > P.weeks; }
function planSets(ex, w) { let n = (ex.weekSets && ex.weekSets[w]) || ex.sets || 1; if (w === P.deloadWeek) n = Math.max(1, Math.ceil(n / 2)); return n; }
function planReps(ex, w) { return (ex.weekReps && ex.weekReps[w]) || ex.reps || [0, 0]; }
function repsTxt(ex, w) { const r = planReps(ex, w); const b = r[0] === r[1] ? `${r[0]}` : `${r[0]}-${r[1]}`; return ex.type === "time" ? b + " с" : b; }
function planTxt(ex, w) { return `${planSets(ex, w)} × ${repsTxt(ex, w)}${ex.perSide ? " на бік" : ""}`; }
function finished() { return S.sessions.filter(s => s.finishedAt).sort((a, b) => b.startedAt - a.startedAt); }
function lastEntry(exId, excludeId, since) {
  for (const s of finished()) {
    if (s.id === excludeId) continue;
    if (since && s.startedAt < since) continue;
    const e = s.entries && s.entries[exId];
    if (!e) continue;
    if (e.sets && e.sets.some(x => x.done)) return { s, e };
    if (e.done) return { s, e };
  }
  return null;
}
function suggest(ex, w) {
  if (!isLoad(ex)) return null;
  const L = lastEntry(ex.id, null, ex.restart ? P.revisedAt : 0);
  const done = L ? L.e.sets.filter(x => x.done && isFinite(num(x.w))) : [];
  if (!done.length) return { w: ex.start, why: "start" };
  const ws = done.map(x => num(x.w));
  const cnt = {}; ws.forEach(v => cnt[v] = (cnt[v] || 0) + 1);
  const top = Math.max(...Object.values(cnt));
  const cands = Object.keys(cnt).filter(k => cnt[k] === top).map(Number);
  const lw = ex.type === "assist" ? Math.min(...cands) : Math.max(...cands);
  const atW = done.filter(x => ex.type === "assist" ? num(x.w) <= lw : num(x.w) >= lw);
  const lwk = L.s.week || 1;
  const [rmin, rmax] = planReps(ex, lwk);
  const target = planSets(ex, lwk);
  const hit = atW.length >= target && atW.every(x => num(x.r) >= rmax);
  const miss = atW.some(x => num(x.r) < rmin);
  if (w === P.deloadWeek) return { w: lw, why: "deload" };
  if (L.s.week === P.deloadWeek) return { w: lw, why: "same", rmax: planReps(ex, w)[1] };
  if (hit && ex.type === "assist" && lw <= 0) return { w: 0, why: "bwmax" };
  if (hit) return { w: ex.type === "assist" ? Math.max(0, lw - ex.inc) : lw + ex.inc, why: "up", from: lw };
  return { w: lw, why: miss ? "miss" : "same", rmax };
}
function dayOf(id) { return P.days.find(d => d.id === id); }
function weekSessions(w) { return finished().filter(s => s.week === w && (s.cycle || 1) === P.cycle && (!S.settings.startDate || s.startedAt >= mondayOf(parseISO(S.settings.startDate)).getTime())); }

/* ---------- workout actions ---------- */
function startWorkout(dayId) {
  if (S.active) { view = "workout"; render(); return; }
  const d = dayOf(dayId);
  if (!S.settings.startDate && !S.settings.weekOverride) S.settings.startDate = isoDate(mondayOf(new Date()));
  const w = curWeek();
  const entries = {};
  d.ex.forEach(id => {
    const ex = EX[id];
    if (ex.type === "cardio") { entries[id] = { min: "", done: false, note: "" }; return; }
    const n = planSets(ex, w), sg = suggest(ex, w);
    entries[id] = { note: "", sets: Array.from({ length: n }, () => ({ w: sg ? sg.w : "", r: "", done: false })) };
  });
  S.active = { id: uid(), dayId, week: w, cycle: P.cycle, startedAt: Date.now(), entries };
  view = "workout"; save(); render(); window.scrollTo(0, 0);
}
function toggleSet(exId, i) {
  const ex = EX[exId], st = S.active.entries[exId].sets[i];
  unlockAudio();
  if (st.done) { st.done = false; save(); render(); return; }
  if (isLoad(ex) && !isFinite(num(st.w))) { toast("Вкажи вагу"); return; }
  if (!isFinite(num(st.r))) st.r = planReps(ex, S.active.week)[1];
  st.done = true; save(); render();
  const allDone = S.active.entries[exId].sets.every(x => x.done);
  if (ex.rest > 0 && !(allDone && ex.id === "pallof")) startRest(ex.rest, ex.name);
}
function addSet(exId) {
  const e = S.active.entries[exId]; const last = e.sets[e.sets.length - 1] || { w: "" };
  e.sets.push({ w: last.w, r: "", done: false }); save(); render();
}
function delSet(exId) {
  const e = S.active.entries[exId]; if (e.sets.length <= 1) return;
  e.sets.pop(); save(); render();
}
function computeSummary(a) {
  let sets = 0, vol = 0; const prs = [];
  Object.entries(a.entries).forEach(([id, e]) => {
    const ex = EX[id]; if (!ex || !e.sets) return;
    const done = e.sets.filter(x => x.done); sets += done.length;
    if (ex.type === "weight") {
      done.forEach(x => { vol += (num(x.w) || 0) * (num(x.r) || 0) * (ex.perHand ? 2 : 1); });
      const best = Math.max(0, ...done.map(x => e1rm(num(x.w), num(x.r))));
      let prev = 0;
      finished().forEach(s => { if (s.id === a.id) return; const pe = s.entries[id]; if (pe && pe.sets) pe.sets.filter(x => x.done).forEach(x => { prev = Math.max(prev, e1rm(num(x.w), num(x.r))); }); });
      if (best > 0 && prev > 0 && best > prev + 0.01) prs.push({ id, best, prev });
    }
  });
  return { sets, vol, prs, ms: (a.finishedAt || Date.now()) - a.startedAt };
}
function finishWorkout() {
  const a = S.active; a.finishedAt = Date.now();
  S.sessions.push(a); S.active = null; rest = null; drawRest();
  save(); Cloud.putSession(a); Cloud.putState();
  view = "today"; render(); window.scrollTo(0, 0);
  showSummary(a);
}
function cancelWorkout() { S.active = null; rest = null; drawRest(); save(); Cloud.putState(); view = "today"; render(); }

/* ---------- rest timer & sound ---------- */
let rest = null, actx = null;
function unlockAudio() { try { if (!actx) { const C = window.AudioContext || window.webkitAudioContext; if (C) actx = new C(); } if (actx && actx.state === "suspended") actx.resume(); } catch (e) {} }
function beep() {
  if (!S.settings.sound || !actx) return;
  try {
    [0, 0.25, 0.5].forEach(t => {
      const o = actx.createOscillator(), g = actx.createGain();
      o.frequency.value = 880; o.connect(g); g.connect(actx.destination);
      g.gain.setValueAtTime(0.0001, actx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.4, actx.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + t + 0.18);
      o.start(actx.currentTime + t); o.stop(actx.currentTime + t + 0.2);
    });
  } catch (e) {}
}
function startRest(sec, name) { rest = { end: Date.now() + sec * 1000, total: sec, name, beeped: false }; drawRest(true); }
function drawRest(rebuild) {
  const box = $("#restbox");
  if (!rest) { box.innerHTML = ""; return; }
  const left = Math.ceil((rest.end - Date.now()) / 1000);
  if (left <= 0 && !rest.beeped) { rest.beeped = true; beep(); try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch (e) {} }
  if (left <= -45) { rest = null; box.innerHTML = ""; return; }
  const over = left <= 0;
  if (rebuild || !box.firstChild) {
    box.innerHTML = `<div class="rest"><div class="t" id="rt"></div><div class="sp sm"><div id="rl"></div><div class="xs" style="opacity:.85">${esc(rest.name)}</div></div><button data-act="rest-">−15</button><button data-act="rest+">+15</button><button data-act="restx" aria-label="Закрити">✕</button><div class="bar" id="rb"></div></div>`;
  }
  box.firstChild.classList.toggle("over", over);
  $("#rt").textContent = over ? "Час!" : mmss(left);
  $("#rl").textContent = over ? "Наступний підхід" : "Відпочинок";
  $("#rb").style.width = (over ? 100 : Math.min(100, (1 - left / rest.total) * 100)) + "%";
}
setInterval(() => {
  if (rest) drawRest();
  if (view === "workout" && S.active) { const el = $("#elapsed"); if (el) el.textContent = durClock(Date.now() - S.active.startedAt); }
}, 250);

/* ---------- UI bits ---------- */
function toast(msg) {
  const t = document.createElement("div"); t.className = "toast"; t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), 2200);
}
function openSheet(html) {
  $("#ovbox").innerHTML = `<div class="ov" data-act="closeov"><div class="sheet" data-stop="1"><div class="grab"></div>${html}</div></div>`;
}
function closeSheet() { $("#ovbox").innerHTML = ""; }
const ICON = {
  today: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6.5 6.5v11M17.5 6.5v11M3 9v6M21 9v6M6.5 12h11"/></svg>',
  history: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  progress: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19h16M6 16l4-5 3 3 5-7"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'
};
function renderTabs() {
  const t = [["today", "Тренування"], ["history", "Історія"], ["progress", "Прогрес"], ["settings", "Налаштування"]];
  const cur = view === "workout" ? "today" : view;
  $("#tabs").innerHTML = t.map(([k, l]) => `<button class="${cur === k ? "on" : ""}" data-act="tab" data-v="${k}">${ICON[k]}<span>${l}</span></button>`).join("");
}
function syncText() {
  return { cloud: "☁︎ синхронізовано", connecting: "☁︎ підключення…", error: "⚠︎ помилка синхронізації, дані на пристрої", local: "дані на цьому пристрої" }[Cloud.status] || "";
}
function renderSync() { const el = $("#sync"); if (el) el.textContent = syncText(); }
function thumb(ex) {
  if (ex.img) return `<img class="thumb" src="${img(ex.img)}" alt="" loading="lazy">`;
  return `<div class="thumb svgt">${ex.type === "cardio" ? "🏊" : "⚡"}</div>`;
}

/* ---------- views ---------- */
function weekBar() {
  const w = curWeek();
  let h = '<div class="weekbar">';
  for (let i = 1; i <= P.weeks; i++) h += `<div class="${i < w ? "done" : i === w ? (i === P.deloadWeek ? "dl" : "on") : ""}"></div>`;
  return h + "</div>";
}
function vToday() {
  const w = curWeek(), dow = new Date().getDay();
  const doneW = weekSessions(w).map(s => s.dayId);
  const todayDay = P.days.find(d => !doneW.includes(d.id));
  let h = `<div class="row"><h1 class="sp">Full Body</h1><span class="pill">Цикл ${P.cycle}</span></div>
    <div class="mut sm">Тиждень ${w} з ${P.weeks}${w === P.deloadWeek ? " · розвантаження" : ""} · <span id="sync" class="sync">${syncText()}</span></div>${weekBar()}`;
  if (cycleOver()) h += `<div class="banner warn">Цикл ${P.cycle} завершено. Попроси Claude додати наступний цикл: дані з історії збережуться.</div>`;
  else if (w === P.deloadWeek) h += `<div class="banner warn"><b>Розвантажувальний тиждень.</b> Вдвічі менше підходів, ваги як минулого тижня. Мета: відновитися перед наступним циклом.</div>`;
  if (S.active) {
    const d = dayOf(S.active.dayId);
    h += `<div class="card today"><div class="row"><div class="sp"><h3>${esc(d.name)}</h3><div class="mut sm">Триває ${dur(Date.now() - S.active.startedAt)}</div></div><button class="btn pri" data-act="resume">Продовжити</button></div></div>`;
  } else {
    const lastS = finished()[0];
    const today = lastS && dayStart(lastS.startedAt).getTime() === dayStart(new Date()).getTime();
    let msg;
    if (!todayDay) msg = "Усі три тренування цього тижня зроблено 💪";
    else if (today) msg = `Сьогодні вже було тренування. Наступне: <b>${esc(todayDay.name)}</b>.`;
    else msg = `Наступне тренування: <b>${esc(todayDay.name)}</b>. ${esc(todayDay.when)}.`;
    h += `<div class="banner">${msg}</div>`;
  }
  h += `<div class="row" style="margin-top:14px"><h2 class="sp" style="margin:0">Цей тиждень</h2>${P.days.map(d => `<span class="pill ${doneW.includes(d.id) ? "ok" : ""}">${d.id} ${doneW.includes(d.id) ? "✓" : ""}</span>`).join(" ")}</div>`;
  const order = [...P.days].sort((a, b) => (doneW.includes(a.id) - doneW.includes(b.id)));
  order.forEach(d => {
    const last = finished().find(s => s.dayId === d.id);
    const isToday = todayDay && todayDay.id === d.id;
    h += `<div class="card daycard ${isToday && !S.active ? "today" : ""}">
      <div class="row"><div class="sp"><h3>${esc(d.name)}</h3><div class="mut sm">${esc(d.when)}${last ? " · востаннє " + dateLabel(last.startedAt) : ""}</div></div>
      ${doneW.includes(d.id) ? '<span class="pill ok">зроблено</span>' : ""}</div>
      <ul class="exlist">${d.ex.map(id => `<li><span>${esc(EX[id].name)}</span><span style="opacity:.75;white-space:nowrap">${EX[id].type !== "cardio" ? planTxt(EX[id], w) : EX[id].min + " хв"}</span></li>`).join("")}</ul>
      <div class="mut xs" style="margin-bottom:10px">${esc(d.note)}</div>
      <button class="btn ${isToday ? "pri" : ""} full" data-act="start" data-d="${d.id}" ${S.active ? "disabled" : ""}>Почати ${d.id}</button></div>`;
  });
  return h;
}

function sugLine(ex, w) {
  const sg = suggest(ex, w);
  if (!sg) {
    if (ex.id === "nordic") return `<div class="sug">Ціль: ${planTxt(ex, w)}, опускання 3-5 с. ${w <= 2 ? "Перші 2 тижні менше обсягу: Nordic дає сильну крепатуру." : ""}</div>`;
    return "";
  }
  const u = ex.type === "assist" ? "кг асисту" : ex.perHand ? "кг у кожній руці" : ex.bar ? "кг разом" : "кг";
  const st = ex.stack ? " (або найближча плитка)" : "";
  if (sg.why === "start") {
    if (ex.type === "assist" && !sg.w) return `<div class="sug">Без асисту: впиши <b>0</b>. Якщо виходить менше ${planReps(ex, w)[0]} повторів, постав противагу.</div>`;
    return `<div class="sug">Стартова вага: <b>${fmt(sg.w)} ${u}</b>${st}. Якщо лишається більше 3 повторів у запасі, додай.</div>`;
  }
  if (sg.why === "up") return `<div class="sug up">Минулого разу всі підходи на максимум повторів. Сьогодні: <b>${fmt(sg.w)} ${u}</b> (${ex.type === "assist" ? "−" : "+"}${fmt(ex.inc)})${st}.</div>`;
  if (sg.why === "bwmax") return `<div class="sug up">Минулого разу все без асисту на максимум повторів. Час додавати обтяження (пояс або гантеля між стоп): скажи Claude, щоб додав рядок.</div>`;
  if (sg.why === "deload") return `<div class="sug">Розвантаження: <b>${fmt(sg.w)} ${u}</b>, вдвічі менше підходів, без відмови.</div>`;
  if (sg.why === "miss") return `<div class="sug">Минулого разу не вийшов мінімум повторів. Лиши <b>${fmt(sg.w)} ${u}</b> і добери повтори.</div>`;
  if (ex.type === "assist" && !sg.w) return `<div class="sug">Без асисту (впиши 0). Ціль: по ${sg.rmax || planReps(ex, w)[1]} в усіх підходах.</div>`;
  return `<div class="sug">Сьогодні: <b>${fmt(sg.w)} ${u}</b>. Коли в усіх підходах буде ${sg.rmax}, вага зросте.</div>`;
}
function warmupLine(ex, w) {
  if (!ex.bar) return "";
  const sg = suggest(ex, w); if (!sg || !isFinite(sg.w)) return "";
  const W = sg.w, B = ex.bar;
  const r = v => Math.max(B, B + Math.round((v - B) / 5) * 5);
  const pl = `Диски для ${fmt(W)} кг (${ex.id === "legpress" ? "платформа" : "гриф"} ${fmt(B)})${plates(W, B)}`;
  if (!ex.warmup) return `<div class="warmup">${pl}</div>`;
  const steps = [[B, 10], [r(W * 0.5), 5], [r(W * 0.7), 3], [r(W * 0.85), 2]].filter((s, i, a) => s[0] < W && (i === 0 || s[0] > a[i - 1][0]));
  return `<div class="warmup">Розминка: ${steps.map(s => `${fmt(s[0])}×${s[1]}`).join(" → ")}<br>${pl}</div>`;
}
function plates(W, B) {
  let side = (W - B) / 2; if (side <= 0.01) return ": без дисків";
  const out = []; [25, 20, 15, 10, 5, 2.5, 1.25].forEach(p => { while (side >= p - 1e-9) { out.push(p); side -= p; } });
  return `: на кожен бік ${out.map(fmt).join(" + ")}`;
}
function ensureEntry(id) {
  const a = S.active, ex = EX[id];
  if (!a.entries) a.entries = {};
  let e = a.entries[id];
  if (ex.type === "cardio") { if (!e) e = a.entries[id] = { min: "", done: false, note: "" }; return e; }
  if (!e || !Array.isArray(e.sets)) {
    const n = planSets(ex, a.week), sg = suggest(ex, a.week);
    e = a.entries[id] = { note: (e && e.note) || "", sets: Array.from({ length: n }, () => ({ w: sg ? sg.w : "", r: "", done: false })) };
  }
  return e;
}
function exCard(id) {
  const ex = EX[id], a = S.active, e = ensureEntry(id), w = a.week;
  const L = lastEntry(id, a.id);
  if (ex.type === "cardio") {
    return `<div class="ex" id="ex-${id}"><div class="top">${thumb(ex)}<div class="sp"><button class="ttl" data-act="info" data-ex="${id}">${esc(ex.name)}</button><div class="meta">${esc(ex.min)} хв</div></div></div>
      <div class="cardio"><input inputmode="numeric" placeholder="${esc(ex.min)}" value="${esc(e.min)}" data-ex="${id}" data-f="min"><span class="mut sm sp">хв</span>
      <button class="btn ${e.done ? "ok" : ""}" data-act="cardio" data-ex="${id}">${e.done ? "✓ Зроблено" : "Відмітити"}</button></div></div>`;
  }
  const load = isLoad(ex);
  const head = ex.type === "time" ? "Сек" : "Повт";
  const wHead = ex.type === "assist" ? "Асист" : ex.perHand ? "Кг/рука" : "Кг";
  const [rmin, rmax] = planReps(ex, w);
  let rows = e.sets.map((s, i) => {
    const p = L && L.e.sets && L.e.sets[i];
    const prev = p && p.done ? (load ? `${fmt(num(p.w))}×${fmt(num(p.r))}` : fmt(num(p.r))) : "–";
    return `<tr class="${s.done ? "done" : ""}"><td class="n">${i + 1}</td><td class="prev">${prev}</td>
      ${load ? `<td><input inputmode="decimal" value="${esc(fmt(num(s.w)))}" data-ex="${id}" data-i="${i}" data-f="w" aria-label="вага"></td>` : ""}
      <td><input inputmode="numeric" value="${esc(fmt(num(s.r)))}" placeholder="${rmin === rmax ? rmax : rmin + "-" + rmax}" data-ex="${id}" data-i="${i}" data-f="r" aria-label="повтори"></td>
      <td><button class="chk" data-act="set" data-ex="${id}" data-i="${i}" aria-label="підхід виконано">${ICON.check}</button></td></tr>`;
  }).join("");
  const noteOpen = ui.notes[id] || e.note;
  return `<div class="ex" id="ex-${id}">
    <div class="top">${thumb(ex)}<div class="sp">${ex.ss ? `<div class="ss">${esc(ex.ss)}</div>` : ""}<button class="ttl" data-act="info" data-ex="${id}">${esc(ex.name)}</button>
      <div class="meta">${planTxt(ex, w)} · ${ex.rest ? "відпочинок " + mmss(ex.rest) : "одразу далі"}${ex.unit ? " · вага " + esc(ex.unit) : ""}</div></div>
      <button class="btn sm" data-act="info" data-ex="${id}">Як?</button></div>
    ${sugLine(ex, w)}${warmupLine(ex, w)}
    <table class="sets"><tr><th>#</th><th>Минулого</th>${load ? `<th>${wHead}</th>` : ""}<th>${head}</th><th>✓</th></tr>${rows}</table>
    ${noteOpen ? `<div style="padding:0 12px"><textarea class="note" placeholder="Нотатка: сидіння, хват, самопочуття…" data-ex="${id}" data-f="note">${esc(e.note)}</textarea></div>` : ""}
    <div class="exfoot"><button class="btn sm" data-act="addset" data-ex="${id}">+ Підхід</button><button class="btn sm" data-act="delset" data-ex="${id}">− Підхід</button>${noteOpen ? "" : `<button class="btn sm" data-act="note" data-ex="${id}">Нотатка</button>`}</div></div>`;
}
function vWorkout() {
  const a = S.active; if (!a) { view = "today"; return vToday(); }
  const d = dayOf(a.dayId);
  let h = `<div class="whead"><div class="row"><div class="sp"><div style="font-weight:700">${esc(d.name)}</div><div class="mut xs">Тиждень ${a.week} · <span id="elapsed">${durClock(Date.now() - a.startedAt)}</span></div></div>
    <button class="btn ok sm" data-act="finish">Завершити</button></div></div>`;
  if (a.week === P.deloadWeek) h += `<div class="banner warn">Розвантажувальний тиждень: вдвічі менше підходів, без відмови.</div>`;
  h += `<div class="banner">${esc(d.note)}</div>`;
  d.ex.forEach(id => { if (EX[id]) h += exCard(id); });
  h += `<div style="margin:18px 0"><button class="btn bad full" data-act="cancel">Скасувати тренування</button></div>`;
  return h;
}
function infoSheet(id) {
  const ex = EX[id];
  const hist = finished().filter(s => s.entries[id] && ((s.entries[id].sets && s.entries[id].sets.some(x => x.done)) || s.entries[id].done)).slice(0, 6);
  let h = "";
  if (ex.img) h += `<img class="photo" src="${img(ex.img)}" alt="${esc(ex.name)}">`;
  h += `<h2 style="margin:12px 0 2px">${esc(ex.name)}</h2><div class="mut sm">${esc(ex.muscles || "")}</div>`;
  const figHtml = (ex.fig && window.hasFigure(ex.fig)) ? window.figureSVG(ex.fig) : "";
  if (ex.photo && window.PHOTO_BASE) {
    const u = n => window.PHOTO_BASE + ex.photo + "/" + n + ".jpg";
    h += `<div class="ph"><figure><img src="${u(0)}" alt="старт" onerror="this.closest('.ph').classList.add('err')"><figcaption>старт</figcaption></figure><figure><img src="${u(1)}" alt="фініш" onerror="this.closest('.ph').classList.add('err')"><figcaption>фініш</figcaption></figure></div>`;
    if (figHtml) h += `<div class="figwrap">${figHtml}</div>`;
  } else if (figHtml) h += figHtml;
  if (ex.type !== "cardio") h += `<div class="row" style="margin-top:10px;flex-wrap:wrap"><span class="pill acc">${planTxt(ex, curWeek())}</span>${ex.rest ? `<span class="pill">відпочинок ${mmss(ex.rest)}</span>` : ""}${ex.start ? `<span class="pill">старт ${fmt(ex.start)} кг${ex.type === "assist" ? " асисту" : ""}</span>` : ""}</div>`;
  h += `<h3 style="margin-top:16px">Як виконувати</h3><ol>${ex.steps.map(s => `<li>${esc(s)}</li>`).join("")}</ol>`;
  if (ex.mistakes && ex.mistakes.length) h += `<h3 style="margin-top:12px">Типові помилки</h3><ul class="bad">${ex.mistakes.map(s => `<li>${esc(s)}</li>`).join("")}</ul>`;
  if (ex.alt) h += `<h3 style="margin-top:12px">Заміна</h3><div class="row">${ex.altImg ? `<img src="${img(ex.altImg)}" alt="" style="width:64px;height:64px;object-fit:cover;border-radius:10px">` : ""}<div class="sm">${esc(ex.alt)}</div></div>`;
  h += `<p style="margin-top:14px"><a href="https://www.youtube.com/results?search_query=${encodeURIComponent(ex.video || ex.name)}" target="_blank" rel="noopener">▶ Відео техніки на YouTube</a></p>`;
  if (hist.length) {
    h += `<h3 style="margin-top:12px">Історія</h3><table class="mini">`;
    hist.forEach(s => { const e = s.entries[id]; h += `<tr><td class="mut">${dateLabel(s.startedAt)}</td><td>${e.sets ? e.sets.filter(x => x.done).map(x => isLoad(ex) ? `${fmt(num(x.w))}×${fmt(num(x.r))}` : fmt(num(x.r))).join(", ") : (e.min ? e.min + " хв" : "✓")}</td></tr>`; });
    h += `</table>`;
  }
  h += `<button class="btn full" style="margin-top:16px" data-act="closeov">Закрити</button>`;
  openSheet(h);
}
function showSummary(a) {
  const sm = computeSummary(a), d = dayOf(a.dayId);
  let h = `<h2 style="margin-top:0">Тренування завершено 🎉</h2><div class="mut">${esc(d.name)} · ${dateLabel(a.startedAt)}</div>
    <div class="kv" style="margin-top:14px"><span class="mut">Тривалість</span><b>${dur(sm.ms)}</b><span class="mut">Підходів</span><b>${sm.sets}</b><span class="mut">Тоннаж</span><b>${Math.round(sm.vol).toLocaleString("uk-UA")} кг</b></div>`;
  if (sm.prs.length) h += `<h3 style="margin-top:16px">Нові рекорди</h3><ul>${sm.prs.map(p => `<li><span class="pr">🏆 ${esc(EX[p.id].name)}</span>: розрахунковий максимум ${fmt(Math.round(p.best * 10) / 10)} кг (було ${fmt(Math.round(p.prev * 10) / 10)})</li>`).join("")}</ul>`;
  if (a.dayId === "C") h += `<div class="banner" style="margin-top:14px">Тепер басейн і спа. Наступне тренування: понеділок, день A.</div>`;
  h += `<button class="btn pri full" style="margin-top:16px" data-act="closeov">Готово</button>`;
  openSheet(h);
}
function vHistory() {
  const list = finished();
  let h = `<h1>Історія</h1><div class="mut sm">${list.length} тренувань</div>`;
  if (!list.length) return h + `<div class="card mut">Тут з'являться завершені тренування.</div>`;
  h += `<div class="card hist">`;
  list.forEach(s => {
    const d = dayOf(s.dayId), sm = computeSummary(s), open = ui.openHist === s.id;
    h += `<div class="s"><button class="row" style="width:100%;text-align:left;padding:0" data-act="hist" data-id="${s.id}"><div class="sp"><b>${esc(d ? d.name : s.dayId)}</b><div class="mut sm">${dateLabel(s.startedAt)} · тиждень ${s.week} · ${dur(sm.ms)} · ${Math.round(sm.vol)} кг</div></div><span class="mut">${open ? "▴" : "▾"}</span></button>`;
    if (open) {
      h += `<table class="mini" style="margin-top:8px">`;
      Object.entries(s.entries).forEach(([id, e]) => {
        const ex = EX[id]; if (!ex) return;
        let v = e.sets ? e.sets.filter(x => x.done).map(x => isLoad(ex) ? `${fmt(num(x.w))}×${fmt(num(x.r))}` : fmt(num(x.r))).join(", ") : (e.done ? (e.min ? e.min + " хв" : "✓") : "");
        if (!v) v = '<span class="mut">пропущено</span>';
        h += `<tr><td>${esc(ex.name)}${e.note ? `<div class="mut xs">${esc(e.note)}</div>` : ""}</td><td style="text-align:right">${v}</td></tr>`;
      });
      h += `</table><div class="row" style="margin-top:8px;justify-content:flex-end">${ui.confirmDel === s.id
        ? `<span class="sm mut sp">Видалити назавжди?</span><button class="btn sm" data-act="delno">Ні</button><button class="btn sm bad" data-act="delyes" data-id="${s.id}">Видалити</button>`
        : `<button class="btn sm bad" data-act="del" data-id="${s.id}">Видалити</button>`}</div>`;
    }
    h += `</div>`;
  });
  return h + `</div>`;
}
function chart(points) {
  if (points.length < 1) return `<div class="card mut sm">Ще немає даних. Зроби кілька тренувань.</div>`;
  const W = 600, H = 170, pl = 34, pr = 12, pt = 12, pb = 22;
  const ys = points.map(p => p.y), mn = Math.min(...ys), mx = Math.max(...ys);
  const lo = Math.floor((mn - (mx - mn || 5) * 0.2)), hi = Math.ceil(mx + (mx - mn || 5) * 0.2);
  const X = i => points.length === 1 ? (pl + W - pr) / 2 : pl + i * (W - pl - pr) / (points.length - 1);
  const Y = v => pt + (hi - v) * (H - pt - pb) / ((hi - lo) || 1);
  let g = "";
  [lo, (lo + hi) / 2, hi].forEach(v => { g += `<line class="gl" x1="${pl}" x2="${W - pr}" y1="${Y(v)}" y2="${Y(v)}"/><text x="2" y="${Y(v) + 3}">${Math.round(v)}</text>`; });
  const path = points.map((p, i) => `${i ? "L" : "M"}${X(i).toFixed(1)} ${Y(p.y).toFixed(1)}`).join(" ");
  const dots = points.map((p, i) => `<circle class="pt" cx="${X(i)}" cy="${Y(p.y)}" r="3.5"/>`).join("");
  const lbl = points.map((p, i) => (i === 0 || i === points.length - 1) ? `<text x="${X(i)}" y="${H - 6}" text-anchor="middle">${p.l}</text>` : "").join("");
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${g}<path class="ln" d="${path}"/>${dots}${lbl}</svg>`;
}
function vProgress() {
  const ids = Object.keys(EX).filter(k => EX[k].type === "weight" || EX[k].type === "assist");
  if (!ids.includes(ui.progEx)) ui.progEx = ids[0];
  const ex = EX[ui.progEx];
  const pts = []; let best = null;
  [...finished()].reverse().forEach(s => {
    const e = s.entries[ui.progEx]; if (!e || !e.sets) return;
    const done = e.sets.filter(x => x.done && isFinite(num(x.w)));
    if (!done.length) return;
    let y;
    if (ex.type === "assist") y = Math.min(...done.map(x => num(x.w)));
    else { y = Math.max(...done.map(x => e1rm(num(x.w), num(x.r)))); done.forEach(x => { if (!best || e1rm(num(x.w), num(x.r)) > e1rm(num(best.w), num(best.r))) best = x; }); }
    const d = new Date(s.startedAt);
    pts.push({ y: Math.round(y * 10) / 10, l: `${d.getDate()}.${pad(d.getMonth() + 1)}`, s, done });
  });
  const total = finished().length;
  let h = `<h1>Прогрес</h1><div class="mut sm">${total} тренувань · тиждень ${curWeek()} з ${P.weeks}</div>
    <div class="field" style="margin:14px 0"><select data-prog="1">${P.days.map(d => `<optgroup label="${esc(d.name)}">${d.ex.filter(k => ids.includes(k)).map(k => `<option value="${k}" ${k === ui.progEx ? "selected" : ""}>${esc(EX[k].name)}</option>`).join("")}</optgroup>`).join("")}</select></div>
    <div class="card"><h3>${esc(ex.name)}</h3><div class="mut sm" style="margin-bottom:8px">${ex.type === "assist" ? "Асист у кг (менше = сильніше)" : "Розрахунковий максимум на 1 повтор, кг"}</div>${chart(pts)}`;
  if (best) h += `<div class="sm" style="margin-top:10px">Найкращий підхід: <b>${fmt(num(best.w))} кг × ${fmt(num(best.r))}</b> (≈ ${fmt(Math.round(e1rm(num(best.w), num(best.r))))} кг на 1 раз)</div>`;
  if (pts.length) h += `<table class="mini" style="margin-top:10px">${pts.slice().reverse().slice(0, 8).map(p => `<tr><td class="mut">${dateLabel(p.s.startedAt)}</td><td>${p.done.map(x => `${fmt(num(x.w))}×${fmt(num(x.r))}`).join(", ")}</td></tr>`).join("")}</table>`;
  return h + `</div>`;
}
function vSettings() {
  const st = S.settings;
  const standalone = !(window.claude && window.claude.use);
  return `<h1>Налаштування</h1><div class="mut sm"><span id="sync" class="sync">${syncText()}</span></div>
  <div class="card">
    <div class="row"><div class="field sp"><label class="mut sm">Зріст, см</label><input inputmode="numeric" value="${esc(st.heightCm)}" data-set="heightCm"></div>
    <div class="field sp"><label class="mut sm">Вага, кг</label><input inputmode="decimal" value="${esc(fmt(st.weightKg))}" data-set="weightKg"></div></div>
    <div class="field"><label class="mut sm">Початок циклу (день першого тренування)</label><input type="date" value="${esc(st.startDate || "")}" data-set="startDate"></div>
    <div class="field"><label class="mut sm">Тиждень циклу</label><select data-set="weekOverride"><option value="">Автоматично за датою (зараз ${Math.min(Math.max(rawWeek(), 1), P.weeks)})</option>${[1, 2, 3, 4, 5].map(i => `<option value="${i}" ${+st.weekOverride === i ? "selected" : ""}>Тиждень ${i}${i === 5 ? " (розвантаження)" : ""}</option>`).join("")}</select></div>
    <label class="row" style="margin-top:8px"><input type="checkbox" ${st.sound ? "checked" : ""} data-set="sound"> <span>Звук наприкінці відпочинку</span></label>
  </div>
  <h2>Резервна копія</h2>
  <div class="card">
    <div class="mut sm">Збережи копію, щоб не втратити історію при зміні телефона або браузера.</div>
    <div class="row" style="margin-top:10px;flex-wrap:wrap"><button class="btn sm" data-act="copy">Скопіювати дані</button><button class="btn sm" data-act="export">Завантажити файл</button></div>
    <div class="field"><label class="mut sm">Відновити з копії: встав текст або вибери файл</label><textarea id="imptxt" rows="3" placeholder='{"settings":…}'></textarea>
    <input type="file" id="impfile" accept=".json,application/json"></div>
    <button class="btn sm" data-act="import">Відновити</button>
  </div>
  ${standalone ? `<h2>Встановлення на телефон</h2><div class="card sm">iPhone: Safari → «Поділитися» → «На екран Додому».<br>Android: Chrome → меню ⋮ → «Встановити застосунок».<br>Після встановлення працює без інтернету.</div>` : ""}
  <h2>Скидання</h2><div class="card">${ui.confirmReset
    ? `<div class="sm" style="margin-bottom:10px">Видалити всю історію і налаштування? Це не можна скасувати.</div><div class="row"><button class="btn sm" data-act="resetno">Ні</button><button class="btn sm bad" data-act="resetyes">Так, видалити</button></div>`
    : `<button class="btn sm bad" data-act="reset">Скинути всі дані</button>`}</div>
  <div class="mut xs" style="margin:16px 0">Цикл ${P.cycle}: тижні 1-4 робочі, 5-й розвантажувальний. Усі ваги для штанги, Сміта і жиму ногами вказані разом із грифом або платформою (гриф 20 кг, Сміт 11,3 кг, жим ногами 75,7 кг).</div>`;
}

function render() {
  const app = $("#app");
  const y = window.scrollY;
  let h;
  if (view === "workout") h = vWorkout();
  else if (view === "history") h = vHistory();
  else if (view === "progress") h = vProgress();
  else if (view === "settings") h = vSettings();
  else h = vToday();
  app.innerHTML = h;
  renderTabs();
  window.scrollTo(0, y);
}

/* ---------- events ---------- */
document.addEventListener("click", ev => {
  const t = ev.target.closest("[data-act]");
  if (!t) return;
  if (t.dataset.act === "closeov" && ev.target.closest("[data-stop]") && t.classList.contains("ov")) return;
  const a = t.dataset.act, ex = t.dataset.ex;
  switch (a) {
    case "tab": view = (t.dataset.v === "today" && S.active) ? "workout" : t.dataset.v; ui.confirmReset = false; render(); window.scrollTo(0, 0); break;
    case "start": unlockAudio(); startWorkout(t.dataset.d); break;
    case "resume": view = "workout"; render(); window.scrollTo(0, 0); break;
    case "set": toggleSet(ex, +t.dataset.i); break;
    case "addset": addSet(ex); break;
    case "delset": delSet(ex); break;
    case "note": ui.notes[ex] = true; render(); break;
    case "cardio": { const e = S.active.entries[ex]; e.done = !e.done; save(); render(); break; }
    case "info": infoSheet(ex); break;
    case "closeov": closeSheet(); break;
    case "rest-": if (rest) { rest.end -= 15000; rest.total = Math.max(1, rest.total - 15); drawRest(); } break;
    case "rest+": if (rest) { rest.end += 15000; rest.total += 15; rest.beeped = false; drawRest(); } break;
    case "restx": rest = null; drawRest(); break;
    case "finish": {
      const left = Object.entries(S.active.entries).reduce((n, [id, e]) => n + (e.sets ? e.sets.filter(x => !x.done).length : 0), 0);
      if (left) openSheet(`<h2 style="margin-top:0">Завершити тренування?</h2><div class="mut">Невідмічених підходів: ${left}. Вони не зарахуються.</div><div class="row" style="margin-top:16px"><button class="btn sp" data-act="closeov">Назад</button><button class="btn ok sp" data-act="finishyes">Завершити</button></div>`);
      else finishWorkout();
      break;
    }
    case "finishyes": closeSheet(); finishWorkout(); break;
    case "cancel": openSheet(`<h2 style="margin-top:0">Скасувати тренування?</h2><div class="mut">Усі відмітки цього тренування буде видалено.</div><div class="row" style="margin-top:16px"><button class="btn sp" data-act="closeov">Назад</button><button class="btn bad sp" data-act="cancelyes">Скасувати</button></div>`); break;
    case "cancelyes": closeSheet(); cancelWorkout(); break;
    case "hist": ui.openHist = ui.openHist === t.dataset.id ? null : t.dataset.id; ui.confirmDel = null; render(); break;
    case "del": ui.confirmDel = t.dataset.id; render(); break;
    case "delno": ui.confirmDel = null; render(); break;
    case "delyes": { const id = t.dataset.id; S.sessions = S.sessions.filter(s => s.id !== id); ui.confirmDel = null; save(); Cloud.delSession(id); render(); toast("Видалено"); break; }
    case "prog": ui.progEx = ex; render(); break;
    case "copy": {
      const txt = JSON.stringify({ app: "fullbody", v: 1, exportedAt: new Date().toISOString(), settings: S.settings, sessions: S.sessions }, null, 1);
      try { navigator.clipboard.writeText(txt).then(() => toast("Скопійовано"), () => showExport(txt)); } catch (e) { showExport(txt); }
      break;
    }
    case "export": exportFile(); break;
    case "import": importData(); break;
    case "reset": ui.confirmReset = true; render(); break;
    case "resetno": ui.confirmReset = false; render(); break;
    case "resetyes": {
      const old = S.sessions.map(s => s.id);
      S = { settings: { heightCm: 186, weightKg: 83, startDate: null, weekOverride: null, sound: true }, sessions: [], active: null, updatedAt: Date.now() };
      ui.confirmReset = false; Local.save(); Cloud.putState(); old.forEach(id => Cloud.delSession(id)); render(); toast("Дані скинуто"); break;
    }
  }
});
document.addEventListener("input", ev => {
  const t = ev.target;
  if (t.dataset.f && S.active) {
    const e = S.active.entries[t.dataset.ex]; if (!e) return;
    if (t.dataset.f === "note") e.note = t.value;
    else if (t.dataset.f === "min") e.min = t.value;
    else { const s = e.sets[+t.dataset.i]; const v = num(t.value); s[t.dataset.f] = isFinite(v) ? v : ""; }
    saveSoon();
  }
});
document.addEventListener("change", ev => {
  const t = ev.target;
  if (t.dataset.prog) { ui.progEx = t.value; render(); return; }
  const k = t.dataset.set; if (!k) return;
  if (k === "sound") S.settings.sound = t.checked;
  else if (k === "weekOverride") S.settings.weekOverride = t.value ? +t.value : null;
  else if (k === "startDate") S.settings.startDate = t.value || null;
  else { const v = num(t.value); if (isFinite(v)) S.settings[k] = v; }
  save(); render();
});
document.addEventListener("focusin", ev => { const t = ev.target; if (t.tagName === "INPUT" && t.dataset.f && t.dataset.f !== "min") setTimeout(() => { try { t.select(); } catch (e) {} }, 0); });

function showExport(txt) { openSheet(`<h2 style="margin-top:0">Копія даних</h2><div class="mut sm">Виділи і скопіюй текст.</div><textarea style="width:100%;height:240px;margin-top:10px;background:var(--card2);border:0;border-radius:10px;padding:8px" readonly>${esc(txt)}</textarea><button class="btn full" style="margin-top:10px" data-act="closeov">Закрити</button>`); }
async function exportFile() {
  const txt = JSON.stringify({ app: "fullbody", v: 1, exportedAt: new Date().toISOString(), settings: S.settings, sessions: S.sessions }, null, 1);
  const filename = `fullbody-${isoDate(new Date())}.json`;
  try {
    if (window.claude && window.claude.use) {
      const dl = await window.claude.use("downloads");
      if (dl) { await dl.save({ filename, data: txt }); return; }
      showExport(txt); return;
    }
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([txt], { type: "application/json" })); a.download = filename; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  } catch (e) { showExport(txt); }
}
async function importData() {
  let txt = ($("#imptxt") || {}).value || "";
  const f = $("#impfile") && $("#impfile").files[0];
  if (f) txt = await f.text();
  try {
    const d = JSON.parse(txt);
    if (!d || !Array.isArray(d.sessions)) throw new Error("bad");
    const map = new Map(); S.sessions.forEach(s => map.set(s.id, s)); d.sessions.forEach(s => map.set(s.id, s));
    S.sessions = [...map.values()].sort((a, b) => a.startedAt - b.startedAt);
    if (d.settings) S.settings = Object.assign({}, S.settings, d.settings);
    save(); for (const s of d.sessions) Cloud.putSession(s);
    render(); toast(`Відновлено: ${d.sessions.length} тренувань`);
  } catch (e) { toast("Не вдалося прочитати копію"); }
}

/* ---------- boot ---------- */
const saved = Local.load();
if (saved && saved.settings) S = Object.assign(S, saved, { settings: Object.assign({}, S.settings, saved.settings) });
if (S.settings.dataVersion !== 2) {
  S.sessions = []; S.active = null; S.settings.dataVersion = 2; S.settings.cycle = null;
}
if (S.settings.startDate && S.settings.weekFix !== 1) {
  S.settings.startDate = isoDate(mondayOf(parseISO(S.settings.startDate)).getTime() < parseISO(S.settings.startDate).getTime() && parseISO(S.settings.startDate).getDay() === 0 ? new Date(parseISO(S.settings.startDate).getTime() + 864e5) : mondayOf(parseISO(S.settings.startDate)));
  S.sessions.forEach(x => { if ((x.cycle || 1) === P.cycle) x.week = weekAt(x.startedAt); });
  S.settings.weekFix = 1; Local.save();
}
if (S.settings.cycle !== P.cycle) {
  S.settings.cycle = P.cycle; S.settings.startDate = null; S.settings.weekOverride = null;
  if (S.active && !dayOf(S.active.dayId)) S.active = null;
  Local.save();
}
if (S.active) view = "workout";
render();
Cloud.init();
try {
  if ("serviceWorker" in navigator && !(window.claude && window.claude.use) && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
} catch (e) {}
})();
