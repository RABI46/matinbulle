export const BACKUP_LIMIT = 256 * 1024;

export function alarmTestMessage(result, zone) {
  if (!result) return "Test disponible uniquement dans l’application Android.";
  if (!["exact", "approximate"].includes(result.status) || !Number.isSafeInteger(result.at) || result.at <= 0) {
    return "Le test n’a pas été programmé. Vérifie les réglages du réveil.";
  }
  const time = new Intl.DateTimeFormat("fr-FR", {
    hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: zone,
  }).format(result.at);
  return result.status === "exact" ? `Test programmé à ${time}. Ton réveil habituel ne change pas.`
    : `Horaire approximatif : test demandé pour ${time}. Android peut le retarder.`;
}

const record = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const string = (x, max) => typeof x === "string" && x.length <= max;
const integer = (x, min, max) => Number.isInteger(x) && x >= min && x <= max;
const named = (x) => typeof x === "string" && /^[a-zA-Z0-9_-]{1,60}$/.test(x)
  && !Object.prototype.hasOwnProperty.call(Object.prototype, x) && x !== "prototype";
const days = ["lun","mar","mer","jeu","ven","sam","dim"];
const keys = ["alarm", "profiles", "stars", "prefs"];

export function validateBackup(text, soundIds) {
  if (!string(text, BACKUP_LIMIT) || new TextEncoder().encode(text).length > BACKUP_LIMIT) throw Error("Taille");
  const x = JSON.parse(text);
  if (!record(x) || x.app !== "matinbulle" || !/^1\.\d+\.\d+$/.test(x.version ?? "")) throw Error("Version");
  const { alarm, profiles, stars, prefs } = x;
  if (!record(alarm) || typeof alarm.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(alarm.time)
      || !Array.isArray(alarm.days) || alarm.days.length > 7 || !alarm.days.every(d => days.includes(d))
      || ![alarm.enabled, alarm.rise, alarm.voice].every(v => typeof v === "boolean")
      || !string(alarm.tz, 100) || !named(alarm.sound) || (soundIds && !soundIds.includes(alarm.sound))) throw Error("Réveil");
  if (alarm.tz) new Intl.DateTimeFormat("fr-FR", {timeZone:alarm.tz});
  if (!record(profiles) || !Array.isArray(profiles.list) || !profiles.list.length || profiles.list.length > 100) throw Error("Profils");
  const ids = new Set();
  for (const p of profiles.list) {
    if (!record(p) || !named(p.id) || ids.has(p.id) || !string(p.name, 240) || !Array.isArray(p.steps) || !p.steps.length
        || p.steps.length > 100 || !p.steps.every(s => record(s) && string(s.name, 240) && string(s.note, 1000) && integer(s.seconds,60,3600))
        || !record(p.goal) || !string(p.goal.label, 240) || !integer(p.goal.stars,1,100000)) throw Error("Profil");
    ids.add(p.id);
  }
  if (!ids.has(profiles.active)) throw Error("Profil actif");
  if (!record(stars)) throw Error("Étoiles");
  for (const [id,map] of Object.entries(stars)) {
    if (!named(id) || !record(map) || !Object.entries(map).every(([day,list]) =>
      /^\d{4}-\d{2}-\d{2}$/.test(day) && Array.isArray(list) && list.length <= 100 && list.every(i => integer(i,0,99)))) throw Error("Étoiles");
  }
  if (!record(prefs) || !["normal","grand","max"].includes(prefs.text) || typeof prefs.oneThing !== "boolean" || typeof prefs.contrast !== "boolean"
      || (Object.prototype.hasOwnProperty.call(prefs,"hideTimer") && typeof prefs.hideTimer !== "boolean")) {
    throw Error("Préférences");
  }
  return {
    alarm: {time:alarm.time,days:alarm.days,enabled:alarm.enabled,rise:alarm.rise,sound:alarm.sound,tz:alarm.tz,voice:alarm.voice},
    profiles: {active:profiles.active,list:profiles.list.map(p => ({id:p.id,name:p.name,
      steps:p.steps.map(s => ({name:s.name,note:s.note,seconds:s.seconds})),goal:{label:p.goal.label,stars:p.goal.stars}}))},
    stars, prefs:{text:prefs.text,oneThing:prefs.oneThing,contrast:prefs.contrast,
      ...(typeof prefs.hideTimer === "boolean" ? {hideTimer:prefs.hideTimer} : {})},
  };
}

export function restoreBackup(storage, storageKeys, snapshot) {
  const previous = keys.map(k => storage.getItem(storageKeys[k]));
  let written = 0;
  try {
    for (const k of keys) {
      storage.setItem(storageKeys[k], JSON.stringify(snapshot[k]));
      written++;
    }
  } catch (error) {
    // Les écritures ont lieu dans le même tour JS. Libérer d’abord la place prise.
    keys.slice(0,written).forEach(k => storage.removeItem(storageKeys[k]));
    keys.slice(0,written).forEach((k,i) => {
      if (previous[i] !== null) storage.setItem(storageKeys[k], previous[i]);
    });
    throw error;
  }
}
