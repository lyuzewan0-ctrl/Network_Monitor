import test from 'node:test';
import assert from 'node:assert/strict';
import {selectInterface,confirmProbeInterface} from '../probe-interface.mjs';

test('physical default selection, ambiguity, manual override and loss of the chosen route', async () => {
  const wired={name:'以太网',guid:'wired',index:5,ipv4:true,cost:20};
  const wifi={name:'WLAN',guid:'wifi',index:3,ipv4:true,cost:30};
  const rows=[wifi,wired,{...wifi,ipv4:false,cost:5}];
  const initial=selectInterface(rows);
  assert.equal(initial.name,'以太网');
  assert.equal(selectInterface(rows,'wlan').name,'WLAN');
  assert.throws(()=>selectInterface(rows,'missing'),/UNAVAILABLE/);
  assert.throws(()=>selectInterface([wired,{...wifi,cost:20}]),/AMBIGUOUS/);
  await assert.rejects(confirmProbeInterface(initial,async()=>selectInterface([wifi])),/CHANGED/);
});
