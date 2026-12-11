// Checks the milestone rules (src/lib/milestones.ts) against made-up
// histories. No database, no network, sends nothing:
//
//   node scripts/milestones-test.mjs
//
// Needs Node 23.6+ (it imports the TypeScript file directly).
import assert from "node:assert/strict";
import { decide, FRESH_DAYS, LADDER, LIVE_SINCE, tally, topArticle } from "../src/lib/milestones.ts";

const day = (date, clicks, impressions, key = "a") => ({ date, pages: [{ key, clicks, impressions }] });
const at = (date) => new Date(`${date}T06:00:00Z`);
const keys = (list) => list.map((c) => c.key);
let n = 0;
const test = (name, fn) => {
  fn();
  n += 1;
  console.log(`ok  ${name}`);
};

test("the ladder: first click, then tens; impressions start at 1,000", () => {
  assert.deepEqual(keys(LADDER), ["clicks_1", "clicks_10", "clicks_100", "clicks_1000", "clicks_10000", "clicks_100000", "impressions_1000", "impressions_10000", "impressions_100000", "impressions_1000000"]);
});

test("nothing happened: nothing to send", () => {
  const t = tally([day("2027-01-01", 0, 40)]);
  assert.deepEqual(decide(t.crossed, new Set(), at("2027-01-03")), { send: null, outranked: [], stale: [] });
});

test("first click, two days ago: sent", () => {
  const t = tally([day("2027-01-01", 0, 40), day("2027-01-08", 1, 12)]);
  const d = decide(t.crossed, new Set(), at("2027-01-10"));
  assert.equal(d.send?.key, "clicks_1");
  assert.equal(d.send?.crossedOn, "2027-01-08");
  assert.deepEqual(d.outranked, []);
});

test("already recorded: never again", () => {
  const t = tally([day("2027-01-08", 1, 12)]);
  assert.equal(decide(t.crossed, new Set(["clicks_1"]), at("2027-01-10")).send, null);
});

test("old news (reached three weeks ago): marked, not sent", () => {
  const t = tally([day("2026-12-20", 2, 238)]);
  const d = decide(t.crossed, new Set(), at("2027-01-11"));
  assert.equal(d.send, null);
  assert.deepEqual(keys(d.stale), ["clicks_1"]);
});

test("reached before the emails existed, even the day before: marked, never sent", () => {
  assert.equal(LIVE_SINCE, "2026-12-11");
  const t = tally([day("2026-12-10", 120, 4000)]);
  const d = decide(t.crossed, new Set(), at("2026-12-11"));
  assert.equal(d.send, null);
  assert.deepEqual(keys(d.stale), ["clicks_1", "clicks_10", "clicks_100", "impressions_1000"]);
});

test("an existing site's NEXT rung, reached after launch, is sent; its earlier ones stay quiet", () => {
  const t = tally([day("2026-11-02", 2, 238), day("2026-12-14", 9, 300)]);
  const d = decide(t.crossed, new Set(), at("2026-12-16"));
  assert.equal(d.send?.key, "clicks_10");
  assert.deepEqual(keys(d.stale), ["clicks_1"]);
});

test("reached on launch day itself counts as new", () => {
  const t = tally([day("2026-12-11", 1, 9)]);
  assert.equal(decide(t.crossed, new Set(), at("2026-12-13")).send?.key, "clicks_1");
});

test(`exactly ${FRESH_DAYS} days old is still news; a day more is not`, () => {
  const t = tally([day("2027-01-01", 1, 5)]);
  assert.equal(decide(t.crossed, new Set(), new Date("2027-01-15T00:00:00Z")).send?.key, "clicks_1");
  assert.equal(decide(t.crossed, new Set(), new Date("2027-01-16T00:00:00Z")).send, null);
});

test("a burst passes three rungs in one day: one email, the biggest", () => {
  const t = tally([day("2027-01-09", 140, 900)]);
  const d = decide(t.crossed, new Set(), at("2027-01-11"));
  assert.equal(d.send?.key, "clicks_100");
  assert.deepEqual(keys(d.outranked), ["clicks_10", "clicks_1"]);
});

test("clicks and impressions together: the click wins, the other is not sent later", () => {
  const t = tally([day("2027-01-09", 10, 1200)]);
  const d = decide(t.crossed, new Set(), at("2027-01-11"));
  assert.equal(d.send?.key, "clicks_10");
  assert.deepEqual(keys(d.outranked), ["clicks_1", "impressions_1000"]);
});

test("an old rung and a fresh one: the fresh one is sent, the old one only marked", () => {
  const t = tally([day("2026-12-20", 1, 30), day("2027-01-09", 9, 400)]);
  const d = decide(t.crossed, new Set(), at("2027-01-11"));
  assert.equal(d.send?.key, "clicks_10");
  assert.deepEqual(keys(d.stale), ["clicks_1"]);
});

test("the total is across all articles and days; the top article is per kind", () => {
  const t = tally([day("2027-01-02", 3, 500, "a"), day("2027-01-01", 0, 700, "b"), { date: "2027-01-03", pages: [{ key: "a", clicks: 2, impressions: 10 }, { key: "b", clicks: 6, impressions: 20 }] }]);
  assert.deepEqual(t.totals, { clicks: 11, impressions: 1230 });
  assert.equal(t.crossed.find((c) => c.key === "impressions_1000")?.crossedOn, "2027-01-02");
  assert.equal(t.crossed.find((c) => c.key === "clicks_10")?.crossedOn, "2027-01-03");
  assert.equal(topArticle(t.perArticle, "clicks")?.key, "b");
  assert.equal(topArticle(t.perArticle, "impressions")?.key, "b");
  assert.equal(topArticle(new Map([["a", { clicks: 0, impressions: 4 }]]), "clicks"), null);
});

test("days out of order and bad numbers do not break the count", () => {
  const t = tally([day("2027-01-05", 1, 3), day("2027-01-01", null, undefined), day("2027-01-03", -4, 2)]);
  assert.deepEqual(t.totals, { clicks: 1, impressions: 5 });
  assert.equal(t.crossed[0].crossedOn, "2027-01-05");
});

console.log(`\n${n} checks passed`);
