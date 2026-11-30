// Checks the web calculators' math against hand-computed cases.
// Run: node --test tests/   (Node 22+; no dependencies)
//
// Duct: the app's spec worked examples W1–W13 (same tolerances as the app's own tests: ±0.02 in, ±0.5 %), and,
// when the mobile-apps repo sits next to this one, a cross-check against the app's math.ts on a grid of inputs.
// KPR: the Rentang Swift test E4 values plus cases computed independently (month-by-month balance in Python),
// following Cicilan.swift.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const D = require('../ductulator/duct-math.js');
const K = require('../investasi-simulator/simulasi-kpr/kpr-math.js');

const size = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 0.02, `${actual} vs ${expected}`);
const rel = (actual, expected, tol = 0.005) =>
  assert.ok(Math.abs(actual / expected - 1) <= tol, `${actual} vs ${expected} (tol ${tol})`);
const rp = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 1, `Rp${actual} vs Rp${expected}`);

test('duct W1: 100 CFM at 0.08 → 6.05 in, nominal 7 in', () => {
  const r = D.sizeRound({ cfm: 100, frictionRate: 0.08 });
  size(r.exactFriction, 6.05);
  assert.equal(r.nominal.diameter, 7);
  rel(r.nominal.velocity, 374.2);
  rel(r.nominal.frictionRate, 0.0394);
});

test('duct W2–W4: equal friction, galvanized, snap-lock list', () => {
  const cases = [
    [400, 0.1, 9.68, 10, 733.4, 0.0855],
    [1200, 0.08, 15.3, 16, 859.4, 0.0643],
    [2000, 0.06, 19.67, 20, 916.7, 0.0552],
  ];
  for (const [cfm, fr, exact, nominal, v, frAt] of cases) {
    const r = D.sizeRound({ cfm, frictionRate: fr });
    size(r.exactFriction, exact);
    assert.equal(r.governs, 'friction');
    assert.equal(r.nominal.diameter, nominal);
    rel(r.nominal.velocity, v);
    rel(r.nominal.frictionRate, frAt);
  }
  assert.equal(D.sizeRound({ cfm: 400, frictionRate: 0.1 }).below.diameter, 9);
});

test('duct W5: a 700 fpm cap governs → 12 in (no 11 in on the snap-lock list)', () => {
  const r = D.sizeRound({ cfm: 400, frictionRate: 0.1, maxVelocity: 700 });
  size(r.exactVelocity, 10.24);
  assert.equal(r.governs, 'velocity');
  assert.equal(r.nominal.diameter, 12);
  assert.equal(r.below.diameter, 10);
});

test('duct W6: Huebscher equivalents', () => {
  size(D.huebscher(12, 8), 10.66);
  size(D.huebscher(24, 12), 18.28);
  size(D.huebscher(10, 10), 10.93);
});

test('duct W8: round → rectangular for 1200 CFM at 0.08, even and whole-inch rounding', () => {
  const d = D.diameterForFriction(1200, 0.08);
  size(D.rectOtherSide(d, 12), 16.43);
  const cases = [
    [12, 'even', 18, 15.98, 0.0646],
    [12, 'whole', 17, 15.55, 0.0739],
    [10, 'even', 22, 15.91, 0.0661],
    [10, 'whole', 21, 15.58, 0.0733],
    [8, 'even', 28, 15.62, 0.0723],
    [8, 'whole', 27, 15.38, 0.0781],
  ];
  for (const [side, rounding, other, de, fr] of cases) {
    const r = D.rectForSide(1200, d, side, rounding);
    assert.equal(r.other, other);
    size(r.equivalent, de);
    rel(r.frictionRate, fr);
  }
  assert.ok(Math.abs(D.rectForSide(1200, d, 12, 'even').velocity - 800) < 1e-5);
  assert.equal(D.rectForSide(1200, d, 8, 'even').aspectLevel, 'high');
});

test('duct W11: metric conversions', () => {
  rel(D.toSi.airflow(400), 188.8, 0.001);
  rel(D.toSi.friction(0.1), 0.817, 0.001);
  assert.equal(D.format.diameter(D.diameterForFriction(400, 0.1), 'si'), '246');
});

test('duct W12: flex at 100 CFM, 0.08 → 6.42 in, 7 in on the flex list', () => {
  const r = D.sizeRound({ cfm: 100, frictionRate: 0.08, material: 'flex' });
  size(r.exactFriction, 6.42);
  assert.equal(r.nominal.diameter, 7);
  rel(r.nominal.frictionRate, 0.0513);
});

test('duct W13: Manual D return example, friction governs → 12 in', () => {
  const fr = (0.31 * 100) / 424;
  const r = D.sizeRound({ cfm: 400, frictionRate: fr, maxVelocity: D.velocityLimit('returnTrunk', 'galvanized').max });
  size(r.exactFriction, 10.32);
  assert.equal(r.governs, 'friction');
  assert.equal(r.nominal.diameter, 12);
  rel(r.nominal.velocity, 509.3);
  rel(r.nominal.frictionRate, 0.0351);
});

test('duct chart: capacity is the inverse of friction rate', () => {
  for (const d of [6, 10, 16, 24]) {
    const cfm = D.cfmForFriction(d, 0.08);
    rel(D.frictionRate(cfm, d), 0.08, 1e-6);
  }
});

const appMath = join(here, '../../mobile-apps/apps/ductulator/src/features/duct/math.ts');
test('duct: identical to the app math.ts on a grid of inputs', { skip: !existsSync(appMath) && 'mobile-apps not found' }, async () => {
  const A = await import(pathToFileURL(appMath).href);
  for (const material of ['galvanized', 'ductBoard', 'flex']) {
    for (const cfm of [50, 100, 175, 400, 850, 1200, 2000, 4500]) {
      for (const fr of [0.05, 0.08, 0.1, 0.15]) {
        for (const maxVelocity of [null, 700, 900]) {
          assert.deepEqual(D.sizeRound({ cfm, frictionRate: fr, material, maxVelocity }), A.sizeRound({ cfm, frictionRate: fr, material, maxVelocity }));
        }
        const d = A.diameterForFriction(cfm, fr, material);
        for (const side of [4, 6, 8, 10, 12, 14, 20]) {
          for (const rounding of ['even', 'whole']) {
            assert.deepEqual(D.rectForSide(cfm, d, side, rounding, material), A.rectForSide(cfm, d, side, rounding, material));
          }
        }
      }
      assert.equal(D.cfmForFriction(cfm / 50, 0.08, material), A.cfmForFriction(cfm / 50, 0.08, material));
    }
  }
});

const BI = 6;
const SPREAD = { low: 5, high: 7 };
const BPHTB = { rate: 0.05, npoptkpMin: 80_000_000 };
const kpr = (o) => ({ hargaRumah: 800_000_000, dpPersen: 20, tenorTahun: 20, bungaFixPct: 7.5, tahunFix: 3, floatingSendiriPct: null, ...o });

test('KPR E4 (Rentang Swift test): Rp800 jt, DP 20 %, 20 thn, fix 7,5 % 3 thn', () => {
  const h = K.hitung(kpr({}), BI, SPREAD, BPHTB);
  assert.equal(h.pinjaman, 640_000_000);
  rp(h.cicilanFix, 5_155_796.44);
  rp(h.sisaSetelahFix, 593_500_712.33);
  assert.deepEqual(h.bungaFloating, [11, 12, 13]);
  rp(h.cicilanFloating[0], 6_441_741.86);
  rp(h.cicilanFloating[1], 6_832_472.35);
  rp(h.cicilanFloating[2], 7_232_485.36);
  rp(h.totalDibayarTengah, 1_579_433_031.59);
  rp(h.bphtb, 36_000_000);
  assert.equal(h.sisaPerTahun.length, 21);
  rp(h.sisaPerTahun[3], h.sisaSetelahFix);
  assert.ok(h.sisaPerTahun.at(-1) < 1);
});

test('KPR: Rp500 jt, DP 10 %, 15 thn, fix 6,5 % 5 thn', () => {
  const h = K.hitung(kpr({ hargaRumah: 500_000_000, dpPersen: 10, tenorTahun: 15, bungaFixPct: 6.5, tahunFix: 5 }), BI, SPREAD, BPHTB);
  rp(h.cicilanFix, 3_919_983.14);
  rp(h.sisaSetelahFix, 345_227_034.41);
  rp(h.cicilanFloating[0], 4_755_502.79);
  rp(h.cicilanFloating[1], 4_953_005.0);
  rp(h.cicilanFloating[2], 5_154_610.4);
  rp(h.totalDibayarTengah, 829_559_589.11);
  rp(h.bphtb, 21_000_000);
});

test('KPR: fix 0 is floating from month one (headline = floating middle, no jump)', () => {
  const h = K.hitung(kpr({ tahunFix: 0 }), BI, SPREAD, BPHTB);
  rp(h.cicilanFix, 7_046_951.25);
  rp(h.cicilanFloating[0], 6_606_005.71);
  rp(h.cicilanFloating[2], 7_498_084.55);
  assert.equal(h.kenaikanTengah, 0);
  assert.equal(h.tanpaLonjakan, true);
});

test('KPR: fix as long as the tenor has no floating step', () => {
  const h = K.hitung(kpr({ hargaRumah: 300_000_000, tenorTahun: 5, bungaFixPct: 8, tahunFix: 5 }), BI, SPREAD, BPHTB);
  rp(h.cicilanFix, 4_866_334.63);
  assert.deepEqual(h.cicilanFloating, [h.cicilanFix, h.cicilanFix, h.cicilanFix]);
  rp(h.totalDibayarTengah, 291_980_077.75);
  rp(h.bphtb, 11_000_000);
  assert.equal(h.tanpaLonjakan, true);
});

test('KPR: own floating rate replaces the BI-Rate band', () => {
  const h = K.hitung(kpr({ hargaRumah: 1_200_000_000, dpPersen: 30, tenorTahun: 25, bungaFixPct: 5.99, tahunFix: 2, floatingSendiriPct: 10 }), BI, SPREAD, BPHTB);
  rp(h.cicilanFix, 5_406_998.18);
  rp(h.sisaSetelahFix, 809_128_657.7);
  for (const c of h.cicilanFloating) rp(c, 7_502_092.52);
  rp(h.totalDibayarTengah, 2_200_345_492.28);
  rp(h.bphtb, 56_000_000);
});

test('KPR: house below the NPOPTKP pays no BPHTB', () => {
  assert.equal(K.hitung(kpr({ hargaRumah: 75_000_000 }), BI, SPREAD, BPHTB).bphtb, 0);
});
