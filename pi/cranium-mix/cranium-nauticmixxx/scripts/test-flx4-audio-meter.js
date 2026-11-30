#!/usr/bin/env node
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const messages=[];const c=vm.createContext({midi:{sendShortMsg:(...args)=>messages.push(args)},
 engine:{setValue:()=>assert.fail('Metering must not alter audio gain'),setParameter:()=>assert.fail('Metering must not alter audio gain')}});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../controllers/Pioneer_DDJ_FLX4_RX3/Pioneer-DDJ-FLX4-script.js'),'utf8'),c);
const update=c.PioneerDDJFLX4.peakMeterUpdate;
for(const [group,status] of [['[Channel1]',0xb0],['[Channel2]',0xb1]]){
 let previous=-1;
 const bands=new Set();
 for(let step=-9000;step<=1200;++step){
  const db=step/100;
  update(10**(db/20),group);const [s,cc,level]=messages.at(-1);
  assert.equal(s,status);assert.equal(cc,2);assert(level>=previous);assert(Number.isInteger(level));
  if(db<6)assert(level<=118);else assert.equal(level,127);previous=level;
  if(level>=38&&level<=64)bands.add('green1');
  if(level>=65&&level<=86)bands.add('green2');
  if(level>=87&&level<=100)bands.add('orange1');
  if(level>=101&&level<=118)bands.add('orange2');
  if(level>=119)bands.add('red');
 }
 assert.equal(bands.size,5,'Every physical LED stage, including upper orange, is used');
 for(const db of [-.2,0,.2,3,5.99]){
  update(10**(db/20),group);assert(messages.at(-1)[2]<119,'Normal full-scale peaks and modest boosts must not show red');
 }
 update(1,group);assert.equal(messages.at(-1)[2],101,'Full-scale source peak is upper orange');
 update(10**(6/20),group);assert.equal(messages.at(-1)[2],127,'Red remains an excessive channel-level warning');
 for(const peak of [0,-1,NaN,Infinity]){update(peak,group);assert.equal(messages.at(-1)[2],0);}
}
const count=messages.length;update(1,'[Sampler1]');assert.equal(messages.length,count);
console.log('PASS: calibrated FLX4 channel LEDs, complete green/orange/red ladder, +6 dB warning and zero audio-gain writes');
