const { test } = require('node:test')
const assert = require('node:assert/strict')
const { recommend } = require('../site/core.js')
test('follow-up isolates a variable and blocks missing measurements', () => {
  const j = {
    Plan: initial,
    Results: [
      { OK: 12, Concurrency: 4, First: 300, Step: 10, RPS: 2 },
      { OK: 12, Concurrency: 8, First: 300, Step: 25, RPS: 3 },
    ],
  }
  assert.deepEqual(recommend(j).patch, { Levels: [6] })
  j.Results[1].Step = 0
  assert.equal(recommend(j).patch, undefined)
  j.Results[1].Failed = 1
  assert.equal(recommend(j).patch.Count, 1)
})
const { initial, shape, validate, balance, jobFrom, verdict, best, diff } = require('../site/core.js')
test('multi-host placement restarts local device allocation on each IP', () => {
  const q = {
    ...initial,
    Mode: 'ssh',
    P: 2,
    D: 1,
    PT: 2,
    DT: 4,
    Slots: 4,
    Devices: '0,1,2,3',
    PHosts: '10.1.1.1\n10.1.1.2',
    DHosts: '10.1.1.3',
    LoadHost: '10.1.1.3',
  }
  assert.deepEqual(
    shape(validate(q)).workers.map((w) => w.ids.join()),
    ['0,1', '0,1', '0,1,2,3'],
  )
  assert.throws(() => validate({ ...q, DHosts: '10.1.1.1' }))
  assert.throws(() => validate({ ...q, LoadHost: '1.1.1.1' }))
  assert.throws(() => validate({ ...q, DHosts: '10.1.1.1;cmd' }))
})
test('distinct device groups and asymmetric TP', () => {
  const p = { ...initial, P: 2, D: 1, PT: 2, DT: 4 }
  assert.deepEqual(
    shape(p).workers.map((x) => x.ids.join()),
    ['0,1', '2,3', '4,5,6,7'],
  )
  assert.throws(() => shape({ ...p, D: 2 }))
  assert.throws(() => shape({ ...p, Devices: '0,0' }))
  assert.throws(() => validate({ ...p, Levels: [100] }))
  assert.equal(validate({ ...initial, P: 0 }).P, 0)
})
test('capacity uses req/s and whole P groups', () => {
  const { n, q, rows } = balance(8, 24000, 1024, 2, 4, 1)
  assert.equal(n, 3)
  assert.equal(q, 23.4375)
  assert.equal(rows[1].cards, 10)
  assert.equal(rows[1].tps, 2400)
  assert.throws(() => balance(8, 20, 0, 2, 4, 1))
})
test('keep only complete SLO-passing rows', () => {
  const r = { OK: 10, Concurrency: 4, RPS: 8, Step: 12, First: 200 }
  assert.equal(verdict(initial, { ...r, Step: 20 }), '未达标')
  assert.equal(verdict(initial, { ...r, Step: 0 }), '缺指标')
  const j = jobFrom({ ID: '101', Plan: initial, Results: [r, { ...r, RPS: 30, Failed: 1 }] })
  assert.equal(best(j).RPS, 8)
  assert.throws(() => jobFrom({ ...j, Results: [{ ...r, First: '<script>' }] }))
  assert.deepEqual(diff(initial, { ...initial, Name: 'copy', Batch: 2048 }), ['Batch'])
})
