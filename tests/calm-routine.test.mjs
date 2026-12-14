import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as routine from "../flexible.mjs";
const read = f => readFileSync(new URL("../" + f, import.meta.url),"utf8");

test("le temps restant suit une horloge et ne devient jamais négatif", () => {
  assert.equal(routine.secondsUntil(31000,1001),30);
  assert.equal(routine.secondsUntil(31000,30500),1);
  assert.equal(routine.secondsUntil(31000,41000),0);
});
test("la fin du temps est un repère non bloquant et la pause reste visible", () => {
  assert.equal(routine.stepClockLabel({remaining:0,paused:false,finished:false}),"Continue à ton rythme");
  assert.equal(routine.stepClockLabel({remaining:12,paused:true,finished:false}),"En pause");
  assert.equal(routine.stepClockLabel({remaining:90,paused:false,finished:false}),"2 min");
  assert.equal(routine.stepClockLabel({remaining:0,paused:false,finished:true}),"Bien joué !");
  assert.match(read("app.js"), /stepPause.*addEventListener/);
  assert.doesNotMatch(read("app.js"), /if \(remaining === 0\)[^}]*vibrate/);
});
test("le mode concentré donne toujours la consigne et permet de masquer le temps", () => {
  const html = read("index.html");
  assert.match(html, /routine-step-body[^]*?id="stepNote"[^]*?id="stepTimer"/);
  assert.match(html, /id="hideRoutineTimer"/);
  assert.doesNotMatch(read("styles.css"), /data-focus="on"[^{}]*\.step-note[^{}]*\{\s*display:\s*none/);
});
