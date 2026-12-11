// Which milestone, if any, a site's owner hears about today. Pure: no
// database, no clock of its own, no imports, so the rules can be run against
// any made-up history (scripts/milestones-test.mjs). The sender that feeds it
// and acts on the answer is good-news-email.ts.
//
// WHAT IS COUNTED. Clicks and impressions of the articles we wrote for the
// site, added up over every Search Console day since they went live. Not the
// whole site: a site that had visitors before us would "pass 1,000" on day
// two, and the email would be celebrating somebody else's work (measured
// 2026-12-11: one site had 6,756 impressions, 5 of them on our articles).
//
// THE LADDER. Each rung is ten times the one before, so the emails thin out
// by themselves: eleven at most over a site's whole life, counting "Google is
// showing your article" (the first impression, which has its own email).
// Impressions start at 1,000 because one more showing is small news; a click
// is a person, so clicks start at the first.
//
// THE RULES THAT KEEP IT FROM BEING SPAM:
//  - Once per rung per site, ever.
//  - Nothing from before these emails existed (owner, 2026-12-11: "only for
//    future people that achieve this, don't spam everyone that is already
//    using this"). A rung the site reached before LIVE_SINCE is marked done
//    without an email, however recently it was reached.
//  - Old news is never sent. A rung passed more than FRESH_DAYS ago (an
//    owner whose emails were held back for a while) is marked done the same
//    way.
//  - One email for one day's news. When several rungs are passed together,
//    the biggest is sent and the rest are marked done: a click beats an
//    impression, a higher rung beats a lower one. The email shows both
//    totals, so nothing is hidden by the choice.
//  - One celebration a week per owner, across all their sites (the sender
//    checks this, QUIET_GAP_DAYS). Fresh news waits for the week to pass and
//    goes out then, if it is still fresh.

export type MilestoneKind = "clicks" | "impressions";

export type Milestone = {
  /** How it is recorded: "clicks_100", "impressions_1000". Never rename one. */
  key: string;
  kind: MilestoneKind;
  threshold: number;
};

const CLICK_RUNGS = [1, 10, 100, 1_000, 10_000, 100_000];
const IMPRESSION_RUNGS = [1_000, 10_000, 100_000, 1_000_000];

export const LADDER: Milestone[] = [
  ...CLICK_RUNGS.map((n) => ({ key: `clicks_${n}`, kind: "clicks" as const, threshold: n })),
  ...IMPRESSION_RUNGS.map((n) => ({ key: `impressions_${n}`, kind: "impressions" as const, threshold: n })),
];

/** The day milestone emails began. A rung reached on a Search Console day
 *  before this one was already the site's when the emails shipped, so it is
 *  never sent. Do not move it forward or back: it would either silence real
 *  news or email owners about last year. */
export const LIVE_SINCE = "2026-12-11";

/** A rung passed longer ago than this is old news: marked, never emailed.
 *  Search Console runs 2-3 days behind and a week can go to the gap below,
 *  so two weeks still leaves room. */
export const FRESH_DAYS = 14;

/** At most one celebration email per owner in this many days. */
export const QUIET_GAP_DAYS = 7;

/** One Search Console day, cut down to our own articles. */
export type ArticleDay = {
  /** "2026-12-11" */
  date: string;
  pages: Array<{ key: string; clicks: number; impressions: number }>;
};

export type Totals = { clicks: number; impressions: number };

export type Crossing = Milestone & {
  /** The Search Console day on which the running total reached the rung. */
  crossedOn: string;
};

export type Tally = {
  totals: Totals;
  /** Per article (by the key the caller gave it), for "most clicked". */
  perArticle: Map<string, Totals>;
  /** Every rung reached so far, in ladder order. */
  crossed: Crossing[];
};

/** Add the days up, oldest first, and note the day each rung was reached. */
export function tally(days: ArticleDay[]): Tally {
  const totals: Totals = { clicks: 0, impressions: 0 };
  const perArticle = new Map<string, Totals>();
  const crossedOn = new Map<string, string>();
  const ordered = [...days].sort((a, b) => a.date.localeCompare(b.date));

  for (const day of ordered) {
    for (const pg of day.pages) {
      const clicks = Math.max(0, pg.clicks || 0);
      const impressions = Math.max(0, pg.impressions || 0);
      totals.clicks += clicks;
      totals.impressions += impressions;
      const mine = perArticle.get(pg.key) ?? { clicks: 0, impressions: 0 };
      mine.clicks += clicks;
      mine.impressions += impressions;
      perArticle.set(pg.key, mine);
    }
    for (const m of LADDER) {
      if (!crossedOn.has(m.key) && totals[m.kind] >= m.threshold) crossedOn.set(m.key, day.date);
    }
  }

  const crossed = LADDER.filter((m) => crossedOn.has(m.key)).map((m) => ({ ...m, crossedOn: crossedOn.get(m.key)! }));
  return { totals, perArticle, crossed };
}

export type Decision = {
  /** The one worth an email today, or null. */
  send: Crossing | null;
  /** Fresh, but outranked by `send`: marked done once `send` has gone out. */
  outranked: Crossing[];
  /** Reached before these emails existed, or too long ago to be news:
   *  marked done whatever else happens. */
  stale: Crossing[];
};

/** A click beats an impression; within a kind, the higher rung wins. */
function rank(a: Crossing, b: Crossing): number {
  if (a.kind !== b.kind) return a.kind === "clicks" ? -1 : 1;
  return b.threshold - a.threshold;
}

/**
 * Of the rungs reached and not yet recorded, which is today's email?
 * `noted` holds the keys already recorded for this site, emailed or not.
 */
export function decide(crossed: Crossing[], noted: ReadonlySet<string>, today: Date, since: string = LIVE_SINCE): Decision {
  const pending = crossed.filter((c) => !noted.has(c.key));
  const fresh: Crossing[] = [];
  const stale: Crossing[] = [];
  for (const c of pending) {
    const ageDays = (today.getTime() - Date.parse(`${c.crossedOn}T00:00:00Z`)) / 86_400_000;
    (c.crossedOn < since || ageDays > FRESH_DAYS ? stale : fresh).push(c);
  }
  fresh.sort(rank);
  const [send = null, ...outranked] = fresh;
  return { send, outranked, stale };
}

/** The article with the most of what the milestone counts. */
export function topArticle(perArticle: Map<string, Totals>, kind: MilestoneKind): { key: string; totals: Totals } | null {
  let best: { key: string; totals: Totals } | null = null;
  for (const [key, totals] of perArticle) {
    if (totals[kind] <= 0) continue;
    if (!best || totals[kind] > best.totals[kind]) best = { key, totals };
  }
  return best;
}
