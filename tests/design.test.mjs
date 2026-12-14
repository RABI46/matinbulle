import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");

test("routine Bleu de brume : les commandes existantes restent présentes une seule fois", () => {
  const html = read("index.html");
  for (const id of ["stepCard","stepIndex","stepName","stepTimer","nextStepName","routineNext","stepNext","startExpress",
    "routineFocus","stepReset","stepRestart","gaugeCard","tomorrowTime","exportData","openBackup"]) {
    assert.equal([...html.matchAll(new RegExp(`id="${id}"`,"g"))].length,1,id);
  }
  assert.ok(html.indexOf('id="stepNext"') < html.indexOf('id="gaugeCard"'));
  assert.match(html, /id="stepTimer" role="timer"/);
});

test("l’illustration de brume est locale et incluse dans l’APK", () => {
  assert.match(read("styles.css"), /url\("\.\/assets\/bleu-de-brume\.webp"\)/);
  assert.match(read("android/build.sh"), /\$ROOT\/assets\/bleu-de-brume\.webp/);
  const bytes = readFileSync(new URL("../assets/bleu-de-brume.webp", import.meta.url));
  assert.equal(bytes.subarray(8,12).toString(),"WEBP");
  assert.ok(bytes.length<16000);
});
