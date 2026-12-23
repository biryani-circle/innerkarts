// What a golden file is made of. A golden file records what the JavaScript answers, so a
// Rust test can ask the port the same questions and compare.
//
//   { "suite": "surfaces", "arena": "showdown",
//     "cases": { "groundAt": { "compare": "exact", "args": [[x, z, y], ...], "want": [8.16, ...] } } }
//
// One file per suite and arena, sim/tests/golden/<suite>-<arena>.json, or <suite>.json for
// what no arena changes. A case is one function: a row of args is one call and the entry of
// want at the same place is what came back. What "came back" means is up to the case: a
// function that changes its argument records the fields it changed.
//
// compare says how closely Rust has to agree:
//   exact  every number is the same double. For everything made of + - * / and
//          comparisons, and of Math.sqrt, round, floor, abs, sign, min, max and hypot.
//   close  within 1e-9. For numbers that come through Math.sin, cos, tan, atan, atan2, exp
//          or ** (other than a square). V8 computes those in C code whose last digit
//          depends on the processor it was compiled for: Node on an ARM Mac and Node on
//          Intel differ in about one result in a hundred, and browsers differ again. A
//          recording made on one machine cannot hold another to that digit.

// Chance that is the same on every run and in every language: the generator of
// server/simtest.js. Each case seeds its own from its name, so adding a case or changing
// one leaves the samples of all the others alone.
export function seeded(name) {
  let seed = 2166136261;
  for (const c of name) seed = Math.imul(seed ^ c.codePointAt(0), 16777619) >>> 0;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  // Three decimals keep the files short. A sample still lands anywhere that matters.
  const short = (v) => Math.round(v * 1000) / 1000;
  return {
    random,
    between: (a, b) => short(a + (b - a) * random()),
    // Every bit of the number in use, for functions whose last digit is being compared.
    precise: (a, b) => a + (b - a) * (random() + random() / 4294967296),
    pick: (list) => list[Math.floor(random() * list.length)],
    chance: (p) => random() < p,
  };
}

export class Recorder {
  constructor(suite, arena = null) {
    this.file = { suite, arena, cases: {} };
  }

  // Calls fn once for each of `count` rows of arguments made by sample(rng, i).
  record(name, compare, count, sample, fn) {
    const rng = seeded(`${this.file.suite}/${name}`), args = [], want = [];
    for (let i = 0; i < count; i++) {
      const row = sample(rng, i);
      args.push(row);
      want.push(fn(...row));
    }
    this.file.cases[name] = { compare, args, want };
    return this;
  }

  // A line for the terminal: how many rows, and how many gave something worth comparing.
  // A case whose answer is nearly always "nothing" is not testing much.
  summary(dull = (w) => w === null || w === false || w === -Infinity) {
    return Object.entries(this.file.cases).map(([name, { want }]) => {
      const telling = want.filter((w) => !dull(w)).length;
      return `${name} ${telling}/${want.length}`;
    }).join(', ');
  }
}
