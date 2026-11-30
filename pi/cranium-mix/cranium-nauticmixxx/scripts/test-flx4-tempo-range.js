#!/usr/bin/env node
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const values=new Map(),writes=[];
const engine={getValue:(g,k)=>values.get(g+':'+k)||0,setValue:(g,k,v)=>{values.set(g+':'+k,v);writes.push([g,k,v]);}};
const context=vm.createContext({engine});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../controllers/Pioneer_DDJ_FLX4_RX3/Pioneer-DDJ-FLX4-script.js'),'utf8'),context);
const m=context.PioneerDDJFLX4,press=m.cycleTempoRange;
assert.deepEqual(Array.from(m.tempoRanges),[.06,.10,1]);
for(const group of ['[Channel1]','[Channel2]']){
 const other=group==='[Channel1]'?'[Channel2]':'[Channel1]';values.set(other+':rateRange',.10);values.set(group+':rateRange',.06);
 for(let n=0;n<30;n++){
  const before=writes.length;
  press(0,0x60,127,0x90,group);
  assert.equal(values.get(group+':rateRange'),[.10,1,.06][n%3]);
  press(0,0x60,0,0x90,group);
  for(const release of [0,1,64,127])press(0,0x60,release,0x80,group);
  assert.equal(writes.length,before+1,'one change per press, no release changes');
  assert.equal(values.get(other+':rateRange'),.10,'other deck unchanged');
 }
 for(const legacy of [.16,.25,.5,0]){values.set(group+':rateRange',legacy);press(0,0x60,127,0x90,group);assert.equal(values.get(group+':rateRange'),.06);}
 values.set(group+':rateRange',.06000000001);press(0,0x60,127,0x90,group);assert.equal(values.get(group+':rateRange'),.10);
 m.highResMSB[group]={};let previous=Infinity;
 for(let raw=0;raw<=0x3fff;raw++){
  m.tempoSliderMSB(0,0,raw>>7,0xb0,group);m.tempoSliderLSB(0,0,raw&127,0xb0,group);
  const rate=values.get(group+':rate');assert(rate<=previous&&rate>=-1&&rate<=1);previous=rate;
  if(raw===0)assert.equal(rate,1);
  if(raw===0x2000)assert.equal(rate,0);
  if(raw===0x3fff)assert.equal(rate,-1);
 }
}
console.log('PASS: FLX4 6% / 10% / WIDE, isolated decks, 60 presses, releases, legacy recovery and all 32768 fader samples');
