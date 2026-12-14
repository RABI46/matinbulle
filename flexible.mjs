import { DAYS, WEEK, formatMinutes, parseTime, zoneOffsetMinutes } from "./logic.js";

const DAY_MS = 86400000;
const weekdays = DAYS.map(x => x.key);
const formatters = new Map();
const times = new Map();

export function dateKey(zone, now) {
  if (!formatters.has(zone)) {
    formatters.set(zone, new Intl.DateTimeFormat("en-CA", {
      timeZone:zone, calendar:"gregory", numberingSystem:"latn", year:"numeric", month:"2-digit", day:"2-digit",
    }));
  }
  const p = Object.fromEntries(formatters.get(zone).formatToParts(now).map(({type,value}) => [type,value]));
  return `${p.year}-${p.month}-${p.day}`;
}

export const tomorrowKey = (zone, now = new Date()) =>
  new Date(Date.parse(dateKey(zone,now)) + DAY_MS).toISOString().slice(0,10);

function occurrence(date, time, zone, kind) {
  const match = parseTime(time);
  if (!match) return null;
  const normalized = `${String(match.hour).padStart(2,"0")}:${String(match.minute).padStart(2,"0")}`;
  const wall = Date.parse(`${date}T${normalized}:00Z`);
  const key = `${date}|${normalized}|${zone}`;
  if (!times.has(key)) {
    // Répétition d’automne : premier instant. Trou de printemps : avancer de la durée du saut.
    const offsets = [...new Set([-DAY_MS, 0, DAY_MS].map(d => zoneOffsetMinutes(zone,new Date(wall+d))))];
    const candidates = offsets.map(o => wall-o*60000)
      .map(ms => ({ms,local:ms+zoneOffsetMinutes(zone,new Date(ms))*60000}));
    const chosen = candidates.filter(x=>x.local>=wall).sort((a,b)=>a.local-b.local || a.ms-b.ms)[0];
    if (!chosen) return null;
    if (times.size >= 256) times.clear();
    times.set(key, chosen);
  }
  const {ms,local} = times.get(key);
  const wallKey = new Date(local).toISOString().slice(0,16);
  return {at:new Date(ms),time:wallKey.slice(11),date,wallKey,kind};
}

export function validException(x) {
  if (!x || typeof x.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(x.date)
      || !Number.isFinite(Date.parse(x.date)) || new Date(x.date).toISOString().slice(0,10) !== x.date) return null;
  if (x.mode === "skip") return {date:x.date, mode:"skip"};
  return x.mode === "time" && typeof x.time === "string" && parseTime(x.time)
    ? {date:x.date, mode:"time", time:x.time} : null;
}

export function alarmPlan(alarm, zone, exception, now = new Date()) {
  if (!alarm.enabled) return {next:null, normalAfter:null, queue:[]};
  const day = Date.parse(dateKey(zone, now));
  const once = validException(exception);
  const days = Array.isArray(alarm.days) ? alarm.days : WEEK;
  const queue = [];
  for (let i=0; i<=28 && queue.length<3; i++) {
    const date = new Date(day+i*DAY_MS);
    const key = date.toISOString().slice(0,10);
    const special = once?.date === key;
    if (special ? once.mode === "skip" : !days.includes(weekdays[(date.getUTCDay()+6)%7])) continue;
    const candidate = occurrence(key, special ? once.time : alarm.time, zone, special ? "once" : "regular");
    if (candidate && candidate.at >= now) queue.push(candidate);
  }
  return { next:queue[0] ?? null, normalAfter: queue[0]?.kind === "once" ? queue[1] ?? null : null, queue };
}

const QUICK = [
  {name:"S’habiller",note:"Prends les vêtements déjà prêts.",seconds:180},
  {name:"Prendre le sac",note:"Cartable, clés et gourde si besoin.",seconds:120},
  {name:"Partir",note:"Chaussures, manteau, puis direction la porte.",seconds:60},
];

export const sessionSteps = (regular, express) => express ? QUICK.map(s=>({...s})) : regular;

/** Le chrono reste indicatif : zéro n’affirme jamais que l’étape est terminée. */
export const secondsUntil = (deadline, now) => Math.max(0, Math.ceil((deadline - now) / 1000));
export function stepClockLabel({remaining, paused, finished}) {
  if (finished) return "Bien joué !";
  if (paused) return "En pause";
  return remaining > 0 ? formatMinutes(remaining) : "Continue à ton rythme";
}
