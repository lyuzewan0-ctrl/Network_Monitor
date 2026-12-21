import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {Script} from 'node:vm';
import {selectOrdinary, ordinarySettings} from '../ordinary-export.mjs';
import {selectExport} from '../export-selection.mjs';
import {buildExport} from '../export-template.mjs';
import {selectedBack} from '../chain-preferences.mjs';
import {kernelBinary} from '../kernel-policy.mjs';
import {startInstance} from '../geo-instance.mjs';
import {validateExport} from '../export-validation.mjs';
import {fixture, now, template} from './export-fixture.mjs';
import {pathFixture} from './path-wire-fixture.mjs';

const source = readFileSync(new URL('../../flclash/network-monitor.js', import.meta.url), 'utf8');
function apply(input, alternative = true) {
  const code = alternative ? source : source.replace('const addAlternative = true', 'const addAlternative = false');
  const script = new Script(code + '\nJSON.stringify(main(JSON.parse(input)))');
  return JSON.parse(script.runInNewContext({input: JSON.stringify(input)}, {timeout: 2000,
    contextCodeGeneration: {strings: false, wasm: false}}));
}

function ordinary(options = {}) {
  const {data, evidence} = fixture();
  evidence.ordinary = data.sources.s.nodes.map(({key}, i) => ({
    key, configVersion: 'v1', active: true, rankingEligible: true, samples: 100,
    riskScore: [2, 1, 4, 3][i], effectiveRegion: i < 2 ? 'US' : 'JP'
  }));
  const selection = selectOrdinary(data, evidence, ordinarySettings('concord', options), now);
  const built = buildExport(data, selection);
  assert.deepEqual([...selection.errors, ...built.errors], []);
  return built.config;
}

function chain(type = 'smart', wire, full = false, routingMode = 'per-back') {
  const {data, evidence} = fixture();
  if (wire) {
    data.sources.s.nodes = wire.fronts.map((f, i) => ({...data.sources.s.nodes[i], config: f.config}));
    data.sources.b.nodes = [{...data.sources.b.nodes[0], config: wire.back.config}];
  }
  const policy = wire ? {type, url: wire.url, interval: 1, timeout: 1500} : {type};
  const selection = selectExport(data, evidence, {target: 'concord', routingMode, policy}, now);
  const built = buildExport(data, selection, full ? template() : null);
  assert.deepEqual([...selection.errors, ...built.errors], []);
  return built.config;
}

test('ordinary global and region selectors keep Smart weights and membership in published order', () => {
  const config = ordinary();
  const output = apply(config);
  const [master, ...policies] = config['proxy-groups'];
  const groups = output['proxy-groups'];
  assert.equal(policies.length, 3);
  assert.deepEqual(groups[0], master);
  assert.deepEqual({...output, 'proxy-groups': config['proxy-groups']}, config);
  for (const [i, policy] of policies.entries()) {
    const picker = groups[i + 1];
    assert.equal(picker.name, policy.name);
    assert.equal(picker.type, 'select');
    const [original, fallback, ...members] = picker.proxies;
    assert.deepEqual(members, policy.proxies);
    assert.deepEqual(groups.find(g => g.name === original), {...policy, name: original});
    assert.deepEqual(groups.find(g => g.name === fallback), {
      name: fallback, type: 'fallback', proxies: members, url: policy.url,
      interval: policy.interval, timeout: policy.timeout, lazy: true, 'expected-status': '204'
    });
  }
  assert.deepEqual(apply(output), output);
});

for (const type of ['smart', 'url-test', 'fallback', 'load-balance']) {
  test('per-back ' + type + ' keeps template, master and complete paths isolated by exit', () => {
    const config = chain(type, null, true);
    const output = apply(config);
    const groups = output['proxy-groups'];
    const [master] = groups;
    assert.deepEqual(groups.slice(4, 7), config['proxy-groups'].slice(4));
    assert.deepEqual(master, config['proxy-groups'][0]);
    assert.deepEqual({...output, 'proxy-groups': config['proxy-groups']}, config);
    assert.equal(selectedBack(Object.fromEntries(groups.map(g=>[g.name,{type:g.type,all:g.proxies,now:g.proxies[g===master?1:0]}])),
      fixture().data.sources.b.nodes), 'b2');
    for (let i = 1; i <= master.proxies.length; i++) {
      const group = config['proxy-groups'][i];
      const [first, second, ...paths] = groups[i].proxies;
      assert.deepEqual(paths, group.proxies);
      assert.deepEqual(groups.find(g => g.name === first), {...group, name: first});
      const alt = groups.find(g => g.name === second);
      assert.equal(alt.type, type === 'fallback' ? 'url-test' : 'fallback');
      assert.deepEqual(alt.proxies, paths);
      assert.ok(paths.every(name => output.proxies.find(p => p.name === name)['dialer-proxy']));
    }
    assert.deepEqual(apply(output), output);
  });
}

test('extra checks can be disabled without losing manual choices', () => {
  const config = chain();
  const groups = apply(config, false)['proxy-groups'];
  assert.equal(groups.length, 8);
  assert.deepEqual(groups[1].proxies.slice(1), config['proxy-groups'][1].proxies);
});

test('manual, single-member, free, fixed, and unrelated profiles pass through', () => {
  for (const config of [chain('select'), chain('select', null, false, 'free'),
    chain('select', null, false, 'fixed-paths'), ordinary({globalGroup: false, regionLimit: 1}),
    ordinary({globalGroup: false, regionGroups: false}), {}, template().doc]) {
    assert.deepEqual(apply(config), config);
  }
});

test('ambiguous names, providers, invalid dialers and mixed backs leave the entire input intact', () => {
  const collision = apply(chain())['proxy-groups'][2].proxies[1];
  for (const change of [
    (g, p) => { p[0].name = p[1].name; },
    g => g.push({name: collision, type: 'select', proxies: ['DIRECT']}),
    g => { g[2].use = ['other']; },
    g => { g[2].proxies[0] = 'DIRECT'; },
    (g, p) => { p.find(n => n.name === g[2].proxies[0]).port++; },
    (g, p) => { p.find(n => n.name === g[2].proxies[0])['dialer-proxy'] = 'missing'; }
  ]) {
    const config = chain();
    change(config['proxy-groups'], config.proxies);
    assert.deepEqual(apply(config), config);
  }
});

const skip = !existsSync(kernelBinary('concord'));
test('Concord accepts both transformed subscription types', {skip}, async () => {
  for (const config of [ordinary(), chain(), chain('fallback')]) {
    await validateExport(apply(config), import.meta.dirname, {target: 'concord'});
  }
});

test('real two-hop traffic stays on the same back when the first front fails', {skip, timeout: 30000}, async t => {
  const wire = await pathFixture(t);
  const config = apply(chain('smart', wire));
  const picker = config['proxy-groups'][1];
  const [original, fallback, first, second] = picker.proxies;
  // Select the alternative at startup without changing any desktop client.
  picker.proxies = [fallback, original, first, second];
  const core = await startInstance(config, {kernel: 'concord'});
  t.after(() => core.close());
  const lookup = name => core.get('/proxies/' + encodeURIComponent(name));
  assert.equal((await lookup(picker.name)).now, fallback);
  async function waitForPath(name) {
    const deadline = Date.now() + 9000;
    while (Date.now() < deadline) {
      if ((await lookup(name)).history.at(-1)?.delay > 0 && (await lookup(fallback)).now === name) return;
      await sleep(100);
    }
    assert.fail('Timed out waiting for fallback');
  }
  await waitForPath(first);
  const before = await wire.request(core);
  assert.match(before, /^f[12]\/b1$/);
  wire.fronts.find(f => f.key === before.split('/')[0]).disabled = true;
  await waitForPath(second);
  assert.equal(await wire.request(core), before === 'f1/b1' ? 'f2/b1' : 'f1/b1');
  assert.deepEqual(wire.unexpected, []);
});

test('helper recognizes old published names and compact template groups with no generated master', () => {
  const {data, evidence} = fixture();
  const selection = selectExport(data, evidence, {target:'concord', routingMode:'per-back', policy:{type:'smart'}}, now);
  const doc = {'proxy-groups':[{name:'Primary',type:'select','include-all':true}],rules:['MATCH,Primary']};
  for (const legacy of [true,false]) {
    const {config,policies} = buildExport(data,selection,{doc},{},legacy);
    const output = apply(config), groups = output['proxy-groups'];
    assert.deepEqual(groups.find(g=>g.name==='Primary'),config['proxy-groups'].find(g=>g.name==='Primary'));
    assert.equal(groups.some(g=>g.name==='链式出口'),legacy);
    for (const policy of policies) {
      const group = groups.find(g=>g.name===policy.name);
      assert.equal(group.type,'select');
      assert.deepEqual(group.proxies.slice(2),policy.members.map(m=>m.name));
    }
    assert.deepEqual(apply(output),output);
  }
});
