import { db } from "./db";
import { firstImpressionsEmail, milestoneEmail, monthlySummaryEmail, type EmailParts } from "./email/templates";
import { goodNewsStopped, stopUrl } from "./email-stop";
import { decide, LADDER, QUIET_GAP_DAYS, tally, topArticle, type ArticleDay, type Crossing } from "./milestones";
import { captureServer } from "./posthog-server";
import { publishTarget, writerMode, type Project } from "./projects";
import { quietUntil } from "./quiet-days";
import { sitePath } from "./site-root";

// The emails that tell an owner it's working (owner, 2026-12-09), after
// "your first article is live" (first-article-email.ts):
//
//  - "Google is showing your article": once per site, the first time Search
//    Console shows one of our articles in the results.
//  - A milestone (owner, 2026-12-11): the first click from Google, then 10,
//    100, 1,000... clicks and 1,000, 10,000... times shown. Once per
//    milestone per site; which one goes out, and when none does, is
//    milestones.ts.
//  - "Your <month> on <site>": once a month, and only when there is something
//    to show (a new article, or the site seen on Google). A quiet month
//    sends nothing.
//
// All carry a "Stop these updates" link and the one-click List-Unsubscribe
// header (email-stop.ts); an owner who used either gets none of them again.
//
// Good news only. None of them ever asks the owner to fix or connect
// anything (the never-email-users-to-fix rule): a site without Search Console
// gets the article count and no Google numbers, never a nudge. And none of
// them sells anything: with an upgrade line in it, an account update becomes
// an advertisement in law.
//
// No more than one a day per site (sendGoodNews below), no more than one
// celebration a week per owner, and none on a site's quiet days
// (quiet-days.ts): an owner who keeps Shabbat is not pinged on it.
//
// They run from the daily-ranks cron, right after the day's Search Console
// snapshot lands in gsc_stats (one row per site per day, top 100 pages each).
// Best-effort end to end: nothing here throws, and a failed send is retried
// the next day because only a sent email is recorded.
//
// Sent from CUSTOMER_EMAIL_FROM through Resend; with either unset, nobody is
// emailed and nothing is recorded.

const RESEND_URL = "https://api.resend.com/emails";
const FIRST_SEEN_WINDOW_DAYS = 14;

type Site = Pick<Project, "id" | "slug" | "domain" | "owner_user_id" | "publish_target" | "hosted_rewrite_live_at" | "writer_mode"> & {
  site_path?: string | null;
  /** Carries quiet_days (quiet-days.ts). */
  content_prefs?: unknown;
};

type Article = { title: string; url: string };
type PageRow = { page?: string; impressions?: number; clicks?: number };

/** One spelling per address, so a GSC page and a published_url compare equal. */
function norm(u: string): string {
  return u
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "");
}

/** A hosted blog's articles reach readers only once its forwarding is
 *  verified live: until then, a link in an email could be a 404 on their own
 *  domain. Repo sites publish into the site itself. */
function articlesReachable(p: Site): boolean {
  return publishTarget(p) !== "hosted" || Boolean(p.hosted_rewrite_live_at);
}

function siteName(p: Site): string {
  return p.domain ? `${p.domain}${sitePath(p)}` : p.slug;
}

/** Already recorded? Unsure counts as yes: a missing email beats a second one. */
async function recorded(event: string, projectId: string, month?: string): Promise<boolean> {
  let q = db().from("app_events").select("id").eq("event", event).eq("props->>project_id", projectId);
  if (month) q = q.eq("props->>month", month);
  const { data, error } = await q.limit(1);
  return Boolean(error) || Boolean(data?.length);
}

/** Every article of ours that is live now, keyed by its normalised address. */
async function liveArticles(projectId: string): Promise<Map<string, Article> | null> {
  const { data, error } = await db()
    .from("article_drafts")
    .select("title, published_url")
    .eq("project_id", projectId)
    .eq("status", "published")
    .not("published_url", "is", null);
  if (error) return null;
  const out = new Map<string, Article>();
  for (const r of (data ?? []) as Array<{ title: string | null; published_url: string }>) {
    out.set(norm(r.published_url), { title: r.title?.trim() || "Your article", url: r.published_url });
  }
  return out;
}

async function ownerEmail(userId: string): Promise<string | null> {
  const { data } = await db().auth.admin.getUserById(userId);
  return data?.user?.email ?? null;
}

async function send(to: string, mail: EmailParts, slug: string): Promise<boolean> {
  const res = await fetch(RESEND_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: process.env.CUSTOMER_EMAIL_FROM, to, ...mail }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) console.warn(`[good-news-email] ${slug}: Resend answered ${res.status}`);
  return res.ok;
}

/** Our writer's sites only: an agent-mode site writes its own articles (and
 *  those owners were left untouched by the hosted pivot), so "your month"
 *  from us would be news about somebody else's work. */
function canEmail(p: Site): p is Site & { owner_user_id: string } {
  return Boolean(process.env.CUSTOMER_EMAIL_FROM && process.env.RESEND_API_KEY && p.owner_user_id && writerMode(p) === "hosted");
}

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

// ---- "Google is showing your article" ---------------------------------------

/**
 * Once per site. "First" = the earliest gsc_stats day on which any of our
 * live articles had an impression. A site whose first sighting is older than
 * two weeks (it was already showing before this email existed) is marked
 * done silently, so nobody gets "news" from last summer.
 */
export async function checkFirstImpressions(project: Site, today = new Date()): Promise<string> {
  try {
    if (!canEmail(project)) return "skipped: no sender, owner or hosted writer";
    if (!articlesReachable(project)) return "skipped: blog not live yet";
    if (quietUntil(project, today)) return "quiet day";
    if (await recorded("first_impressions_noted", project.id)) return "done before";
    if (await goodNewsStopped(project.owner_user_id)) return "owner stopped these emails";

    const articles = await liveArticles(project.id);
    if (!articles?.size) return "skipped: no live articles";

    const { data, error } = await db()
      .from("gsc_stats")
      .select("date, top_pages")
      .eq("project_id", project.id)
      .order("date", { ascending: true });
    if (error) return `skipped: ${error.message}`;

    let firstDate: string | null = null;
    const totals = new Map<string, number>();
    for (const row of (data ?? []) as Array<{ date: string; top_pages: PageRow[] | null }>) {
      for (const pg of row.top_pages ?? []) {
        const key = pg.page ? norm(pg.page) : "";
        const imp = pg.impressions ?? 0;
        if (imp <= 0 || !articles.has(key)) continue;
        firstDate ??= row.date;
        totals.set(key, (totals.get(key) ?? 0) + imp);
      }
    }
    if (!firstDate) return "nothing yet";

    const ageDays = (today.getTime() - Date.parse(`${firstDate}T00:00:00Z`)) / 86_400_000;
    if (ageDays > FIRST_SEEN_WINDOW_DAYS) {
      await captureServer(project.owner_user_id, "first_impressions_noted", { project_id: project.id, emailed: false, first_date: firstDate });
      return `already showing since ${firstDate}, marked without an email`;
    }

    // The article Google has shown most, with its count so far.
    const [key, impressions] = [...totals.entries()].sort((a, b) => b[1] - a[1])[0];
    const article = articles.get(key)!;
    const to = await ownerEmail(project.owner_user_id);
    if (!to) return "skipped: owner has no email";

    const { backendBaseUrl } = await import("./pipeline-pack");
    const dashboard = await backendBaseUrl();
    const domain = siteName(project);
    const seen = plural(impressions, "time", "times");
    const sent = await send(to, firstImpressionsEmail({ base: dashboard, domain, title: article.title, url: article.url, impressions, dashboard, stopUrl: stopUrl(dashboard, project.owner_user_id) }), project.slug);
    if (!sent) return "send failed, retrying tomorrow";
    await captureServer(project.owner_user_id, "first_impressions_noted", { project_id: project.id, emailed: true, first_date: firstDate });
    return `sent (${seen})`;
  } catch (e) {
    console.warn(`[good-news-email] ${project.slug}: ${e instanceof Error ? e.message : String(e)}`);
    return `skipped: ${e instanceof Error ? e.message : String(e)}`;
  }
}

// ---- Milestones: first click, 100 clicks, 1,000 times shown... --------------

const MILESTONE_EVENT = "milestone_noted";
const GSC_PAGE = 1000;

/** Every Search Console day of the site, cut down to our own live articles.
 *  Paged: a site keeps one row a day, and the default answer stops at 1,000. */
async function articleDays(projectId: string, articles: Map<string, Article>): Promise<ArticleDay[] | null> {
  const out: ArticleDay[] = [];
  for (let from = 0; ; from += GSC_PAGE) {
    const { data, error } = await db()
      .from("gsc_stats")
      .select("date, top_pages")
      .eq("project_id", projectId)
      .order("date", { ascending: true })
      .range(from, from + GSC_PAGE - 1);
    if (error) return null;
    const rows = (data ?? []) as Array<{ date: string; top_pages: PageRow[] | null }>;
    for (const row of rows) {
      const pages: ArticleDay["pages"] = [];
      for (const pg of row.top_pages ?? []) {
        const key = pg.page ? norm(pg.page) : "";
        if (!articles.has(key)) continue;
        pages.push({ key, clicks: pg.clicks ?? 0, impressions: pg.impressions ?? 0 });
      }
      if (pages.length) out.push({ date: row.date, pages });
    }
    if (rows.length < GSC_PAGE) return out;
  }
}

/** The milestones already recorded for this site, emailed or not. */
async function notedMilestones(projectId: string): Promise<Set<string> | null> {
  const { data, error } = await db().from("app_events").select("props").eq("event", MILESTONE_EVENT).eq("props->>project_id", projectId).limit(1000);
  if (error) return null;
  const out = new Set<string>();
  for (const r of (data ?? []) as Array<{ props: { milestone?: string } | null }>) {
    if (r.props?.milestone) out.add(r.props.milestone);
  }
  return out;
}

/** Did this owner get a celebration email (a milestone, or "Google is showing
 *  your article") in the last week, for any of their sites? Unsure counts as
 *  yes. */
async function celebratedLately(userId: string, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - QUIET_GAP_DAYS * 86_400_000).toISOString();
  const { data, error } = await db()
    .from("app_events")
    .select("id")
    .in("event", [MILESTONE_EVENT, "first_impressions_noted"])
    .eq("distinct_id", userId)
    .eq("props->>emailed", "true")
    .gte("at", since)
    .limit(1);
  return Boolean(error) || Boolean(data?.length);
}

/** Record a milestone. Returns the row's id, or null when it could not be
 *  written. Straight to app_events and not through captureServer, because
 *  that one swallows a failed insert, and here the row is what stops a
 *  second email. */
async function noteMilestone(userId: string, projectId: string, c: Crossing, emailed: boolean, extra: Record<string, unknown> = {}): Promise<number | null> {
  const { data, error } = await db()
    .from("app_events")
    .insert({ distinct_id: userId, event: MILESTONE_EVENT, props: { project_id: projectId, milestone: c.key, emailed, crossed_on: c.crossedOn, ...extra } })
    .select("id")
    .single();
  if (error) {
    console.warn(`[good-news-email] could not record ${c.key}: ${error.message}`);
    return null;
  }
  return (data as { id: number }).id;
}

/**
 * At most one milestone email for the site today (the rules are
 * milestones.ts). Rungs a site had already reached when these emails
 * shipped are recorded without an email: only what happens from then on is
 * news.
 *
 * The record is written BEFORE the send and taken back if the send fails:
 * a milestone that cannot be recorded is never emailed, so a database
 * hiccup cannot turn into the same celebration every morning.
 */
export async function checkMilestones(project: Site, today = new Date()): Promise<string> {
  try {
    if (!canEmail(project)) return "skipped: no sender, owner or hosted writer";
    if (!articlesReachable(project)) return "skipped: blog not live yet";
    if (quietUntil(project, today)) return "quiet day";
    if (await goodNewsStopped(project.owner_user_id)) return "owner stopped these emails";

    const noted = await notedMilestones(project.id);
    if (!noted) return "skipped: could not read what was sent before";
    if (LADDER.every((m) => noted.has(m.key))) return "all done";

    const articles = await liveArticles(project.id);
    if (!articles?.size) return "skipped: no live articles";
    const days = await articleDays(project.id, articles);
    if (!days) return "skipped: could not read Search Console days";

    const { totals, perArticle, crossed } = tally(days);
    const { send: pick, outranked, stale } = decide(crossed, noted, today);
    const owner = project.owner_user_id;

    for (const c of stale) await noteMilestone(owner, project.id, c, false, { why: "reached before, or old news" });
    const marked = stale.length ? `, ${stale.length} old marked` : "";
    if (!pick) return stale.length ? `nothing new${marked}` : "nothing yet";
    if (await celebratedLately(owner, today)) return `waiting: one celebration a week (${pick.key})${marked}`;

    const top = topArticle(perArticle, pick.kind);
    const article = top ? articles.get(top.key) : null;
    const to = await ownerEmail(owner);
    if (!article || !to) return `skipped: ${article ? "owner has no email" : "no article to show"}`;

    const claim = await noteMilestone(owner, project.id, pick, true, { clicks: totals.clicks, impressions: totals.impressions });
    if (claim === null) return "skipped: could not record it, so not sent";

    const { backendBaseUrl } = await import("./pipeline-pack");
    const dashboard = await backendBaseUrl();
    const mail = milestoneEmail({
      base: dashboard,
      domain: siteName(project),
      kind: pick.kind,
      threshold: pick.threshold,
      clicks: totals.clicks,
      impressions: totals.impressions,
      title: article.title,
      url: article.url,
      dashboard,
      stopUrl: stopUrl(dashboard, owner),
    });
    let sent = false;
    try {
      sent = await send(to, mail, project.slug);
    } catch (e) {
      console.warn(`[good-news-email] ${project.slug}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!sent) {
      // Not sent: take the record back so tomorrow's run tries again. If even
      // that fails the owner misses one email, which beats getting it twice.
      await db().from("app_events").delete().eq("id", claim);
      return "send failed, retrying tomorrow";
    }

    // The email showed both totals, so the smaller news that came with it is
    // told. Mark it, or it would go out as its own email next week.
    for (const c of outranked) await noteMilestone(owner, project.id, c, false, { why: `sent with ${pick.key}` });
    return `sent (${pick.key})${marked}`;
  } catch (e) {
    console.warn(`[good-news-email] ${project.slug}: ${e instanceof Error ? e.message : String(e)}`);
    return `skipped: ${e instanceof Error ? e.message : String(e)}`;
  }
}

// ---- "Your <month> on <site>" -----------------------------------------------

const MONTHLY_FROM_DAY = 4; // Search Console runs 2-3 days behind
const MONTHLY_TO_DAY = 12; // a site that missed the window waits for next month
const MONTHLY_LIST = 3;

/**
 * Last month's summary, sent once between the 4th and the 12th. Something to
 * show = at least one new article, or a site with our articles seen on
 * Google. Google numbers are the whole site's Search Console totals for the
 * month, so they match the dashboard.
 */
export async function maybeSendMonthlySummary(project: Site, now = new Date()): Promise<string> {
  try {
    const day = now.getUTCDate();
    if (day < MONTHLY_FROM_DAY || day > MONTHLY_TO_DAY) return "not the week";
    if (!canEmail(project)) return "skipped: no sender, owner or hosted writer";
    if (!articlesReachable(project)) return "skipped: blog not live yet";
    if (quietUntil(project, now)) return "quiet day";

    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const month = start.toISOString().slice(0, 7);
    const monthName = start.toLocaleString("en-US", { month: "long", timeZone: "UTC" });
    if (await recorded("monthly_summary_emailed", project.id, month)) return "done before";
    if (await goodNewsStopped(project.owner_user_id)) return "owner stopped these emails";

    const { data: fresh, error: freshErr } = await db()
      .from("article_drafts")
      .select("title, published_url")
      .eq("project_id", project.id)
      .eq("status", "published")
      .not("published_url", "is", null)
      .gte("published_at", start.toISOString())
      .lt("published_at", end.toISOString())
      .order("published_at", { ascending: false });
    if (freshErr) return `skipped: ${freshErr.message}`;
    const published = (fresh ?? []) as Array<{ title: string | null; published_url: string }>;

    const articles = await liveArticles(project.id);
    if (!articles) return "skipped: could not read articles";
    // The site's own Search Console totals for the month, the same numbers
    // the dashboard shows. Counting only article_drafts pages here told a
    // site with 612 clicks it had 1 (2026-12-10): articles published before
    // the hosted writer, or adopted, live in `pages`, and top_pages is capped
    // at 100 a day anyway.
    const { data: days, error: gscErr } = await db()
      .from("gsc_stats")
      .select("impressions, clicks")
      .eq("project_id", project.id)
      .gte("date", start.toISOString().slice(0, 10))
      .lt("date", end.toISOString().slice(0, 10));
    if (gscErr) return `skipped: ${gscErr.message}`;
    let impressions = 0;
    let clicks = 0;
    for (const row of (days ?? []) as Array<{ impressions: number | null; clicks: number | null }>) {
      impressions += row.impressions ?? 0;
      clicks += row.clicks ?? 0;
    }
    // Site numbers alone are news only for a site that has our articles.
    const google = impressions > 0 && (published.length > 0 || articles.size > 0) ? { impressions, clicks } : null;
    if (!published.length && !google) return "nothing to show";

    const to = await ownerEmail(project.owner_user_id);
    if (!to) return "skipped: owner has no email";
    const { backendBaseUrl } = await import("./pipeline-pack");
    const dashboard = await backendBaseUrl();
    const domain = siteName(project);
    const list = published.slice(0, MONTHLY_LIST).map((r) => ({ title: r.title?.trim() || "Your article", url: r.published_url }));

    const sent = await send(
      to,
      monthlySummaryEmail({ base: dashboard, domain, month: monthName, articles: list, published: published.length, google, dashboard, stopUrl: stopUrl(dashboard, project.owner_user_id) }),
      project.slug,
    );
    if (!sent) return "send failed, retrying tomorrow";
    await captureServer(project.owner_user_id, "monthly_summary_emailed", { project_id: project.id, month, published: published.length, impressions, clicks });
    return `sent (${published.length} new, ${impressions} views)`;
  } catch (e) {
    console.warn(`[good-news-email] ${project.slug}: ${e instanceof Error ? e.message : String(e)}`);
    return `skipped: ${e instanceof Error ? e.message : String(e)}`;
  }
}

// ---- One a day ----------------------------------------------------------------

/**
 * The day's good news for one site: at most ONE email. In order, "Google is
 * showing your article", a milestone, the monthly recap; whichever goes out
 * first makes the others wait for tomorrow's run (the recap's window spans a
 * week, a milestone stays fresh for two).
 */
export async function sendGoodNews(project: Site, now = new Date()): Promise<{ firstImpressions: string; milestone: string; monthly: string }> {
  const firstImpressions = await checkFirstImpressions(project, now);
  let sent = firstImpressions.startsWith("sent");
  const milestone = sent ? "waits a day" : await checkMilestones(project, now);
  sent ||= milestone.startsWith("sent");
  const monthly = sent ? "waits a day" : await maybeSendMonthlySummary(project, now);
  return { firstImpressions, milestone, monthly };
}
