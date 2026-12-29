/*
 * Benchly's fair rotation planner, for the free web tool. A plain-JavaScript copy of
 * apps/benchly/src/lib/lineup.ts (formats, formations, shift times and planShifts), so the web
 * page and the app make the same plan from the same inputs. tools/check-planner-port.ts compares
 * the two; change both together.
 *
 * Time is in whole minutes: a 25-minute half split into three lineups runs 0-8, 8-16, 16-25.
 */
(function (root) {
  'use strict';

  var FORMATS = {
    '4v4': { id: '4v4', onField: 4, keeper: false, formations: ['2-2', '1-2-1'], periods: 4, periodMin: 10, shifts: 2 },
    '5v5': { id: '5v5', onField: 5, keeper: true, formations: ['2-2', '1-2-1', '2-1-1'], periods: 4, periodMin: 12, shifts: 2 },
    '6v6': { id: '6v6', onField: 6, keeper: true, formations: ['2-1-2', '2-2-1', '3-2'], periods: 4, periodMin: 12, shifts: 2 },
    '7v7': { id: '7v7', onField: 7, keeper: true, formations: ['2-3-1', '3-2-1', '2-1-2-1', '3-1-2'], periods: 2, periodMin: 25, shifts: 3 },
    '9v9': { id: '9v9', onField: 9, keeper: true, formations: ['3-2-3', '3-3-2', '3-4-1', '2-4-2'], periods: 2, periodMin: 30, shifts: 3 },
    '11v11': { id: '11v11', onField: 11, keeper: true, formations: ['4-4-2', '4-3-3', '4-2-3-1', '3-5-2', '4-5-1'], periods: 2, periodMin: 35, shifts: 3 }
  };

  var LINE_NAMES = { GK: 'Keeper', D: 'Defence', M: 'Midfield', F: 'Forward' };

  function defaultSetup(format) {
    var f = FORMATS[format];
    return { format: format, formation: f.formations[0], periods: f.periods, periodMin: f.periodMin, shifts: f.shifts };
  }

  function slotsFor(format, formation) {
    var rows = formation.split('-').map(Number);
    var slots = [];
    if (FORMATS[format].keeper) slots.push({ id: 'GK', line: 'GK', x: 0.5, y: 0.07 });
    var lineOf = function (r) { return r === 0 ? 'D' : r === rows.length - 1 ? 'F' : 'M'; };
    var count = { GK: 0, D: 0, M: 0, F: 0 };
    var top = rows.length === 2 ? 0.66 : 0.82;
    rows.forEach(function (n, r) {
      var line = lineOf(r);
      var y = 0.27 + ((top - 0.27) * r) / Math.max(1, rows.length - 1);
      for (var i = 0; i < n; i++) {
        count[line] += 1;
        slots.push({ id: line + count[line], line: line, x: (i + 1) / (n + 1), y: y });
      }
    });
    return slots;
  }

  function shiftTimes(setup) {
    var out = [];
    var base = Math.floor(setup.periodMin / setup.shifts);
    var extra = setup.periodMin - base * setup.shifts;
    for (var p = 0; p < setup.periods; p++) {
      var t = p * setup.periodMin;
      for (var s = 0; s < setup.shifts; s++) {
        var len = base + (s >= setup.shifts - extra ? 1 : 0);
        out.push({ period: p, from: t, to: t + len });
        t += len;
      }
    }
    return out;
  }

  function emptyTally() {
    return { minutes: 0, keeper: 0, lines: { GK: 0, D: 0, M: 0, F: 0 } };
  }

  function random(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function tallyShifts(setup, shifts) {
    var lineOf = new Map(slotsFor(setup.format, setup.formation).map(function (s) { return [s.id, s.line]; }));
    var out = {};
    shifts.forEach(function (sh) {
      var dur = sh.to - sh.from;
      Object.keys(sh.slots).forEach(function (slot) {
        var id = sh.slots[slot];
        if (!id) return;
        var line = lineOf.get(slot) || 'M';
        var t = out[id] || (out[id] = emptyTally());
        t.minutes += dur;
        t.lines[line] += dur;
        if (line === 'GK') t.keeper += dur;
      });
    });
    return out;
  }

  /*
   * Plans every shift so minutes come out as even as the shifts allow. Each shift puts on the
   * players furthest from their fair share, preferring anyone who sat out the last shift. The keeper
   * is chosen for each period from the players who can go in goal (fewest keeper minutes first) and
   * stays for the whole period. Players who stay on keep their place within a period; at each break
   * places are dealt again so everyone sees different lines.
   */
  function planShifts(input) {
    var players = input.players;
    var setup = input.setup;
    var times = shiftTimes(setup);
    var slots = slotsFor(setup.format, setup.formation);
    var outfield = slots.filter(function (s) { return s.line !== 'GK'; });
    var hasKeeper = FORMATS[setup.format].keeper;
    var rnd = random(input.seed);
    var tie = new Map(players.map(function (p) { return [p.id, rnd()]; }));
    var present = new Set(players.map(function (p) { return p.id; }));

    var t = {};
    players.forEach(function (p) { t[p.id] = emptyTally(); });

    var out = [];
    var prev = {};
    var prevPeriod = -1;
    var byId = new Map(players.map(function (p) { return [p.id, p]; }));
    var lineOf = new Map(slots.map(function (s) { return [s.id, s.line]; }));
    var fits = function (p, line) { return !p.lines.length || p.lines.indexOf(line) >= 0; };

    var keeperOf = new Map();
    if (hasKeeper) {
      var able = players.filter(function (p) { return p.keeper; });
      var pool = able.length ? able : players;
      var kt = new Map(players.map(function (p) { return [p.id, { keeper: t[p.id].keeper, minutes: t[p.id].minutes }]; }));
      for (var k = 0; k < times.length; k++) {
        var period = times[k].period;
        if (keeperOf.has(period)) continue;
        var carry = period === prevPeriod && prev.GK && present.has(prev.GK) ? prev.GK : null;
        var sorted = pool.slice().sort(function (a, b) {
          return kt.get(a.id).keeper - kt.get(b.id).keeper ||
            kt.get(a.id).minutes - kt.get(b.id).minutes ||
            tie.get(a.id) - tie.get(b.id);
        });
        var pick = carry || (sorted[0] ? sorted[0].id : null) || null;
        keeperOf.set(period, pick);
        if (pick) {
          var len = 0;
          for (var j = k; j < times.length; j++) if (times[j].period === period) len += times[j].to - times[j].from;
          kt.get(pick).keeper += len;
          kt.get(pick).minutes += len;
        }
      }
    }
    var promised = function (id, i) {
      var s = 0;
      for (var j = i; j < times.length; j++) if (keeperOf.get(times[j].period) === id) s += times[j].to - times[j].from;
      return s;
    };
    var open = function (id, i) {
      var s = 0;
      for (var j = i; j < times.length; j++) if (keeperOf.get(times[j].period) !== id) s += times[j].to - times[j].from;
      return s;
    };
    var places = Math.min(slots.length, players.length);
    var remaining = times.reduce(function (s, x) { return s + (x.to - x.from) * places; }, 0);
    var share = players.length
      ? (players.reduce(function (s, p) { return s + t[p.id].minutes; }, 0) + remaining) / players.length
      : 0;

    for (var i = 0; i < times.length; i++) {
      var sh = times[i];
      var dur = sh.to - sh.from;
      var newPeriod = sh.period !== prevPeriod;
      var onBefore = new Set(Object.keys(prev).map(function (key) { return prev[key]; })
        .filter(function (id) { return !!id && present.has(id); }));
      var satLast = function (id) { return i > 0 && !onBefore.has(id); };
      var lineup = {};

      var keeper = hasKeeper ? (keeperOf.has(sh.period) ? keeperOf.get(sh.period) : null) : null;
      if (hasKeeper) lineup.GK = keeper;

      var need = function (id) {
        var left = open(id, i);
        var short = share - t[id].minutes - promised(id, i);
        return (left > 0 ? short / left : short > 0 ? 1 : 0) + (satLast(id) ? 0.5 : 0);
      };
      var order = players
        .filter(function (p) { return p.id !== keeper; })
        .map(function (p) { return { p: p, need: need(p.id) }; })
        .sort(function (a, b) { return b.need - a.need || tie.get(a.p.id) - tie.get(b.p.id); })
        .map(function (x) { return x.p; });
      var chosen = order.slice(0, outfield.length);

      var free = new Set(outfield.map(function (s) { return s.id; }));
      var waiting = new Set(chosen.map(function (p) { return p.id; }));
      if (!newPeriod) {
        outfield.forEach(function (s) {
          var id = prev[s.id];
          if (id && waiting.has(id)) {
            lineup[s.id] = id;
            free.delete(s.id);
            waiting.delete(id);
          }
        });
      }
      var pairs = [];
      waiting.forEach(function (id) {
        var p = byId.get(id);
        outfield.forEach(function (s) {
          if (!free.has(s.id)) return;
          var misfit = fits(p, s.line) ? 0 : 1000;
          pairs.push({ id: id, slot: s.id, cost: misfit + t[id].lines[s.line] + tie.get(id) * 0.5 });
        });
      });
      pairs.sort(function (a, b) { return a.cost - b.cost; });
      pairs.forEach(function (pr) {
        if (!waiting.has(pr.id) || !free.has(pr.slot)) return;
        lineup[pr.slot] = pr.id;
        waiting.delete(pr.id);
        free.delete(pr.slot);
      });
      free.forEach(function (slot) { lineup[slot] = null; });

      outfield.forEach(function (s) {
        var x = lineup[s.id] ? byId.get(lineup[s.id]) : undefined;
        if (!x || fits(x, s.line)) return;
        var swap = outfield.find(function (u) {
          if (u.id === s.id || !fits(x, u.line)) return false;
          var y = lineup[u.id] ? byId.get(lineup[u.id]) : undefined;
          return !y || fits(y, s.line);
        });
        if (swap) {
          var other = lineup[swap.id] == null ? null : lineup[swap.id];
          lineup[s.id] = other;
          lineup[swap.id] = x.id;
        }
      });

      Object.keys(lineup).forEach(function (slot) {
        var id = lineup[slot];
        if (!id) return;
        var line = lineOf.get(slot);
        t[id].minutes += dur;
        t[id].lines[line] += dur;
        if (line === 'GK') t[id].keeper += dur;
      });
      out.push({ period: sh.period, from: sh.from, to: sh.to, slots: lineup });
      prev = lineup;
      prevPeriod = sh.period;
    }
    return out;
  }

  var api = {
    FORMATS: FORMATS,
    LINE_NAMES: LINE_NAMES,
    defaultSetup: defaultSetup,
    slotsFor: slotsFor,
    shiftTimes: shiftTimes,
    tallyShifts: tallyShifts,
    planShifts: planShifts
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BenchlyPlanner = api;
})(this);
