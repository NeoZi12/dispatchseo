// Tests the near-miss rescue's selection (src/lib/autopilot/math.ts
// fitOnlyRefusal / nearMissRanking / pickNearMiss): which of research's
// refusals a free site with an empty queue may have approved instead.
//
//   node --experimental-strip-types scripts/near-miss-rescue-test.mjs
//
// No env, no network, no database. The resolve hook adds ".ts" to relative
// imports that name an existing .ts file (as in site-shares-test.mjs).
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(spec, ctx, next) {
    if ((spec.startsWith("./") || spec.startsWith("../")) && !/\.[cm]?[jt]sx?$/.test(spec) && ctx.parentURL) {
      const url = new URL(spec + ".ts", ctx.parentURL);
      if (existsSync(fileURLToPath(url))) return next(url.href, ctx);
    }
    return next(spec, ctx);
  },
});
const { fitOnlyRefusal, nearMissRanking, pickNearMiss, RESCUE_FIT_MIN } = await import("../src/lib/autopilot/math.ts");

let failed = 0;
let passed = 0;
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) passed++;
  else {
    failed++;
    console.error(`FAIL ${label}\n  expected ${e}\n  actual   ${a}`);
  }
}

const refused = (id, keyword, fit, volume, kd, extra = "", intent = "informational") => ({
  id,
  keyword,
  volume,
  kd,
  rationale: `autopilot research rejected: fit ${fit.toFixed(2)} (needs 0.7)${extra}`,
  intent,
});
const ctx = (over = {}) => ({ languageCode: "en", blockedTopics: [], takenKeywords: new Set(), existingTexts: [], ...over });
const ids = (list) => list.map((r) => r.id);

// --- fitOnlyRefusal: only a refusal whose ONE reason was fit ---
eq(fitOnlyRefusal("autopilot research rejected: fit 0.65 (needs 0.7)"), 0.65, "fit only");
eq(fitOnlyRefusal("autopilot research rejected: fit 0.66 (needs 0.7) (found via a wider search)"), 0.66, "fit only, wider search");
eq(fitOnlyRefusal("autopilot research rejected: fit 0.68 (needs 0.7), transactional intent"), null, "fit + transactional");
eq(fitOnlyRefusal("autopilot research rejected: fit 0.68 (needs 0.7), not evergreen (0.40)"), null, "fit + not evergreen");
eq(fitOnlyRefusal("autopilot research rejected: fit 0.68 (needs 0.7), pitches the site against its competitors"), null, "fit + pitch");
eq(fitOnlyRefusal("autopilot research rejected: pitches the site against its competitors"), null, "pitch only");
eq(fitOnlyRefusal("suggested by the owner, judged off-topic: fit 0.66 (needs 0.7)"), null, "owner topic refused");
eq(fitOnlyRefusal("autopilot research: fit 0.81, volume 90, KD 4"), null, "a passed idea");
eq(fitOnlyRefusal("autopilot research rescued: fit 0.66 (the bar is 0.7), volume 90, KD 4 - ..."), null, "already rescued");
eq(fitOnlyRefusal(null), null, "no rationale");

// --- nearMissRanking: the bars ---
eq(RESCUE_FIT_MIN, 0.65, "rescue bar");
eq(ids(nearMissRanking([refused("a", "styles for interior design", 0.65, 12100, 15)], ctx())), ["a"], "fit-only at 0.65 qualifies");
eq(ids(nearMissRanking([refused("a", "styles for interior design", 0.64, 12100, 15)], ctx())), [], "fit 0.64 does not");
eq(
  ids(nearMissRanking([{ ...refused("a", "buy render credits", 0.68, 500, 5), rationale: "autopilot research rejected: fit 0.68 (needs 0.7), transactional intent" }], ctx())),
  [],
  "fit + transactional does not",
);
eq(ids(nearMissRanking([refused("a", "interior render tips", 0.68, 500, 5, "", "transactional")], ctx())), [], "a stored buy-now intent does not");
eq(ids(nearMissRanking([refused("a", "interior render tips", 0.68, 9, 5)], ctx())), [], "volume 9 does not");
eq(ids(nearMissRanking([refused("a", "interior render tips", 0.68, 10, 5)], ctx())), ["a"], "volume 10 does");
eq(ids(nearMissRanking([refused("a", "interior render tips", 0.68, null, 5)], ctx())), [], "no volume does not");
eq(ids(nearMissRanking([refused("a", "interior render tips", 0.68, 500, null)], ctx())), [], "missing KD does not");
eq(ids(nearMissRanking([refused("a", "interior render tips", 0.68, 500, "7")], ctx())), ["a"], "KD as a numeric string (Postgres numeric) does");

// --- nearMissRanking: duplicates, blocked topics, page-type guards ---
eq(ids(nearMissRanking([refused("a", "interior render tips", 0.68, 500, 5)], ctx({ takenKeywords: new Set(["interior render tips"]) }))), [], "exact duplicate of a live topic");
eq(
  ids(nearMissRanking([refused("a", "3d architectural modeling software guide", 0.68, 500, 5)], ctx({ existingTexts: ["A guide to 3D architectural modeling software"] }))),
  [],
  "covered by an existing page",
);
eq(ids(nearMissRanking([refused("a", "crypto render farms", 0.68, 500, 5)], ctx({ blockedTopics: ["crypto"] }))), [], "owner-blocked topic");
eq(ids(nearMissRanking([refused("a", "best rendering software", 0.68, 500, 5)], ctx())), [], "self-promo shape never");
eq(ids(nearMissRanking([refused("a", "best interior design styles", 0.66, 1000, 11)], ctx({ pageTypeRoom: { versus: 0, listLike: 0 } }))), [], "listicle without room");
eq(ids(nearMissRanking([refused("a", "best interior design styles", 0.66, 1000, 11)], ctx({ pageTypeRoom: { versus: 0, listLike: 1 } }))), ["a"], "listicle with room");

// --- ordering: fit descending, then volume descending ---
const mixed = [
  refused("low-fit-big", "3d architectural modeling software", 0.65, 2900, 14),
  refused("high-fit-small", "interior render lighting", 0.69, 40, 3),
  refused("high-fit-big", "styles for interior design", 0.69, 12100, 15),
  refused("mid", "render a floor plan", 0.67, 900, 9),
];
eq(ids(nearMissRanking(mixed, ctx())), ["high-fit-big", "high-fit-small", "mid", "low-fit-big"], "fit desc, then volume desc");

// --- pickNearMiss: one per call, two per month, never with topics waiting ---
eq(pickNearMiss(mixed, ctx(), { ideasWaiting: 0, rescuedThisMonth: 0, perMonth: 2 })?.id, "high-fit-big", "one: the best");
eq(pickNearMiss(mixed, ctx(), { ideasWaiting: 0, rescuedThisMonth: 1, perMonth: 2 })?.id, "high-fit-big", "second of the month still allowed");
eq(pickNearMiss(mixed, ctx(), { ideasWaiting: 0, rescuedThisMonth: 2, perMonth: 2 }), null, "third of the month refused");
eq(pickNearMiss(mixed, ctx(), { ideasWaiting: 1, rescuedThisMonth: 0, perMonth: 2 }), null, "topics waiting: no rescue");
eq(pickNearMiss([], ctx(), { ideasWaiting: 0, rescuedThisMonth: 0, perMonth: 2 }), null, "nothing refused: nothing rescued");
// Simulate a month: each call approves one; the approved row is no longer a
// refusal (its rationale changes), so the next call takes the next one.
let pool = [...mixed];
const taken = [];
for (let used = 0; used < 4; used++) {
  const p = pickNearMiss(pool, ctx(), { ideasWaiting: 0, rescuedThisMonth: taken.length, perMonth: 2 });
  if (!p) break;
  taken.push(p.id);
  pool = pool.filter((r) => r.id !== p.id);
}
eq(taken, ["high-fit-big", "high-fit-small"], "a month: two rescues, one per call, best first");

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
