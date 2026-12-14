import { test } from "node:test";
import assert from "node:assert/strict";
import * as plan from "../flexible.mjs";
const z = "Europe/Paris";
const at = (text) => new Date(text);
const weekdays = { enabled:true,time:"07:15",days:["lun","mar","mer","jeu","ven"] };

test("report ponctuel : remplace la date prévue, puis reprend le planning", () => {
  const change = {date:"2026-12-15", mode:"time", time:"08:30"};
  const result = plan.alarmPlan(weekdays, z, change, at("2026-12-14T20:00:00Z"));
  assert.equal(result.next.at.toISOString(), "2026-12-15T07:30:00.000Z");
  assert.equal(result.normalAfter.at.toISOString(), "2026-12-16T06:15:00.000Z");
  assert.equal(weekdays.time,"07:15");
  assert.equal(plan.alarmPlan(weekdays,z,change,at("2026-12-15T08:30:00Z")).next.kind,"regular");
});
test("pause et désactivation ne créent aucune sonnerie sur la date exclue", () => {
  const change = {date:"2026-12-15",mode:"skip"};
  assert.equal(plan.alarmPlan(weekdays,z,change,at("2026-12-14T20:00:00Z")).next.date,"2026-12-16");
  assert.equal(plan.alarmPlan({...weekdays,enabled:false},z,change,at("2026-12-14T20:00:00Z")).next,null);
  assert.equal(plan.alarmPlan({...weekdays,days:[]},z,null,at("2026-12-14T20:00:00Z")).next,null);
});
test("demain suit le fuseau choisi et le passage à l’heure d’été", () => {
  assert.equal(plan.tomorrowKey("Asia/Tokyo",at("2026-12-14T18:00:00Z")),"2026-12-16");
  const x = plan.alarmPlan({enabled:true,time:"09:00",days:["dim"]},z,
    {date:"2026-03-29",mode:"time",time:"02:30"},at("2026-03-28T20:00:00Z"));
  assert.equal(x.next.wallKey,"2026-03-29T03:30");
  assert.equal(x.next.at.toISOString(),"2026-03-29T01:30:00.000Z");
});
test("la routine express est indépendante du profil et les durées sont positives", () => {
  const regular = [{name:"Douche",seconds:400}];
  const quick = plan.sessionSteps(regular,true);
  assert.equal(quick.length, 3);
  assert.ok(quick.every(x=>x.seconds>0));
  quick[0].name="Changé";
  assert.notEqual(plan.sessionSteps(regular,true)[0].name,quick[0].name);
  assert.deepEqual(plan.sessionSteps(regular,false),regular);
});

test("si le réveil d’aujourd’hui n’a pas sonné, la file conserve les trois dates", () => {
  const change = {date:"2026-12-15",mode:"time",time:"08:30"};
  const result = plan.alarmPlan(weekdays,z,change,at("2026-12-14T05:00:00Z"));
  assert.deepEqual(result.queue.map(e=>[e.date,e.kind]), [
    ["2026-12-14","regular"], ["2026-12-15","once"], ["2026-12-16","regular"],
  ]);
});
