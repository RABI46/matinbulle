import {
  DAYS,
  EVENING,
  WEEK,
  dayKeyOf,
  daysLabel,
  dawnAt,
  formatClock,
  formatCountdown,
  formatMinutes,
  formatZoneOffset,
  localZone,
  parseTime,
  routineMinutes,
  routineRemaining,
  ROUTINE,
  TIME_ZONES,
  timeLevel,
  zoneOffsetMinutes,
  zonedDate,
} from "./logic.js";
import { SOUNDS, schedulePhrase } from "./sounds.js";
import { alarmPlan, dateKey, tomorrowKey, sessionSteps, validException, secondsUntil, stepClockLabel } from "./flexible.mjs";
import { alarmTestMessage, validateBackup, restoreBackup } from "./safety.mjs";

const KEY = "matinbulle.v1";
const APP_VERSION = "1.3.0";
const PROFILES_KEY = "matinbulle.profiles.v1";
const STARS_KEY = "matinbulle.stars.v2";
const PREFS_KEY = "matinbulle.prefs.v1";
const EXCEPTION_KEY = "matinbulle.alarm-exception.v1";
let express = false;
let STEPS = ROUTINE;
const THEME = { reveil: "nuit", routine: "jour", widgets: "jour", reglages: "jour" };
const HOLD_MS = 1500;
const RING = 2 * Math.PI * 100;

const $ = (id) => document.getElementById(id);
const saved = JSON.parse(localStorage.getItem(KEY) || "null");
const alarm = {
  time: "07:15",
  days: [...WEEK],
  enabled: true,
  rise: true,
  sound: "bulles",
  tz: localZone(),
  voice: true,
  ...(saved || {}),
};
let step = 0;
let remaining = STEPS[0].seconds;
let running = false;
let paused = false;
let stepDeadline = 0;
let started = false;
let finished = false;
let lastFired = "";
/** Instant déjà confié à l'alarme système (0 = annulée). */
let armedKey = "";
let lastNativeAt = 0;
let lastNativeSettings = "";

const save = () => localStorage.setItem(KEY, JSON.stringify(alarm));

const zoneOf = () => alarm.tz || localZone();
let exception = validException(readJSON(EXCEPTION_KEY, null));
/** Date « murale » : ses getters donnent l'heure du fuseau choisi. */
const wallClock = (real = new Date()) => zonedDate(zoneOf(), real);

/* ---------- profils, préférences et récompenses ---------- */
const STAR_CENTS = 20;
let shownDay = "";

function readJSON(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    return value == null ? fallback : value;
  } catch {
    return fallback;
  }
}

const escapeHTML = (value) =>
  String(value).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );

const defaultProfile = () => ({
  id: "nono",
  name: "Nono",
  steps: ROUTINE.map((s) => ({ ...s })),
  goal: { label: "Une sortie au parc", stars: 20 },
});

function readProfiles() {
  const saved = readJSON(PROFILES_KEY, null);
  if (saved && Array.isArray(saved.list) && saved.list.length) {
    const list = saved.list
      .filter((p) => p && typeof p.id === "string" && Array.isArray(p.steps) && p.steps.length)
      .map((p) => ({
        id: p.id,
        name: String(p.name || "Profil"),
        steps: p.steps.map((s) => ({
          name: String(s.name || "Étape"),
          note: String(s.note || ""),
          seconds: Math.max(60, Math.min(3600, Number(s.seconds) || 300)),
        })),
        goal:
          p.goal && typeof p.goal === "object"
            ? { label: String(p.goal.label || ""), stars: Math.max(1, Number(p.goal.stars) || 20) }
            : { label: "", stars: 20 },
      }));
    if (list.length) {
      return {
        active: list.some((p) => p.id === saved.active) ? saved.active : list[0].id,
        list,
      };
    }
  }
  const profile = defaultProfile();
  return { active: profile.id, list: [profile] };
}

const profiles = readProfiles();
const activeProfile = () =>
  profiles.list.find((p) => p.id === profiles.active) || profiles.list[0];
STEPS = activeProfile().steps;

const saveProfiles = () => localStorage.setItem(PROFILES_KEY, JSON.stringify(profiles));

const prefs = { text: "normal", oneThing: true, contrast: false, hideTimer: false, ...readJSON(PREFS_KEY, {}) };
const savePrefs = () => localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));

function readStars() {
  const saved = readJSON(STARS_KEY, null);
  if (saved && typeof saved === "object") return saved;
  // Reprise de l'ancien historique plat : une seule série, un seul profil.
  const old = readJSON("matinbulle.stars.v1", null);
  if (old && typeof old === "object") return { [profiles.active]: old };
  return {};
}

let stars = readStars();
const saveStars = () => localStorage.setItem(STARS_KEY, JSON.stringify(stars));

const starMap = (profileId = profiles.active) => {
  const map = stars[profileId];
  return map && typeof map === "object" ? map : {};
};

const todayIndexes = () => {
  const list = starMap()[dayStamp()];
  return Array.isArray(list) ? list : [];
};


const dayStamp = (date = wallClock()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;

const euros = (count) =>
  new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(
    (count * STAR_CENTS) / 100,
  );

const longDay = new Intl.DateTimeFormat("fr-FR", {
  weekday: "long",
  day: "numeric",
  month: "long",
});

/** Ne garde que l'historique utile au mois affiché. */
function pruneStars() {
  const today = wallClock();
  const keep = new Set();
  for (let i = 0; i < 45; i++) {
    const day = new Date(today);
    day.setDate(today.getDate() - i);
    keep.add(dayStamp(day));
  }
  for (const series of Object.values(stars)) {
    if (!series || typeof series !== "object") continue;
    for (const key of Object.keys(series)) if (!keep.has(key)) delete series[key];
  }
}

/** Une étape conclue vaut une étoile, une seule fois par jour et par profil. */
function awardStar(index) {
  const key = dayStamp();
  const map = starMap();
  const got = Array.isArray(map[key]) ? map[key] : [];
  if (got.includes(index)) return;
  stars[profiles.active] = { ...map, [key]: [...got, index].sort((a, b) => a - b) };
  pruneStars();
  try {
    saveStars();
  } catch {
    // Historique non enregistré : la journée reste juste, elle sera perdue.
  }
  renderStars();
  renderEvening();
  const today = $("rewardsToday");
  today.classList.remove("is-earned");
  void today.offsetWidth;
  today.classList.add("is-earned");
  const count = todayIndexes().length;
  announce(count === 1 ? "Première étoile du jour." : `${count} étoiles aujourd'hui.`);
}

function renderStars() {
  const today = wallClock();
  const map = starMap();
  const cells = [];
  let total = 0;
  for (let i = 29; i >= 0; i--) {
    const day = new Date(today);
    day.setDate(today.getDate() - i);
    const list = map[dayStamp(day)];
    const count = Array.isArray(list) ? list.length : 0;
    total += count;
    const label = `${longDay.format(day)} : ${count} étoile${count > 1 ? "s" : ""}`;
    cells.push(
      `<li class="star-day"${i === 0 ? ' data-today="true"' : ""}${
        count === 0 ? ' data-zero="true"' : ""
      } aria-label="${label}">` +
        `<span class="star-day-num" aria-hidden="true">${day.getDate()}</span>` +
        `<span class="star-day-count" aria-hidden="true">★ ${count}</span>` +
        `</li>`,
    );
  }
  $("starGrid").innerHTML = cells.join("");
  const stored = map[dayStamp(today)];
  const todayCount = Array.isArray(stored) ? stored.length : 0;
  $("rewardsToday").textContent = `Aujourd'hui : ${todayCount} ★ · ${euros(todayCount)}`;
  $("rewardsTotal").textContent = `${total} ★`;
  $("rewardsMoney").textContent = euros(total);
  renderGoal(total);
  shownDay = dayStamp(today);
}

function renderGoal(total) {
  const goal = activeProfile().goal || { label: "", stars: 20 };
  const target = Math.max(1, Number(goal.stars) || 20);
  $("goalLabel").textContent = goal.label ? `Objectif : ${goal.label}` : "Objectif à définir";
  $("goalNote").textContent =
    total >= target
      ? `Objectif atteint : ${total} / ${target} étoiles, bravo !`
      : `${total} / ${target} étoiles · encore ${target - total} à gagner`;
  $("goalBar").style.width = `${Math.min(100, (total / target) * 100)}%`;
}

function renderEvening() {
  const got = todayIndexes();
  $("eveningList").innerHTML = EVENING.map((step, i) => {
    const done = got.includes(100 + i);
    return `<li>
      <span class="evening-name">${step.name}</span>
      <span class="value">${step.note}</span>
      <button class="btn btn--ghost btn--sm" data-evening="${i}"${done ? " disabled" : ""}>${done ? "Fait ✓" : "Terminé"}</button>
    </li>`;
  }).join("");
  $("eveningStars").textContent = `${EVENING.filter((_, i) => got.includes(100 + i)).length} ★`;
}

function announce(text) {
  $("srLive").textContent = text;
}

/* ---------- annonces vocales ---------- */
let spokenVoice = null;

function pickVoice() {
  if (!("speechSynthesis" in window)) return null;
  // Voix françaises les plus naturelles d'abord : les voix « compact » et
  // eSpeak sont celles qui sonnent robotique, on les relègue en dernier.
  const voices = (window.speechSynthesis.getVoices?.() || []).filter((v) => /^fr/i.test(v.lang));
  if (!voices.length) return null;
  const natural = /(naturel|natural|neural|premium|enhanced|google|microsoft|siri|am[eé]lie|audrey|hortense|julie|thomas|aur[eé]lie|marie|virginie|denise)/i;
  const robotic = /(compact|e-?speak|robot|pico|festival|albert|\bsam\b)/i;
  let best = voices[0];
  let bestScore = -Infinity;
  for (const voice of voices) {
    let score = 0;
    if (/^fr[-_]fr/i.test(voice.lang)) score += 4;
    if (natural.test(voice.name)) score += 6;
    if (robotic.test(voice.name)) score -= 8;
    if (voice.localService) score += 1;
    if (voice.default) score += 0.5;
    if (score > bestScore) {
      bestScore = score;
      best = voice;
    }
  }
  return best;
}

if ("speechSynthesis" in window) {
  spokenVoice = pickVoice();
  window.speechSynthesis.addEventListener?.("voiceschanged", () => {
    spokenVoice = pickVoice();
  });
}

function speak(text) {
  if (!alarm.voice || !text || !("speechSynthesis" in window)) return;
  try {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "fr-FR";
    utterance.rate = 0.92;
    utterance.pitch = 1;
    if (spokenVoice) utterance.voice = spokenVoice;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  } catch {
    // Pas de synthèse disponible : la routine reste utilisable sans voix.
  }
}

const shutUp = () => {
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
};

const spokenMinutes = (seconds) =>
  seconds <= 60 ? "Une minute" : `${Math.round(seconds / 60)} minutes`;
const stepStartText = (index) => {
  const s = STEPS[index];
  return `Étape ${index + 1} sur ${STEPS.length} : ${s.name}. ${spokenMinutes(s.seconds)}.`;
};
const stepEndText = (index) => `${STEPS[index].name} : c'est terminé.`;

/* ---------- onglets & thème ---------- */
function showTab(name) {
  document.querySelectorAll(".panel").forEach((panel) => {
    panel.hidden = panel.id !== `panel-${name}`;
  });
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.setAttribute("aria-selected", String(tab.dataset.target === name));
  });
  $("phone").dataset.theme = THEME[name];
  $("phone").dataset.panel = name;
  $("main").scrollTop = 0;
  if (name !== "reveil") renderGauge(wallClock());
  if (name === "reglages") refreshHealth();
}
document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => showTab(tab.dataset.target));
});

/* ---------- réveil ---------- */
function renderDays() {
  $("days").innerHTML = "";
  DAYS.forEach((day) => {
    const chip = document.createElement("button");
    chip.className = "chip";
    chip.type = "button";
    chip.textContent = day.short;
    chip.setAttribute("aria-label", day.name);
    chip.setAttribute("aria-pressed", String(alarm.days.includes(day.key)));
    chip.addEventListener("click", () => {
      const on = alarm.days.includes(day.key);
      alarm.days = on ? alarm.days.filter((k) => k !== day.key) : [...alarm.days, day.key];
      save();
      renderDays();
      renderAlarm(new Date());
    });
    $("days").append(chip);
  });
}

function renderAlarm(now = new Date()) {
  const selected = alarmPlan(alarm, zoneOf(), exception, now);
  const next = selected.next;
  $("alarmTime").value = alarm.time;
  $("nextTime").textContent = next ? next.time : alarm.time;
  $("nextMeta").textContent = alarm.enabled
    ? next
      ? `dans ${formatCountdown(next.at - now)} · ${next.kind === "once" ? "exception" : daysLabel(alarm.days)}`
      : "aucune sonnerie programmée"
    : "réveil désactivé";
  $("alarmPill").textContent = alarm.enabled ? "Réveil actif" : "Réveil désactivé";
  $("alarmPill").dataset.off = String(!alarm.enabled);
  $("toggleAlarm").textContent = alarm.enabled ? "Désactiver" : "Activer";
  $("rise").setAttribute("aria-checked", String(alarm.rise));
  $("voice").setAttribute("aria-checked", String(alarm.voice));
  $("soundName").textContent = currentSound().name;

  $("wSmallTime").textContent = next?.time ?? alarm.time;
  $("wSmallCount").textContent = alarm.enabled && next ? `dans ${formatCountdown(next.at - now)}` : "désactivé";
  $("wMidTime").textContent = next?.time ?? alarm.time;
  $("wMidDays").textContent = next?.kind === "once" ? "Réveil exceptionnel" : daysLabel(alarm.days);
  $("wLargeTime").textContent = next?.time ?? alarm.time;
  $("wLargeCount").textContent = alarm.enabled && next ? `dans ${formatCountdown(next.at - now)}` : "désactivé";
      $("wLargeSteps").innerHTML = STEPS.map(
      (s, i) =>
        `<span data-current="${i === step && !finished}">${i + 1}. ${escapeHTML(s.name)}</span>`,
    ).join("");

    armNative(selected, now);
    renderException(now);
    renderZone(now);
    pushWidget();
}

function armNative({next, queue}, now) {
  const bridge = window.AndroidBridge;
  if (!bridge?.armPlan) return;
  const at = next?.at.getTime() ?? 0;
  const resume = JSON.stringify(queue.slice(1).map(entry => [entry.at.getTime(), entry.wallKey]));
  const key = `${at}|${resume}|${zoneOf()}|${alarm.sound}|${alarm.rise}`;
  if (key === armedKey) return;
  const settings = JSON.stringify([alarm, exception]);
  // Laisse Android délivrer une alarme qui vient d’arriver avant de remplacer son intent.
  if (lastNativeSettings === settings && lastNativeAt > 0 && now.getTime() >= lastNativeAt
      && now.getTime() - lastNativeAt < 60_000) return;
  try {
    bridge.armPlan(at, next?.wallKey ?? "", resume, alarm.sound, alarm.rise);
    armedKey = key;
    lastNativeSettings = settings;
    lastNativeAt = at;
  } catch {
    armedKey = "";
  }
}

function renderException(now = new Date()) {
  const tomorrow = tomorrowKey(zoneOf(), now);
  const next = alarmPlan(alarm, zoneOf(), exception, now).next;
  // Conserver l’exception de la veille jusqu’après la fenêtre de rattrapage.
  const currentDate = dateKey(zoneOf(),now);
  const active = exception && exception.date >= currentDate;
  $("clearTomorrow").disabled = !active;
  $("tomorrowState").textContent = !active ? "Aucun changement prévu."
    : exception.mode === "skip" ? `Pas de réveil le ${exception.date.split("-").reverse().join("/")}.`
      : `Exception le ${exception.date.split("-").reverse().join("/")} à ${exception.time}.`;
  $("tomorrowResume").textContent = !active ? ""
    : !alarm.enabled ? "Le réveil principal est désactivé."
    : !next ? "Aucune prochaine sonnerie."
    : next.kind === "once" ? "Le planning habituel reprend ensuite."
    : `Prochain réveil habituel : ${next.date.split("-").reverse().join("/")} à ${next.time}.`;
  if (!$("tomorrowTime").value || $("tomorrowTime").dataset.date !== tomorrow) {
    $("tomorrowTime").value = exception?.date === tomorrow && exception.mode === "time" ? exception.time : alarm.time;
    $("tomorrowTime").dataset.date = tomorrow;
  }
}

function setException(mode) {
  const time = $("tomorrowTime").value;
  if (mode === "time" && !parseTime(time)) return;
  const value = mode ? {date:tomorrowKey(zoneOf()),mode,...(mode === "time" ? {time} : {})} : null;
  try {
    if (value) localStorage.setItem(EXCEPTION_KEY,JSON.stringify(value));
    else localStorage.removeItem(EXCEPTION_KEY);
    exception = value;
    renderAlarm();
    announce(value ? $("tomorrowState").textContent : "Planning habituel rétabli.");
  } catch {
    announce("Impossible d’enregistrer le changement.");
  }
}

$("setTomorrow").addEventListener("click", () => setException("time"));
$("skipTomorrow").addEventListener("click", () => setException("skip"));
$("clearTomorrow").addEventListener("click", () => setException(null));

/* ---------- fuseau horaire ---------- */
function renderZone(now = new Date()) {
  const zone = zoneOf();
  const home = localZone();
  const list = [home, ...TIME_ZONES.filter((z) => z !== home)];
  if (!list.includes(zone)) list.unshift(zone);
  const select = $("alarmZone");
  if (select.options.length !== list.length) {
    select.innerHTML = list
      .map((z) => `<option value="${z}">${z.replace(/_/g, " ")}</option>`)
      .join("");
  }
  select.value = zone;
  const offset = formatZoneOffset(zoneOffsetMinutes(zone, now));
  $("zoneHint").textContent = `Il est ${formatClock(wallClock(now))} · ${offset}`;
}

$("alarmTime").addEventListener("change", (event) => {
  if (!parseTime(event.target.value)) return;
  alarm.time = event.target.value;
  save();
  renderAlarm(new Date());
});

$("toggleAlarm").addEventListener("click", () => {
  alarm.enabled = !alarm.enabled;
  save();
  renderAlarm(new Date());
});

$("rise").addEventListener("click", () => {
  alarm.rise = !alarm.rise;
  save();
  renderAlarm(new Date());
});

$("voice").addEventListener("click", () => {
  alarm.voice = !alarm.voice;
  save();
  renderAlarm(new Date());
  if (alarm.voice) speak("Annonces vocales activées.");
  else shutUp();
});

$("alarmZone").addEventListener("change", (event) => {
  alarm.tz = event.target.value || localZone();
  save();
  renderAlarm(new Date());
  renderGauge(wallClock());
});

/* ---------- son ---------- */
let ctx = null;
let master = null;
let loopTimer = null;

function ensureAudio() {
  if (!ctx) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    ctx = new AudioCtx();
    master = ctx.createGain();
    master.gain.value = 0.0001;
    master.connect(ctx.destination);
  }
  return ctx;
}

// Un navigateur n'autorise le son qu'après un geste : on débloque à la première touche.
function armAudio() {
  const audio = ensureAudio();
  if (audio && audio.state === "suspended") audio.resume().catch(() => {});
}
window.addEventListener("pointerdown", armAudio);
document.addEventListener("keydown", armAudio);

const currentSound = () => SOUNDS.find((s) => s.id === alarm.sound) || SOUNDS[0];

function previewSound(sound) {
  const audio = ensureAudio();
  if (!audio) return;
  audio.resume().catch(() => {});
  const gain = audio.createGain();
  gain.gain.value = 0.4;
  gain.connect(audio.destination);
  try {
    schedulePhrase(audio, gain, sound);
  } catch {
    // Pas de son possible : la sélection reste enregistrée.
  }
  setTimeout(() => gain.disconnect(), (sound.length + 1) * 1000);
}

function loopSound() {
  clearTimeout(loopTimer);
  loopTimer = null;
  if (!ctx) return;
  if (ctx.state !== "running") {
    loopTimer = setTimeout(loopSound, 400);
    return;
  }
  const sound = currentSound();
  try {
    schedulePhrase(ctx, master, sound, ctx.currentTime + 0.06);
  } catch {
    return;
  }
  loopTimer = setTimeout(loopSound, Math.max(1300, sound.length * 1000));
}

function renderSounds() {
  $("soundList").innerHTML = "";
  SOUNDS.forEach((sound) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "sound-opt";
    button.setAttribute("aria-pressed", String(sound.id === alarm.sound));
    button.innerHTML = `<span class="sound-wave" aria-hidden="true"></span><span>${sound.name}</span>`;
    button.addEventListener("click", () => {
      alarm.sound = sound.id;
      save();
      renderSounds();
      renderAlarm(new Date());
      previewSound(sound);
    });
    $("soundList").append(button);
  });
}

$("soundOpen").addEventListener("click", () => {
  renderSounds();
  $("soundSheet").showModal();
});
$("soundClose").addEventListener("click", () => $("soundSheet").close());

/* ---------- célébration : une seule, 600 ms ---------- */
const CONFETTI = ["#C2410C", "#F2C078", "#3E9C7F", "#DE6A4E"];

function celebrate(count = 14) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const host = $("fx");
  for (let i = 0; i < count; i++) {
    const piece = document.createElement("i");
    piece.className = "confetti";
    piece.style.cssText = `--x:${15 + Math.random() * 70}%;--dx:${(Math.random() - 0.5) * 120}px;--rot:${Math.random() * 400}deg;--c:${CONFETTI[i % CONFETTI.length]};animation-delay:${Math.random() * 0.1}s`;
    host.append(piece);
    setTimeout(() => piece.remove(), 750);
  }
}

/* ---------- routine ---------- */
function renderRoutine() {
  const current = STEPS[step];
  const done = finished;
  $("stepIndex").textContent = done ? "Terminé" : `Étape ${step + 1} sur ${STEPS.length}`;
  $("stepName").textContent = done ? "Routine terminée" : current.name;
  $("stepNote").textContent = done ? "Tu as terminé la routine du matin." : current.note;
  $("stepNote").hidden = !done && !current.note;
  const timeLabel = stepClockLabel({remaining,paused,finished:done});
  if ($("stepTimer").textContent !== timeLabel) $("stepTimer").textContent = timeLabel;
  $("stepTimer").hidden = prefs.hideTimer && !done;
  $("stepMeter").hidden = prefs.hideTimer || done;
  $("stepTimer").dataset.done = String(paused || remaining === 0 || done);
  const pauseButton = $("stepPause");
  pauseButton.hidden = !started || done || prefs.hideTimer || (remaining <= 0 && !paused);
  pauseButton.textContent = paused ? "Reprendre" : "Pause";
  pauseButton.setAttribute("aria-label", paused ? "Reprendre le minuteur" : "Mettre le minuteur en pause");
  $("stepBar").style.setProperty("--step-progress", done || !current ? "0%" : `${(remaining / current.seconds) * 100}%`);
  const following = !done && STEPS[step + 1];
  $("routineNext").hidden = !following;
  $("nextStepName").textContent = following?.name || "";
  const focus = prefs.oneThing && started && !finished;
  $("stepNext").textContent = done ? "Revenir au début" : started ? "C’est fait" : "Démarrer";
  $("routineLede").textContent = express ? "Routine express · ne change pas la routine habituelle."
    : `Une étape à la fois. ${routineMinutes(STEPS)} minutes jusqu’au départ.`;
  $("stepRestart").disabled = done || !started;

  $("stepsList").innerHTML = STEPS.map((s, i) => {
    const state = done || i < step ? "done" : i === step && started ? "current" : "next";
    return `<li data-state="${state}"><span class="step-dot" aria-hidden="true">${state === "done" ? "✓" : i + 1}</span><span>${escapeHTML(s.name)}</span><span class="step-dur">${Math.round(s.seconds / 60)} min</span></li>`;
  }).join("");

  $("phone").dataset.focus = focus ? "on" : "off";
  renderGauge(wallClock());
}

function renderGauge(now) {
  const left = finished ? 0 : routineRemaining(step, remaining, STEPS);
  const minutes = Math.ceil(left / 60);
  const level = timeLevel(minutes);
  const total = routineMinutes(STEPS) * 60;

  $("gaugeCard").dataset.level = level.key;
  $("lvlWord").textContent = level.word;
  $("gaugeLeft").textContent = `${minutes} min`;
  $("gaugeFill").style.height = `${Math.max(0, Math.min(100, (left / total) * 100))}%`;
  $("gaugeDep").textContent = `Départ à ${formatClock(new Date(now.getTime() + left * 1000))}`;
  $("gauge").setAttribute(
    "aria-label",
    `Temps restant avant le départ : ${minutes} minutes, ${level.word}`,
  );
}

function pulse() {
  const card = $("stepCard");
  card.classList.remove("is-validated");
  void card.offsetWidth;
  card.classList.add("is-validated");
  navigator.vibrate?.(20);
}

function runStepTimer() {
  paused = false;
  running = remaining > 0;
  stepDeadline = performance.now() + remaining * 1000;
}

$("stepPause").addEventListener("click", () => {
  if (!started || finished) return;
  if (paused) {
    runStepTimer();
    announce("Minuteur repris.");
  } else if (running) {
    remaining = secondsUntil(stepDeadline, performance.now());
    running = false;
    paused = remaining > 0;
    shutUp();
    if (paused) announce("Minuteur en pause.");
  }
  renderRoutine();
});

function startRoutine(mode = express) {
  express = mode;
  STEPS = sessionSteps(activeProfile().steps, express);
  finished = false;
  started = true;
  step = 0;
  remaining = STEPS[0].seconds;
  runStepTimer();
  renderRoutine();
  renderAlarm(new Date());
  speak(stepStartText(0));
  announce(stepStartText(0));
}

$("startExpress").addEventListener("click", () => {
  if (!started || finished || window.confirm("Remplacer la session en cours par la routine express ?")) startRoutine(true);
});
$("routineFocus").addEventListener("click", () => {
  prefs.oneThing = !prefs.oneThing;
  savePrefs();
  applyPrefs();
  renderRoutine();
  if (prefs.oneThing && started && !finished) $("stepNext").focus();
});

$("stepNext").addEventListener("click", () => {
  if (finished) {
    resetRoutine();
  } else if (!started) {
    startRoutine();
    return;
  } else if (step < STEPS.length - 1) {
    const ended = step;
    if (!express) awardStar(ended);
    step += 1;
    remaining = STEPS[step].seconds;
    runStepTimer();
    pulse();
    speak(`${stepEndText(ended)} ${stepStartText(step)}`);
    announce(stepStartText(step));
  } else {
    if (!express) awardStar(step);
    finished = true;
    running = false;
    paused = false;
    if (!prefs.oneThing && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) celebrate(18);
    speak(`${stepEndText(step)} Routine terminée. Bonne journée.`);
    announce("Routine terminée. Bonne journée.");
  }
  renderRoutine();
  renderAlarm(new Date());
});

$("stepReset").addEventListener("click", () => {
  resetRoutine();
  shutUp();
  renderRoutine();
  renderAlarm(new Date());
});

/* Remet le chrono de l'étape en cours à son départ, sans revenir à l'étape 1. */
$("stepRestart").addEventListener("click", () => {
  if (finished || !started || !STEPS[step]) return;
  remaining = STEPS[step].seconds;
  runStepTimer();
  shutUp();
  renderRoutine();
  renderAlarm(new Date());
  announce(`Étape ${step + 1} remise à zéro : ${formatMinutes(remaining)}.`);
});

/* ---------- sonnerie : maintien 1,5 s ---------- */
let holdTimer = null;
let dawnTimer = null;
let dawnStart = 0;

function updateDawn() {
  const seconds = (Date.now() - dawnStart) / 1000;
  $("ring").style.setProperty("--aube", dawnAt(seconds));
}

function openRing() {
  $("ringTime").textContent = formatClock(wallClock());
  $("ring").hidden = false;
  $("phone").inert = true;
  document.documentElement.classList.add("is-ringing");
  dawnStart = Date.now();
  updateDawn();
  clearInterval(dawnTimer);
  dawnTimer = setInterval(updateDawn, 1000);
  holdReset();
  startRing();
  $("hold").focus({ preventScroll: true });
}

/* Dans l'APK, le son est tenu par RingService jusqu'à l'acquittement : la page
   ne joue pas sa propre sonnerie, sinon deux sons se superposeraient et
   l'application balayée emporterait le seul qui reste. */
function nativeAlarmOwnsSound() {
  return Boolean(window.AndroidBridge?.nativeAlarm?.());
}

function startRing() {
  clearTimeout(loopTimer);
  if (nativeAlarmOwnsSound()) return;
  const audio = ensureAudio();
  if (!audio) return;
  audio
    .resume()
    .then(() => {
      if (!master) return;
      const t = audio.currentTime;
      master.gain.cancelScheduledValues(t);
      master.gain.setValueAtTime(0.0001, t);
      master.gain.exponentialRampToValueAtTime(alarm.rise ? 0.1 : 0.4, t + 0.8);
      if (alarm.rise) master.gain.exponentialRampToValueAtTime(0.45, t + 90);
      loopSound();
    })
    .catch(() => {});
  navigator.vibrate?.([220, 320, 220]);
}

function stopRing() {
  clearTimeout(loopTimer);
  loopTimer = null;
  if (ctx && master) {
    const t = ctx.currentTime;
    master.gain.cancelScheduledValues(t);
    master.gain.setValueAtTime(Math.max(0.0001, master.gain.value), t);
    master.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
  }
  navigator.vibrate?.(0);
  window.AndroidBridge?.ringDone?.();
}

function holdReset() {
  clearTimeout(holdTimer);
  holdTimer = null;
  $("hold").classList.remove("is-holding");
  $("holdFill").style.transition = "stroke-dashoffset 300ms ease-out";
  $("holdFill").style.strokeDashoffset = `${RING}`;
}

function holdStart() {
  if (holdTimer || $("ring").hidden) return;
  $("hold").classList.add("is-holding");
  $("holdFill").style.transition = `stroke-dashoffset ${HOLD_MS}ms linear`;
  $("holdFill").style.strokeDashoffset = "0";
  navigator.vibrate?.(15);
  if (!nativeAlarmOwnsSound() && (!ctx || ctx.state !== "running")) {
    armAudio();
    setTimeout(() => {
      if (ctx?.state === "running" && !loopTimer) loopSound();
    }, 120);
  }
  holdTimer = setTimeout(holdDone, HOLD_MS);
}

function holdCancel() {
  if (!holdTimer) return;
  holdReset();
}

function holdDone() {
  holdTimer = null;
  stopRing();
  navigator.vibrate?.(40);
  clearInterval(dawnTimer);
  $("ring").hidden = true;
  $("standTime").textContent = formatClock(wallClock());
  $("stand").hidden = false;
  $("imUp").focus({ preventScroll: true });
}

$("hold").addEventListener("pointerdown", (event) => {
  event.preventDefault();
  holdStart();
});
["pointerup", "pointercancel", "pointerleave"].forEach((type) => {
  $("hold").addEventListener(type, holdCancel);
});
$("hold").addEventListener("contextmenu", (event) => event.preventDefault());
$("hold").addEventListener("click", (event) => event.preventDefault());
$("hold").addEventListener("keydown", (event) => {
  if (event.repeat) return;
  if (event.key === " " || event.key === "Enter") {
    event.preventDefault();
    holdStart();
  }
});
$("hold").addEventListener("keyup", (event) => {
  if (event.key === " " || event.key === "Enter") {
    event.preventDefault();
    holdCancel();
  }
});

$("imUp").addEventListener("click", () => {
  $("stand").hidden = true;
  $("phone").inert = false;
  document.documentElement.classList.remove("is-ringing");
  showTab("routine");
  startRoutine();
});

$("tryNow").addEventListener("click", openRing);

/* ---------- profils, routine et objectif ---------- */
function resetRoutine() {
  express = false;
  STEPS = activeProfile().steps;
  step = 0;
  remaining = STEPS[0].seconds;
  started = false;
  running = false;
  paused = false;
  stepDeadline = 0;
  finished = false;
}

function renderProfile() {
  const profile = activeProfile();
  $("profileSelect").innerHTML = profiles.list
    .map((p) => `<option value="${escapeHTML(p.id)}">${escapeHTML(p.name)}</option>`)
    .join("");
  $("profileSelect").value = profile.id;
  $("profileName").value = profile.name;
  $("profileDelete").disabled = profiles.list.length <= 1;
  $("stepEdit").innerHTML = profile.steps
    .map(
      (s, i) => `<li class="step-edit-row">
        <input type="text" class="step-name-input" data-i="${i}" value="${escapeHTML(s.name)}" maxlength="40" aria-label="Nom de l'étape ${i + 1}" />
        <input type="number" class="step-min-input" data-i="${i}" value="${Math.max(1, Math.round(s.seconds / 60))}" min="1" max="60" inputmode="numeric" aria-label="Durée de l'étape ${i + 1} en minutes" />
        <button class="icon-btn" data-remove="${i}" aria-label="Supprimer l'étape ${i + 1}"${profile.steps.length <= 1 ? " disabled" : ""}>✕</button>
      </li>`,
    )
    .join("");
  $("routineLede").textContent = `Une étape à la fois. ${routineMinutes(STEPS)} minutes jusqu'au départ.`;
}

$("profileSelect").addEventListener("change", (event) => {
  profiles.active = event.target.value;
  saveProfiles();
  STEPS = activeProfile().steps;
  resetRoutine();
  renderProfile();
  renderRoutine();
  renderStars();
  renderAlarm(new Date());
  announce(`Profil ${activeProfile().name}.`);
});

$("profileName").addEventListener("change", (event) => {
  activeProfile().name = event.target.value.trim() || "Profil";
  saveProfiles();
  renderProfile();
  renderAlarm(new Date());
});

$("profileAdd").addEventListener("click", () => {
  const profile = {
    ...defaultProfile(),
    id: `p${Date.now()}`,
    name: "Nouveau profil",
    goal: { label: "", stars: 20 },
  };
  profiles.list.push(profile);
  profiles.active = profile.id;
  saveProfiles();
  STEPS = profile.steps;
  resetRoutine();
  renderProfile();
  renderRoutine();
  renderStars();
  renderAlarm(new Date());
  announce("Nouveau profil créé.");
});

$("profileDelete").addEventListener("click", () => {
  if (profiles.list.length <= 1) return;
  if (!window.confirm(`Supprimer le profil ${activeProfile().name} et ses étoiles ?`)) return;
  const id = profiles.active;
  profiles.list = profiles.list.filter((p) => p.id !== id);
  profiles.active = profiles.list[0].id;
  delete stars[id];
  saveProfiles();
  saveStars();
  STEPS = activeProfile().steps;
  resetRoutine();
  renderProfile();
  renderRoutine();
  renderStars();
  renderAlarm(new Date());
  announce("Profil supprimé.");
});

$("stepEdit").addEventListener("change", (event) => {
  const target = event.target;
  const index = Number(target.dataset.i);
  if (!Number.isInteger(index)) return;
  const s = activeProfile().steps[index];
  if (!s) return;
  if (target.classList.contains("step-name-input")) {
    s.name = target.value.trim() || "Étape";
  } else if (target.classList.contains("step-min-input")) {
    const minutes = Math.max(1, Math.min(60, Math.round(Number(target.value) || 5)));
    s.seconds = minutes * 60;
    target.value = String(minutes);
  } else {
    return;
  }
  saveProfiles();
  STEPS = activeProfile().steps;
  resetRoutine();
  renderProfile();
  renderRoutine();
  renderAlarm(new Date());
});

$("stepEdit").addEventListener("click", (event) => {
  const button = event.target.closest("[data-remove]");
  if (!button) return;
  const steps = activeProfile().steps;
  if (steps.length <= 1) return;
  steps.splice(Number(button.dataset.remove), 1);
  saveProfiles();
  STEPS = steps;
  resetRoutine();
  renderProfile();
  renderRoutine();
  renderAlarm(new Date());
});

$("stepAdd").addEventListener("click", () => {
  activeProfile().steps.push({ name: "Nouvelle étape", note: "", seconds: 300 });
  saveProfiles();
  STEPS = activeProfile().steps;
  resetRoutine();
  renderProfile();
  renderRoutine();
  renderAlarm(new Date());
});

$("eveningList").addEventListener("click", (event) => {
  const button = event.target.closest("[data-evening]");
  if (!button || button.disabled) return;
  const index = Number(button.dataset.evening);
  awardStar(100 + index);
  speak(`${EVENING[index].name} : c'est noté.`);
});

$("goalEdit").addEventListener("click", () => {
  const form = $("goalForm");
  form.hidden = !form.hidden;
  if (form.hidden) return;
  const goal = activeProfile().goal;
  $("goalName").value = goal.label;
  $("goalStars").value = String(goal.stars);
  $("goalName").focus();
});

$("goalSave").addEventListener("click", () => {
  const label = $("goalName").value.trim();
  const target = Math.max(1, Math.min(99, Math.round(Number($("goalStars").value) || 20)));
  activeProfile().goal = { label, stars: target };
  saveProfiles();
  $("goalForm").hidden = true;
  renderStars();
  announce("Objectif enregistré.");
});

/* ---------- confort ---------- */
function applyPrefs() {
  const text = ["normal", "grand", "max"].includes(prefs.text) ? prefs.text : "normal";
  prefs.text = text;
  $("phone").dataset.text = text;
  $("phone").dataset.contrast = String(Boolean(prefs.contrast));
  $("phone").dataset.hideTimer = String(Boolean(prefs.hideTimer));
  $("hideRoutineTimer").setAttribute("aria-checked", String(Boolean(prefs.hideTimer)));
  $("textSize").value = text;
  $("routineFocus").setAttribute("aria-pressed", String(Boolean(prefs.oneThing)));
  $("oneThing").setAttribute("aria-checked", String(Boolean(prefs.oneThing)));
  $("contrast").setAttribute("aria-checked", String(Boolean(prefs.contrast)));
}

$("hideRoutineTimer").addEventListener("click", () => {
  prefs.hideTimer = !prefs.hideTimer;
  savePrefs();
  applyPrefs();
  renderRoutine();
});
$("textSize").addEventListener("change", (event) => {
  prefs.text = event.target.value;
  savePrefs();
  applyPrefs();
});

$("oneThing").addEventListener("click", () => {
  prefs.oneThing = !prefs.oneThing;
  savePrefs();
  applyPrefs();
  renderRoutine();
});

$("contrast").addEventListener("click", () => {
  prefs.contrast = !prefs.contrast;
  savePrefs();
  applyPrefs();
});

/* ---------- santé du réveil ---------- */
const HEALTH_ROWS = [
  { key: "notifications", label: "Notifications", setting: "notifications", hint: "Sans elles, aucune alerte visible." },
  { key: "exact", label: "Alarme exacte", setting: "exact", hint: "Sans elle, Android peut retarder la sonnerie." },
  { key: "fullScreen", label: "Plein écran", setting: "fullscreen", hint: "L'écran de réveil par-dessus le verrouillage." },
  { key: "battery", label: "Batterie", setting: "battery", hint: "Sans optimisation, le réveil tient mieux." },
];

function refreshHealth() {
  const bridge = window.AndroidBridge;
  if (!bridge?.health) {
    $("healthList").innerHTML =
      '<p class="note">Les contrôles sont disponibles dans l’application Android. Ici, le réveil est simulé par la page.</p>';
    $("healthTest").disabled = true;
    $("healthLog").innerHTML = '<li class="note">Journal disponible dans l’APK.</li>';
    return;
  }
  let data = null;
  try {
    data = JSON.parse(bridge.health() || "null");
  } catch {
    data = null;
  }
  if (!data) {
    $("healthList").innerHTML = '<p class="note">Contrôle impossible.</p>';
    return;
  }
  const rows = HEALTH_ROWS.map((row) => {
    const ok = Boolean(data[row.key]);
    return `<div class="health-row" data-ok="${ok}">
      <div><p>${row.label}</p><p class="value">${ok ? "OK" : row.hint}</p></div>
      <button class="btn btn--ghost btn--sm" data-setting="${row.setting}">${ok ? "Réglage" : "Corriger"}</button>
    </div>`;
  });
  const volume = Number(data.volume);
  const max = Number(data.volumeMax);
  const soundOk = volume > 0;
  const volumeText = volume >= 0 ? `${volume} / ${max}` : "Inconnu";
  rows.push(`<div class="health-row" data-ok="${soundOk}">
    <div><p>Volume du réveil</p><p class="value">${soundOk ? volumeText : "À zéro : le réveil serait muet"}</p></div>
    <button class="btn btn--ghost btn--sm" data-setting="sound">Régler</button>
  </div>`);
  $("healthList").innerHTML = rows.join("");
  if (data.version) $("appVersion").textContent = data.version;
  renderLog(data.log);
}

function renderLog(events) {
  if (!Array.isArray(events) || !events.length) {
    $("healthLog").innerHTML = '<li class="note">Aucun événement enregistré.</li>';
    return;
  }
  const labels = {
    ARM: "programmé",
    DISARM: "annulé",
    FIRE: "déclenché",
    ACK: "acquitté",
    MISSED: "manqué",
    TEST: "test programmé",
    TEST_FIRE: "test déclenché",
    INEXACT: "approximatif",
    TIMEOUT: "sans réponse",
  };
  $("healthLog").innerHTML = events
    .slice()
    .reverse()
    .map((event) => {
      const when = new Date(Number(event.at) || Date.now());
      const time = `${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(2, "0")}`;
      const detail = event.detail ? ` · ${escapeHTML(event.detail)}` : "";
      return `<li><time>${time}</time><span>${labels[event.type] || escapeHTML(event.type)}${detail}</span></li>`;
    })
    .join("");
}

$("healthList").addEventListener("click", (event) => {
  const button = event.target.closest("[data-setting]");
  if (!button) return;
  try {
    window.AndroidBridge?.openSetting?.(button.dataset.setting);
  } catch {
    // Aucun réglage système à ouvrir ici.
  }
});

$("healthRefresh").addEventListener("click", refreshHealth);

$("healthTest").addEventListener("click", () => {
  const bridge = window.AndroidBridge;
  let result = null;
  try {
    if (bridge) result = JSON.parse(bridge.testAlarm()) || { status: "failed" };
  } catch {
    result = { status: "failed" };
  }
  $("healthNote").textContent = alarmTestMessage(result, zoneOf());
  refreshHealth();
});

/* ---------- sauvegarde, restauration, impression ---------- */
function backupText() {
  return JSON.stringify(
    {
      app: "matinbulle",
      version: APP_VERSION,
      exportedAt: new Date().toISOString(),
      alarm,
      profiles,
      stars,
      prefs,
    },
    null,
    2,
  );
}

$("exportData").addEventListener("click", () => {
  const text = backupText();
  const bridge = window.AndroidBridge;
  if (bridge?.saveBackup) {
    $("dataNote").textContent = "Choisis où enregistrer le fichier.";
    bridge.saveBackup(text);
    return;
  }
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "matinbulle-sauvegarde.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  $("dataNote").textContent = "Sauvegarde téléchargée.";
});

const restoreKeys = {alarm: KEY, profiles: PROFILES_KEY, stars: STARS_KEY, prefs: PREFS_KEY};

function applyBackup(text) {
  let snapshot;
  try {
    snapshot = validateBackup(text, SOUNDS.map(sound => sound.id));
  } catch {
    $("dataNote").textContent = "Sauvegarde illisible ou incompatible : rien n’a été modifié.";
    return;
  }
  try {
    restoreBackup(localStorage, restoreKeys, snapshot);
  } catch {
    $("dataNote").textContent = "Impossible d’écrire la sauvegarde. Vérifie l’espace disponible.";
    return;
  }
  $("dataNote").textContent = "Sauvegarde restaurée.";
  location.reload();
}

window.matinbulleBackupStatus = (message) => { $("dataNote").textContent = message; };
window.matinbulleRestoreBackup = applyBackup;
$("openBackup").hidden = !window.AndroidBridge?.openBackup;
$("openBackup").addEventListener("click", () => window.AndroidBridge?.openBackup?.());
$("importBtn").addEventListener("click", () => {
  if (window.confirm("Remplacer les réglages, profils et étoiles par cette sauvegarde ?")) {
    applyBackup($("importData").value);
  }
});

function renderPrintSheet() {
  const today = wallClock();
  const map = starMap();
  let total = 0;
  const rows = [];
  for (let i = 29; i >= 0; i--) {
    const day = new Date(today);
    day.setDate(today.getDate() - i);
    const list = map[dayStamp(day)];
    const count = Array.isArray(list) ? list.length : 0;
    total += count;
    rows.push(
      `<tr><td>${longDay.format(day)}</td><td class="num">${count}</td><td class="num">${euros(count)}</td></tr>`,
    );
  }
  const goal = activeProfile().goal;
  $("printSheet").innerHTML = `
    <h1>Matinbulle — ${escapeHTML(activeProfile().name)}</h1>
    <p>30 derniers jours · ${total} étoiles · ${euros(total)}</p>
    <p>Objectif : ${escapeHTML(goal.label || "à définir")} (${goal.stars} étoiles)</p>
    <table>
      <thead><tr><th>Jour</th><th class="num">Étoiles</th><th class="num">Valeur</th></tr></thead>
      <tbody>${rows.join("")}</tbody>
    </table>
    <p>Fait avec ♥ pour nono</p>`;
}

$("printData").addEventListener("click", () => {
  renderPrintSheet();
  try {
    if (window.AndroidBridge?.printPage) window.AndroidBridge.printPage();
    else window.print();
  } catch {
    $("dataNote").textContent = "Impression indisponible ici.";
  }
});

/* ---------- version et mise à jour ---------- */
function newerThan(tag) {
  const parse = (v) => String(v).replace(/^v/, "").split(".").map((n) => Number(n) || 0);
  const next = parse(tag);
  const mine = parse(APP_VERSION);
  for (let i = 0; i < 3; i++) {
    if ((next[i] || 0) > (mine[i] || 0)) return true;
    if ((next[i] || 0) < (mine[i] || 0)) return false;
  }
  return false;
}

if (window.AndroidBridge?.openReleases) $("checkUpdate").textContent = "Voir les versions sur GitHub";
$("checkUpdate").addEventListener("click", async () => {
  if (window.AndroidBridge?.openReleases) {
    $("updateNote").textContent = "GitHub s’ouvre dans le navigateur.";
    window.AndroidBridge.openReleases();
    return;
  }
  $("updateNote").textContent = "Recherche de la dernière version…";
  try {
    const response = await fetch("https://api.github.com/repos/RABI46/matinbulle/releases/latest", {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!response.ok) throw new Error("réseau");
    const release = await response.json();
    if (newerThan(release.tag_name)) {
      $("updateNote").textContent = `Nouvelle version ${release.tag_name} disponible. `;
      const link = document.createElement("button");
      link.className = "btn btn--ghost btn--sm";
      link.textContent = "Télécharger";
      link.addEventListener("click", () => {
        window.open("https://github.com/RABI46/matinbulle/releases/latest", "_blank", "noopener");
      });
      $("updateNote").append(link);
    } else {
      $("updateNote").textContent = `Matinbulle ${APP_VERSION} est à jour.`;
    }
  } catch {
    $("updateNote").textContent = "Vérification impossible (hors ligne ou réseau bloqué).";
  }
});

/* ---------- widgets Android ---------- */
let lastWidget = "";
function pushWidget() {
  const bridge = window.AndroidBridge;
  if (!bridge?.widget) return;
  const next = alarmPlan(alarm, zoneOf(), exception).next;
  const data = JSON.stringify({
    time: next?.time ?? alarm.time,
    meta: next ? (next.kind === "once" ? "Réveil exceptionnel" : daysLabel(alarm.days)) : "Aucune sonnerie programmée",
    stars: todayIndexes().length,
    steps: STEPS.slice(0, 4).map((s, i) => `${i + 1}. ${s.name}`),
  });
  if (data === lastWidget) return;
  lastWidget = data;
  try {
    bridge.widget(data);
  } catch {
    // Un widget absent ne doit rien casser.
  }
}

/* ---------- horloge ---------- */
const todayFmt = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long" });
const GRACE = 10 * 60_000;

function dueNow(now) {
  if (!alarm.enabled) return null;
  // Un réveil manqué pendant que la page dormait sonne encore, avec du retard.
  const next = alarmPlan(alarm, zoneOf(), exception, new Date(now.getTime() - GRACE)).next;
  return next && next.at.getTime() <= now.getTime() ? next : null;
}

function tick() {
  const now = new Date();
  const wall = wallClock(now);
  const todayLabel = todayFmt.format(wall);
  if ($("today").textContent !== todayLabel) $("today").textContent = todayLabel;
  if (dayStamp(wall) !== shownDay) renderStars();
  renderAlarm(now);
  if (running) {
    const updated = secondsUntil(stepDeadline, performance.now());
    if (updated !== remaining) {
      remaining = updated;
      // On ne valide rien automatiquement et on ne fait aucun bruit à zéro.
      if (remaining === 0) running = false;
      renderRoutine();
    }
  }
  if ($("ring").hidden && !window.AndroidBridge?.nativeAlarm?.()) {
    const due = dueNow(now);
    if (due && due.at.toISOString() !== lastFired) {
      lastFired = due.at.toISOString();
      openRing();
    }
  }
}

// Déclenchée par l'alarme système (bridge) ou par le retour de veille de la page.
const ringIfIdle = () => {
  if ($("ring").hidden) openRing();
};
window.matinbulleRing = ringIfIdle;
document.addEventListener("matinbulle:ring", ringIfIdle);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) tick();
});

/* ---------- retour tactile : tous les boutons ---------- */
function tap(button) {
  if (!button || button.classList.contains("hold")) return;
  button.classList.remove("is-tapped");
  void button.offsetWidth;
  button.classList.add("is-tapped");
}
document.addEventListener("pointerdown", (event) => {
  const button = event.target.closest?.("button");
  if (button) tap(button);
});
// Activation au clavier : pas de pointerdown, mais un click sans coordonnées.
document.addEventListener("click", (event) => {
  if (event.detail !== 0) return;
  const button = event.target.closest?.("button");
  if (button) tap(button);
});
document.addEventListener("animationend", (event) => {
  if (event.animationName === "tap-pop") event.target.classList.remove("is-tapped");
});

applyPrefs();
renderProfile();
renderDays();
renderSounds();
renderRoutine();
renderStars();
renderEvening();
$("appVersion").textContent = APP_VERSION;
refreshHealth();
tick();
setInterval(tick, 1000);
