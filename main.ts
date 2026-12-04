// Undervisited Radar — Rank the Next Roblox Breakout.
// Reads one snapshot and writes a ranked shortlist of at most 10 game ids
// expected to reach 100,000 visits within 30 days after the snapshot.
//
// Method (designed from the competition spec — RULES.txt / competition.yaml):
//  1. Classify the week by the platform's median drift: the median over all
//     games of mean(last 3 daily visits) / mean(first 3 daily visits).
//     drift < 0.85 -> no-breakout week (answer []), < 1.00 -> quiet,
//     < 1.20 -> normal, else viral. Max picks 0 / 2 / 6 / 10: a wrong pick
//     costs DCG denominator, so quiet weeks stay short and viral weeks go long.
//  2. Per eligible game (< 25,000 visits): drop single-day spikes (a day
//     above 2.7x the median of the nonzero days in the last-7 window), fit
//     the log-slope of daily visits over the kept days, and shrink the slope
//     when few days were observed (slope *= min(1, nonzeroDays / 4)) — a
//     slope from 2 days of history is mostly noise. Cap growth at +0.10/day.
//  3. Base rate = mean of the last 3 kept days; project 30 days of
//     exponential growth and add current visits. Fade penalty: 3-day log
//     slope < -0.10 -> x0.6, < -0.25 -> another x0.6.
//  4. Confidence multiplier from staying power: (favRatio / 0.05)^0.25 *
//     (avgSessionMin / 10)^0.25. Rank by projection x confidence, keep only
//     projections >= 60,000.
// Deterministic: no randomness, no clocks, stable sort by score.
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";

function mean(xs) {
  let s = 0;
  for (const x of xs) s += x;
  return xs.length ? s / xs.length : 0;
}

function median(xs) {
  const a = [...xs].sort((x, y) => x - y);
  const n = a.length;
  if (!n) return 0;
  return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2;
}

// Least-squares slope of log(v) against t for pairs [t, v] with v > 0.
function logSlope(pairs) {
  if (pairs.length < 2) return 0;
  const xs = pairs.map((p) => p[0]);
  const ys = pairs.map((p) => Math.log(p[1]));
  const mx = mean(xs);
  const my = mean(ys);
  let num = 0;
  let den = 0;
  for (let i = 0; i < xs.length; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    den += (xs[i] - mx) * (xs[i] - mx);
  }
  return den === 0 ? 0 : num / den;
}

function classifyWeek(games) {
  const drifts = [];
  for (const g of games) {
    const dv = g.daily_visits;
    if (!Array.isArray(dv) || dv.length < 6) continue;
    const a = mean(dv.slice(0, 3));
    const b = mean(dv.slice(-3));
    if (a > 0) drifts.push(b / a);
  }
  const md = drifts.length ? median(drifts) : 1.0;
  if (md < 0.85) return { kind: "none", maxPicks: 0, drift: md };
  if (md < 1.0) return { kind: "quiet", maxPicks: 2, drift: md };
  if (md < 1.2) return { kind: "normal", maxPicks: 6, drift: md };
  return { kind: "viral", maxPicks: 10, drift: md };
}

function scoreGame(g) {
  const dv = g.daily_visits.slice(-7);
  const nz = dv.filter((v) => v > 0);
  const med = nz.length ? median(nz) : 0;
  // Drop single-day spikes; keep original day indices for the slope fit.
  const kept = [];
  for (let i = 0; i < dv.length; i++) {
    if (med === 0 || dv[i] <= 2.7 * med) kept.push({ t: i, v: dv[i] });
  }
  const slopePairs = kept.filter((k) => k.v > 0).map((k) => [k.t, k.v]);
  const slope = logSlope(slopePairs);
  // Shrink the slope when the 7-day window has few observed days.
  const slopeEff = slope * Math.min(1, nz.length / 4);
  const growthRate = Math.max(Math.min(slopeEff, 0.1), -0.9);
  const last3 = kept.slice(-3).map((k) => k.v);
  const base = mean(last3);
  let growth = 0;
  for (let t = 1; t <= 30; t++) growth += Math.pow(1 + growthRate, t);
  let proj = g.visits + base * growth;
  // Fade penalty from the 3-day log-slope (re-indexed 0,1,2).
  const s3Pairs = last3
    .map((v, i) => [i, v])
    .filter((p) => p[1] > 0);
  const s3 = logSlope(s3Pairs);
  if (s3 < -0.1) proj *= 0.6;
  if (s3 < -0.25) proj *= 0.6;
  const favRatio = Math.max(g.favorites / Math.max(g.visits, 1), 0.001);
  const conf =
    Math.pow(favRatio / 0.05, 0.25) *
    Math.pow(g.avg_session_min / 10, 0.25);
  return { score: proj * conf, proj };
}

function rank(snapshot) {
  const games = snapshot.games;
  const { maxPicks } = classifyWeek(games);
  if (maxPicks === 0) return [];
  const cands = [];
  for (const g of games) {
    if (g.visits >= 25000) continue;
    const { score, proj } = scoreGame(g);
    if (proj >= 60000) cands.push({ id: g.id, score });
  }
  // Stable sort: equal scores keep snapshot order, so output is deterministic.
  cands.sort((a, b) => b.score - a.score);
  return cands.slice(0, maxPicks).map((c) => c.id);
}

function findInputPath() {
  if (process.argv[2]) return process.argv[2];
  if (process.env.MAKEFUN_INPUT_FILE) return process.env.MAKEFUN_INPUT_FILE;
  const dir = process.env.MAKEFUN_INPUT_DIR || "/input";
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".in"))
    .sort();
  if (!files.length) throw new Error("no .in file found in " + dir);
  return join(dir, files[0]);
}

function outputPathFor(inputPath) {
  if (process.argv[3]) return process.argv[3];
  if (process.env.MAKEFUN_OUTPUT_FILE) return process.env.MAKEFUN_OUTPUT_FILE;
  const id = basename(inputPath).replace(/\.in$/, "");
  const dir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
  return join(dir, id + ".out");
}

function main() {
  const inputPath = findInputPath();
  const outPath = outputPathFor(inputPath);
  const snapshot = JSON.parse(readFileSync(inputPath, "utf8"));
  const ranked = rank(snapshot);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify({ ranked }) + "\n", "utf8");
}

main();
