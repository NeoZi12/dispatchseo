// The road to a site's first visitor from Google: what Home shows in place
// of an empty chart while Google has not shown the site in a single search
// yet (owner, 2026-12-09: "a really big empty square for new users").
//
// Five stops, each either a day it happened or what usually comes next:
//
//   site connected > first article live > Google picks it up
//     > shown in searches > first visitor
//
// Pure: no reads, no imports. Every "done" comes from a first-ever event the
// caller already has (the journey's milestones, the report's articles), so
// like the journey itself it only ever moves forward. The wording of what to
// expect is the journey's own (journey-meta.ts STAGE_META, journey.ts
// BENCHMARKS) - a young site waits weeks for searches and often two to three
// months for its first click, and the road says so instead of promising a
// date. Nothing new is stored: the same firsts are on get_overview's
// journey.milestones, so the agent reads the same road over MCP.

const DAY = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export type RoadStep = {
  key: "connected" | "live" | "found" | "seen" | "visitor";
  label: string;
  done: boolean;
  /** Under the label: the day it happened, or what usually comes next. */
  detail: string;
  /** Where a finished stop opens (the first article's own page). */
  href?: string | null;
};

export type FirstVisitorRoad = {
  /** What the dispatcher says about where the site is, in one line. */
  title: string;
  /** One or two plain sentences under it. */
  say: string;
  steps: RoadStep[];
  /** Index of the stop being waited on (the first one not done). */
  current: number;
};

export type RoadInput = {
  /** When the site was connected (its setup finished, else when it was added). */
  connectedAt: string | null;
  /** Search Console is connected: without it, nothing past "live" can be told. */
  google: boolean;
  /** The first article that went live, and how many are live now. */
  firstLive: { at: string; href: string | null } | null;
  liveCount: number;
  /** An article is being written right now. */
  writing: boolean;
  /** The next article's day, when there is one to promise. */
  nextAt: string | null;
  /** The first day Google confirmed one of the site's pages is in its index. */
  indexedAt: string | null;
  now: number;
};

function day(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

const daysBetween = (iso: string, now: number) => Math.floor(now / DAY) - Math.floor(Date.parse(iso) / DAY);

/** "today", "yesterday", "5 days ago", and past two months the day itself. */
function ago(iso: string, now: number): string {
  const n = daysBetween(iso, now);
  if (!Number.isFinite(n) || n <= 0) return "today";
  if (n === 1) return "yesterday";
  if (n <= 60) return `${n} days ago`;
  return `on ${day(iso)}`;
}

/** "today", "tomorrow", "on Thursday, Dec 14". */
function onDay(iso: string, now: number): string {
  const n = -daysBetween(iso, now);
  if (n <= 0) return "today";
  if (n === 1) return "tomorrow";
  return `on ${WEEKDAYS[new Date(iso).getUTCDay()]}, ${day(iso)}`;
}

export function firstVisitorRoad(i: RoadInput): FirstVisitorRoad {
  const live = i.firstLive != null;
  const found = live && i.google && i.indexedAt != null;
  const several = i.liveCount > 1;

  const steps: RoadStep[] = [
    { key: "connected", label: "Site connected", done: true, detail: i.connectedAt ? day(i.connectedAt) : "Done" },
    {
      key: "live",
      label: "First article live",
      done: live,
      detail: live ? day(i.firstLive!.at) : i.writing ? "Being written now" : i.nextAt ? `Starts ${onDay(i.nextAt, i.now)}` : "Coming up",
      href: live ? i.firstLive!.href : null,
    },
    {
      key: "found",
      label: "Google picks it up",
      done: found,
      detail: found ? day(i.indexedAt!) : i.google ? "Usually days to a few weeks" : "Needs Search Console",
    },
    { key: "seen", label: "Shown in searches", done: false, detail: i.google ? "Usually follows within weeks" : "Needs Search Console" },
    { key: "visitor", label: "First visitor", done: false, detail: i.google ? "Often in month 2 or 3" : "Needs Search Console" },
  ];
  const current = steps.findIndex((s) => !s.done);

  let title: string;
  let say: string;
  if (!live) {
    title = i.writing ? "I'm writing your first article" : i.nextAt ? `Your first article starts ${onDay(i.nextAt, i.now)}` : "Your first article is coming up";
    say = "Research, writing, a check of every fact, then it goes live on your site. After that Google needs a little time to pick it up, and this is where you'll watch it happen.";
  } else if (!i.google) {
    title = "Connect Google to see who it sends you";
    say = `Your ${several ? "articles are" : "article is"} live either way. With Search Console connected I can tell you when Google picks ${several ? "them" : "it"} up, how often it shows ${several ? "them" : "it"}, and who clicks.`;
  } else if (!found) {
    title = several ? "Google is picking up your articles" : "Google is picking up your first article";
    say = `${several ? "The first one" : "It"} went live ${ago(i.firstLive!.at, i.now)}. A new page usually takes a few days to a few weeks to show up on Google, and Google's own numbers run two to three days behind. Nothing here needs you.`;
  } else {
    title = several ? "Google has your articles. Searches come next." : "Google has your article. Searches come next.";
    say = `Google added ${several ? "the first one" : "it"} to its results ${ago(i.indexedAt!, i.now)}. Next it tries ${several ? "them" : "it"} out in real searches, and those show up here two to three days after they happen. Nothing here needs you.`;
  }
  return { title, say, steps, current: current < 0 ? steps.length - 1 : current };
}
