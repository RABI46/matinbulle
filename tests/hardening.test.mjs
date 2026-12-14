import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { alarmTestMessage, validateBackup, restoreBackup } from "../safety.mjs";

const data = () => ({
  app: "matinbulle", version: "1.2.1",
  alarm: {time:"07:15",days:["lun","mer"],enabled:true,rise:true,sound:"bulles",tz:"Europe/Paris",voice:true},
  profiles: {active:"test",list:[{id:"test",name:"Exemple",steps:[{name:"Préparer le sac",note:"",seconds:300}],goal:{label:"Sortie",stars:20}}]},
  stars: {test: {"2026-12-14":[0]}}, prefs:{text:"normal",oneThing:true,contrast:false}
});

test("distingue navigateur, erreur, heure exacte et approximative", () => {
  assert.match(alarmTestMessage(null), /uniquement/);
  assert.match(alarmTestMessage({status:"failed"}), /pas été programmé/);
  const at = Date.UTC(2026,11,14,7,30);
  assert.match(alarmTestMessage({status:"exact",at}, "Europe/Paris"), /08:30/);
  assert.match(alarmTestMessage({status:"approximate",at}, "Europe/Paris"), /approximatif/);
  assert.match(alarmTestMessage({status:"exact",at:0}), /pas été programmé/);
});

test("conserve un instantané 1.2.1 et refuse les données incomplètes ou incohérentes", () => {
  assert.deepEqual(validateBackup(JSON.stringify(data())).alarm, data().alarm);
  assert.throws(() => validateBackup("{}"));
  assert.throws(() => validateBackup(" ".repeat(260001)));
  let x = data(); x.alarm.time = "29:00";
  assert.throws(() => validateBackup(JSON.stringify(x)));
  x = data(); x.profiles.active = "absent";
  assert.throws(() => validateBackup(JSON.stringify(x)));
});

test("restaure les quatre blocs ou rétablit le stockage si l'écriture échoue", () => {
  const values = new Map([["a", "ancien réveil"],["p","anciens profils"]]);
  let fail = true;
  const storage = {
    getItem: k => values.get(k) ?? null, removeItem: k => values.delete(k),
    setItem(k,v) { if (k === "s" && fail) { fail=false; throw Error("quota"); } values.set(k,v); }
  };
  const keys = {alarm:"a", profiles:"p", stars:"s", prefs:"u"};
  assert.throws(() => restoreBackup(storage, keys, data()));
  assert.deepEqual([...values], [["a", "ancien réveil"],["p","anciens profils"]]);
  restoreBackup(storage, keys, data());
  assert.deepEqual(JSON.parse(values.get("s")), data().stars);
});

test("le pont Android reste sur l’origine existante et le build inclut la validation", () => {
  const native = readFileSync(new URL("../android/src/fr/matinbulle/app/MainActivity.java", import.meta.url), "utf8");
  const script = readFileSync(new URL("../android/build.sh", import.meta.url), "utf8");
  assert.match(native, /shouldOverrideUrlLoading/);
  assert.match(native, /matinbulle\.local/);
  assert.match(native, /ACTION_CREATE_DOCUMENT/);
  assert.match(native, /ACTION_OPEN_DOCUMENT/);
  assert.match(script, /safety\.mjs/);
});

test("une sauvegarde conserve le choix de masquer le minuteur", () => {
  const x = data();
  x.prefs.hideTimer = true;
  assert.equal(validateBackup(JSON.stringify(x)).prefs.hideTimer,true);
  x.prefs.hideTimer = false;
  assert.equal(validateBackup(JSON.stringify(x)).prefs.hideTimer,false);
  x.prefs.hideTimer = "oui";
  assert.throws(() => validateBackup(JSON.stringify(x)));
});
