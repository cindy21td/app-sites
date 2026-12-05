/*
 * Duct sizing math: IP units, standard air (0.075 lb/ft3).
 * A line-for-line port of the iOS app's math (features/duct/math.ts and units.ts), so the web tools give the
 * same answers as the app. Pure functions; the pages convert units for display.
 * Sources: ASHRAE Handbook, Fundamentals, ch. 21 (Darcy, Colebrook, roughness, Huebscher);
 * ACCA Manual D (friction-rate range, Table 3-1 velocities); SMACNA round duct size lists.
 */
(function (root) {
  'use strict';

  var AIR_DENSITY = 0.075;

  /** Absolute roughness, ft. Flex is fully stretched. */
  var ROUGHNESS_FT = { galvanized: 0.0003, ductBoard: 0.003, flex: 0.003 };

  function range(from, to, step) {
    var out = [];
    for (var i = 0; i <= Math.floor((to - from) / step); i++) out.push(from + i * step);
    return out;
  }

  /** Standard round sizes, inches. */
  var ROUND_SIZES = {
    snapLock: range(3, 10, 1).concat(range(12, 36, 2)),
    spiral: range(3, 30, 1).concat(range(32, 84, 2)),
    flex: range(4, 10, 1).concat([12, 14, 16, 18, 20, 24]),
  };

  var roundArea = function (d) { return (Math.PI * d * d) / 4 / 144; };
  var rectArea = function (a, b) { return (a * b) / 144; };
  var velocity = function (cfm, areaFt2) { return cfm / areaFt2; };
  /** Reynolds number for standard air (dh in inches, v in fpm). */
  var reynolds = function (dh, v) { return 8.56 * dh * v; };

  function swameeJain(dh, v, eps) {
    var re = reynolds(dh, v);
    return 0.25 / Math.pow(Math.log10((12 * eps) / (3.7 * dh) + 5.74 / Math.pow(re, 0.9)), 2);
  }

  /** Colebrook friction factor, fixed-point iteration from the Swamee-Jain guess. */
  function colebrook(dh, v, eps) {
    var re = reynolds(dh, v);
    var f = swameeJain(dh, v, eps);
    for (var i = 0; i < 50; i++) {
      var next = Math.pow(-2 * Math.log10((12 * eps) / (3.7 * dh) + 2.51 / (re * Math.sqrt(f))), -2);
      if (Math.abs(next - f) < 1e-10) return next;
      f = next;
    }
    return f;
  }

  /** Darcy friction loss per 100 ft, in. wg. */
  var darcyPer100 = function (f, dh, v) {
    return ((12 * f * 100) / dh) * AIR_DENSITY * Math.pow(v / 1097, 2);
  };

  function frictionRate(cfm, dEquiv, material) {
    material = material || 'galvanized';
    var v = velocity(cfm, roundArea(dEquiv));
    return darcyPer100(colebrook(dEquiv, v, ROUGHNESS_FT[material]), dEquiv, v);
  }

  /** Exact round diameter (in) for a target friction rate. Bisection. */
  function diameterForFriction(cfm, targetFr, material) {
    material = material || 'galvanized';
    var lo = 1;
    var hi = 120;
    while (hi - lo > 0.0005) {
      var mid = (lo + hi) / 2;
      if (frictionRate(cfm, mid, material) > targetFr) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  }

  var diameterForVelocity = function (cfm, vMax) { return Math.sqrt((4 * 144 * cfm) / (Math.PI * vMax)); };

  var SIZE_TOL = 0.001;

  function nextSizeUp(d, list) {
    for (var i = 0; i < list.length; i++) if (list[i] >= d - SIZE_TOL) return list[i];
    return null;
  }

  function sizeBelow(nominal, list) {
    var below = list.filter(function (s) { return s < nominal; });
    return below.length ? below[below.length - 1] : null;
  }

  function at(cfm, d, material) {
    return { diameter: d, velocity: velocity(cfm, roundArea(d)), frictionRate: frictionRate(cfm, d, material) };
  }

  /** Equal-friction sizing with an optional velocity cap. */
  function sizeRound(input) {
    var cfm = input.cfm;
    var fr = input.frictionRate;
    var material = input.material || 'galvanized';
    var list = ROUND_SIZES[input.sizeList || (material === 'flex' ? 'flex' : 'snapLock')];
    var exactFriction = diameterForFriction(cfm, fr, material);
    var exactVelocity = input.maxVelocity ? diameterForVelocity(cfm, input.maxVelocity) : null;
    var governs = exactVelocity !== null && exactVelocity > exactFriction ? 'velocity' : 'friction';
    var required = governs === 'velocity' ? exactVelocity : exactFriction;
    var n = nextSizeUp(required, list);
    var b = n === null ? null : sizeBelow(n, list);
    return {
      exactFriction: exactFriction,
      exactVelocity: exactVelocity,
      required: required,
      governs: governs,
      nominal: n === null ? null : at(cfm, n, material),
      below: b === null ? null : at(cfm, b, material),
    };
  }

  /** Huebscher equivalent round diameter of a rectangular duct (in). */
  var huebscher = function (a, b) { return (1.3 * Math.pow(a * b, 0.625)) / Math.pow(a + b, 0.25); };

  /** Exact other side b (in) so that huebscher(side, b) = dEquiv. */
  function rectOtherSide(dEquiv, side) {
    var lo = 0.5;
    var hi = 500;
    while (hi - lo > 0.0005) {
      var mid = (lo + hi) / 2;
      if (huebscher(side, mid) < dEquiv) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  }

  function roundUpSide(x, rounding) {
    var step = rounding === 'even' ? 2 : 1;
    return Math.ceil((x - SIZE_TOL) / step) * step;
  }

  /** Rectangular size for a fixed side, with its real velocity and friction at the airflow. */
  function rectForSide(cfm, dEquiv, side, rounding, material) {
    rounding = rounding || 'even';
    material = material || 'galvanized';
    var exactOther = rectOtherSide(dEquiv, side);
    var other = roundUpSide(exactOther, rounding);
    var equivalent = huebscher(side, other);
    var aspect = Math.max(side, other) / Math.min(side, other);
    return {
      side: side,
      other: other,
      exactOther: exactOther,
      equivalent: equivalent,
      velocity: velocity(cfm, rectArea(side, other)),
      frictionRate: frictionRate(cfm, equivalent, material),
      aspect: aspect,
      aspectLevel: aspect > 4 ? 'tooFlat' : aspect > 3 ? 'high' : 'ok',
    };
  }

  /** Manual D friction-rate range. */
  var WEDGE = { min: 0.06, max: 0.18 };

  /** Manual D Table 3-1 velocities, fpm (recommended / max). Advisory only. */
  var VELOCITY_LIMITS = {
    rigid: {
      supplyTrunk: { recommended: 700, max: 900 },
      supplyBranch: { recommended: 600, max: 900 },
      returnTrunk: { recommended: 600, max: 700 },
      returnBranch: { recommended: 400, max: 700 },
    },
    flex: {
      supplyTrunk: { recommended: 600, max: 700 },
      supplyBranch: { recommended: 600, max: 700 },
      returnTrunk: { recommended: 600, max: 700 },
      returnBranch: { recommended: 400, max: 700 },
    },
  };

  function velocityLimit(run, material) {
    return VELOCITY_LIMITS[material === 'flex' ? 'flex' : 'rigid'][run];
  }

  /** Airflow a duct of equivalent diameter carries at a friction rate (inverse of frictionRate). */
  function cfmForFriction(dEquiv, targetFr, material) {
    material = material || 'galvanized';
    var lo = 0;
    var hi = 1;
    while (frictionRate(hi, dEquiv, material) < targetFr && hi < 1e7) hi *= 2;
    for (var i = 0; i < 60; i += 1) {
      var mid = (lo + hi) / 2;
      if (frictionRate(mid, dEquiv, material) < targetFr) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  }

  // Units (exact definitions, as in the app).
  var CFM_TO_LPS = 0.471947;
  var IN_TO_MM = 25.4;
  var FPM_TO_MPS = 0.00508;
  var INWG100_TO_PAM = 8.1722;

  var toSi = {
    airflow: function (cfm) { return cfm * CFM_TO_LPS; },
    length: function (inch) { return inch * IN_TO_MM; },
    velocity: function (fpm) { return fpm * FPM_TO_MPS; },
    friction: function (fr) { return fr * INWG100_TO_PAM; },
  };
  var fromSi = {
    airflow: function (lps) { return lps / CFM_TO_LPS; },
    length: function (mm) { return mm / IN_TO_MM; },
    velocity: function (mps) { return mps / FPM_TO_MPS; },
    friction: function (pam) { return pam / INWG100_TO_PAM; },
  };

  function group(n, digits) {
    return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }

  /** Display precision as in the app. Units are 'ip' or 'si'. */
  var format = {
    airflow: function (cfm, u) { return u === 'ip' ? group(cfm, 0) : group(toSi.airflow(cfm), 0); },
    diameter: function (inch, u) { return u === 'ip' ? group(inch, 1) : group(toSi.length(inch), 0); },
    nominal: function (inch, u) { return u === 'ip' ? group(inch, 0) : group(toSi.length(inch), 0); },
    velocity: function (fpm, u) { return u === 'ip' ? group(fpm, 0) : group(toSi.velocity(fpm), 2); },
    friction: function (fr, u) { return u === 'ip' ? group(fr, 3) : group(toSi.friction(fr), 2); },
    aspect: function (ratio) { return group(ratio, 1); },
  };

  var UNIT_LABELS = {
    ip: { airflow: 'CFM', length: 'in', velocity: 'fpm', friction: 'in. wg/100 ft' },
    si: { airflow: 'L/s', length: 'mm', velocity: 'm/s', friction: 'Pa/m' },
  };

  /** A typed number ("1,200", ".08"); NaN unless positive and finite. */
  function parsePositive(text) {
    var n = Number(String(text).replace(/,/g, '').trim());
    return Number.isFinite(n) && n > 0 ? n : NaN;
  }

  var api = {
    AIR_DENSITY: AIR_DENSITY,
    ROUGHNESS_FT: ROUGHNESS_FT,
    ROUND_SIZES: ROUND_SIZES,
    WEDGE: WEDGE,
    VELOCITY_LIMITS: VELOCITY_LIMITS,
    UNIT_LABELS: UNIT_LABELS,
    roundArea: roundArea,
    rectArea: rectArea,
    velocity: velocity,
    reynolds: reynolds,
    swameeJain: swameeJain,
    colebrook: colebrook,
    darcyPer100: darcyPer100,
    frictionRate: frictionRate,
    diameterForFriction: diameterForFriction,
    diameterForVelocity: diameterForVelocity,
    nextSizeUp: nextSizeUp,
    sizeBelow: sizeBelow,
    sizeRound: sizeRound,
    huebscher: huebscher,
    rectOtherSide: rectOtherSide,
    roundUpSide: roundUpSide,
    rectForSide: rectForSide,
    velocityLimit: velocityLimit,
    cfmForFriction: cfmForFriction,
    toSi: toSi,
    fromSi: fromSi,
    format: format,
    parsePositive: parsePositive,
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DuctMath = api;
})(this);
