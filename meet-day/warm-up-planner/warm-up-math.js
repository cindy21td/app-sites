/*
 * Warm-up planner math: a port of the Attempts Out iPhone app's attempts-out model, so this page gives the same
 * counts and minutes as the app before the first tap on the platform.
 *
 * Sources (swift/apps/meet-day):
 *   Sources/Floor/OutCount.swift     attemptsBefore, compensatorySeconds, restMarks, make (etaSeconds), etaMinutes,
 *                                    WarmUpPlan (ordered, status, next, current), OpenerWindow.closesAtOut
 *   Sources/Floor/RuleBook.swift     compensatoryMinutes (IPF Technical Rulebook 2026 §(d)), openerWindowAttempts
 *   Sources/Floor/MeetFile.swift     defaultPaceSeconds = 60, WarmUp
 *   Sources/Floor/ExampleFlight.swift  the example flight and warm-up ladders, position clamp
 *   Sources/Queue/FlightQueue.swift  nextMinutes (minutes until a warm-up), track span
 *   Sources/FlightSheet/FlightSheetForm.swift  input ranges and the "Add a warm-up" rule
 *   Sources/Floor/Kilos.swift, Sources/Queue/QueueRows.swift  weight text and m:ss clock
 */
(function (root) {
  'use strict';

  var DEFAULT_PACE_SECONDS = 60; // MeetFile.defaultPaceSeconds (V-11)
  var OPENER_WINDOW_ATTEMPTS = 3; // RuleBook.ipf2026.openerWindowAttempts
  var LIFTS = ['squat', 'bench', 'deadlift'];

  // ExampleFlight.swift: group 2 of 2, 10 lifters in group 1, 12 in the lifter's group.
  var EXAMPLE = {
    groupsBefore: [10],
    myGroupSize: 12,
    positions: { squat: 7, bench: 5, deadlift: 8 },
    openers: { squat: 140, bench: 92.5, deadlift: 180 },
    warmUps: {
      squat: [
        [20, 5, 36],
        [60, 5, 30],
        [90, 3, 24],
        [110, 2, 18],
        [125, 1, 12],
        [132.5, 1, 6],
      ],
      bench: [
        [20, 5, 36],
        [40, 5, 30],
        [60, 3, 24],
        [75, 2, 18],
        [85, 1, 10],
      ],
      deadlift: [
        [20, 5, 36],
        [70, 5, 30],
        [110, 3, 24],
        [140, 2, 18],
        [160, 1, 12],
        [172.5, 1, 6],
      ],
    },
  };

  // Input ranges from FlightSheetForm.swift and the reducer (FloorAction.swift: go-point 1...99).
  var LIMITS = {
    groupsBefore: 8,
    groupSize: [1, 20],
    pace: [30, 240],
    paceStep: 5,
    reps: [1, 10],
    goAtOut: [1, 99],
  };

  function clampInt(v, lo, hi) {
    v = Math.trunc(Number(v));
    if (!isFinite(v)) v = lo;
    return Math.max(lo, Math.min(hi, v));
  }

  // Swift's Double.rounded(): to nearest, halves away from zero.
  function roundHalfAway(x) {
    return x < 0 ? -Math.round(-x) : Math.round(x);
  }

  /** RuleBook.compensatoryMinutes: groups of 6+ get none, 5 → 1, 4 → 2, 3 or fewer → 3 (V-6). */
  function compensatoryMinutes(lifters) {
    return lifters >= 6 ? 0 : Math.min(6 - lifters, 3);
  }

  /** OutCount.attemptsBefore: platform attempts before this lifter's attempt in round 0, 1 or 2. */
  function attemptsBefore(round, groups, groupIndex, position, shift) {
    var ahead = 0;
    for (var i = 0; i < groupIndex && i < groups.length; i++) ahead += groups[i];
    ahead *= 3;
    var size = groupIndex >= 0 && groupIndex < groups.length ? groups[groupIndex] : 0;
    return Math.max(0, ahead + round * size + (position - 1) + (shift || 0));
  }

  /** OutCount.compensatorySeconds: rest minutes from round ends between `done` and `target`, in seconds. */
  function compensatorySeconds(groups, done, target) {
    var cumulative = 0;
    var minutes = 0;
    for (var g = 0; g < groups.length; g++) {
      for (var r = 0; r < 3; r++) {
        cumulative += groups[g];
        if (cumulative >= done && cumulative > 0 && cumulative <= target) minutes += compensatoryMinutes(groups[g]);
      }
    }
    return minutes * 60;
  }

  /** OutCount.restMarks: each rest still ahead, as the count out where it falls, with its minutes. */
  function restMarks(groups, done, out) {
    if (!(out > 0)) return [];
    var target = done + out;
    var marks = [];
    var cumulative = 0;
    for (var g = 0; g < groups.length; g++) {
      for (var r = 0; r < 3; r++) {
        cumulative += groups[g];
        var minutes = compensatoryMinutes(groups[g]);
        if (minutes > 0 && cumulative >= done && cumulative > 0 && cumulative <= target) {
          marks.push({ out: target - cumulative, minutes: minutes });
        }
      }
    }
    return marks;
  }

  /** OpenerWindow.closesAtOut: later groups may change the opener until 3 attempts (+ spot) out; nil for group 1. */
  function openerWindowClosesAtOut(groupIndex, position) {
    if (!(groupIndex > 0)) return null;
    return OPENER_WINDOW_ATTEMPTS + (position - 1);
  }

  // WarmUpPlan
  function ordered(warmUps) {
    return warmUps
      .map(function (w, i) {
        return { w: w, i: i };
      })
      .sort(function (a, b) {
        return b.w.goAtOut - a.w.goAtOut || a.i - b.i; // Swift's sort here is stable in practice; keep input order
      })
      .map(function (x) {
        return x.w;
      });
  }

  function status(warmUp, warmUps, out) {
    var list = ordered(warmUps);
    var i = list.indexOf(warmUp);
    if (i < 0) return 'upcoming';
    if (out > warmUp.goAtOut) return 'upcoming';
    if (i + 1 < list.length && out <= list[i + 1].goAtOut) return 'passed';
    return 'now';
  }

  function next(warmUps, out) {
    var list = ordered(warmUps);
    for (var i = 0; i < list.length; i++) if (out > list[i].goAtOut) return list[i];
    return null;
  }

  function current(warmUps, out) {
    for (var i = 0; i < warmUps.length; i++) if (status(warmUps[i], warmUps, out) === 'now') return warmUps[i];
    return null;
  }

  /** FlightQueue.nextMinutes / WarmUpSheet: minutes until a warm-up's go-point at the pace (no rests added). */
  function minutesUntil(out, goAtOut, paceSeconds) {
    return Math.max(0, roundHalfAway(((out - goAtOut) * paceSeconds) / 60));
  }

  /** The "Add a warm-up" rule in WarmUpLadder: 10 kg over the last, 1 rep, 4 attempts later (at least 1 out). */
  function addedWarmUp(warmUps) {
    var list = ordered(warmUps);
    var last = list.length ? list[list.length - 1] : null;
    return {
      weight: (last ? last.weight : 60) + 10,
      reps: 1,
      goAtOut: Math.max(1, (last ? last.goAtOut : 12) - 4),
    };
  }

  function exampleWarmUps(lift) {
    return (EXAMPLE.warmUps[lift] || []).map(function (r) {
      return { weight: r[0], reps: r[1], goAtOut: r[2] };
    });
  }

  /**
   * The count for one lifter's opener from the flight board, before any tap.
   * input: { groupsBefore: [n], myGroupSize, position, paceSeconds, warmUps: [{weight, reps, goAtOut}], done? }
   */
  function plan(input) {
    var groupsBefore = (input.groupsBefore || []).slice(0, LIMITS.groupsBefore).map(function (n) {
      return clampInt(n, LIMITS.groupSize[0], LIMITS.groupSize[1]);
    });
    var myGroupSize = clampInt(input.myGroupSize, LIMITS.groupSize[0], LIMITS.groupSize[1]);
    var groups = groupsBefore.concat([myGroupSize]);
    var groupIndex = groupsBefore.length;
    var position = clampInt(input.position, 1, myGroupSize); // ExampleFlight.meet: max(1, min(spot, group size))
    var pace = Number(input.paceSeconds);
    if (!(pace > 0)) pace = DEFAULT_PACE_SECONDS;
    var done = Math.max(0, Math.trunc(Number(input.done) || 0));

    var before = attemptsBefore(0, groups, groupIndex, position, 0);
    var out = Math.max(0, before - done);
    var restSeconds = out > 0 ? compensatorySeconds(groups, done, before) : 0;
    var etaSeconds = out === 0 ? 0 : out * pace + restSeconds;
    var warmUps = (input.warmUps || []).filter(function (w) {
      return w && w.goAtOut >= 1;
    });
    var list = ordered(warmUps).map(function (w) {
      return {
        weight: w.weight,
        reps: w.reps,
        goAtOut: w.goAtOut,
        status: status(w, warmUps, out),
        // Due before or at the count the lifter starts from: the app shows "due now" (0 min).
        atStart: w.goAtOut >= out,
        minutes: minutesUntil(out, w.goAtOut, pace),
      };
    });
    var furthest = warmUps.reduce(function (m, w) {
      return Math.max(m, w.goAtOut);
    }, 0);
    return {
      groups: groups,
      groupIndex: groupIndex,
      position: position,
      paceSeconds: pace,
      out: out,
      etaSeconds: etaSeconds,
      etaMinutes: roundHalfAway(etaSeconds / 60), // OutCount.etaMinutes
      restSeconds: restSeconds,
      rests: restMarks(groups, done, out),
      openerWindowClosesAtOut: openerWindowClosesAtOut(groupIndex, position),
      warmUps: list,
      // FlightQueue.track (compact): max(out + 2, furthest + 1, 13), here with every warm-up on the scale.
      span: Math.max(out + 2, furthest + 1, 13),
    };
  }

  /** Kilos.text: "140", "142.5", "58.75". */
  function kilosText(kg) {
    var h = Math.round(kg * 100);
    if (h % 100 === 0) return String(h / 100);
    if (h % 10 === 0) return (h / 100).toFixed(1);
    return (h / 100).toFixed(2);
  }

  /** PlateText.clock: "1:00". */
  function clock(seconds) {
    seconds = Math.max(0, Math.trunc(seconds));
    var s = seconds % 60;
    return Math.floor(seconds / 60) + ':' + (s < 10 ? '0' : '') + s;
  }

  /** "10, 12" or "10 12" → [10, 12]; blank → []. */
  function parseGroups(text) {
    return String(text || '')
      .split(/[^0-9]+/)
      .filter(Boolean)
      .map(Number)
      .filter(function (n) {
        return n >= 1;
      })
      .slice(0, LIMITS.groupsBefore)
      .map(function (n) {
        return Math.min(n, LIMITS.groupSize[1]);
      });
  }

  var api = {
    DEFAULT_PACE_SECONDS: DEFAULT_PACE_SECONDS,
    OPENER_WINDOW_ATTEMPTS: OPENER_WINDOW_ATTEMPTS,
    LIFTS: LIFTS,
    EXAMPLE: EXAMPLE,
    LIMITS: LIMITS,
    compensatoryMinutes: compensatoryMinutes,
    attemptsBefore: attemptsBefore,
    compensatorySeconds: compensatorySeconds,
    restMarks: restMarks,
    openerWindowClosesAtOut: openerWindowClosesAtOut,
    ordered: ordered,
    status: status,
    next: next,
    current: current,
    minutesUntil: minutesUntil,
    addedWarmUp: addedWarmUp,
    exampleWarmUps: exampleWarmUps,
    plan: plan,
    kilosText: kilosText,
    clock: clock,
    parseGroups: parseGroups,
    clampInt: clampInt,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WarmUpMath = api;
})(this);
