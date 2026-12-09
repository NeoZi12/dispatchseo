import { db } from "./db";
import { firstImpressionsHtml, monthlySummaryHtml } from "./email/templates";
import { captureServer } from "./posthog-server";
import { publishTarget, writerMode, type Project } from "./projects";
import { sitePath } from "./site-root";

// The two emails that tell an owner it's working (owner, 2026-12-09), after
// "your first article is live" (first-article-email.ts):
//
//  - "Google is showing your article": once per site, the first time Search
//    Console shows one of our articles in the results.
//  - "Your <month> on <site>": once a month, and only when there is something
//    to show (a new article, or our articles seen on Google). A quiet month
//    sends nothing.
//
// Good news only. Neither email ever asks the owner to fix or connect
// anything (the never-email-users-to-fix rule): a site without Search Console
// gets the article count and no Google numbers, never a nudge.
//
// Both run from the daily-ranks cron, right after the day's Search Console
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

async function send(to: string, subject: string, text: string, html: string, slug: string): Promise<boolean> {
  const res = await fetch(RESEND_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: process.env.CUSTOMER_EMAIL_FROM, to, subject, text, html }),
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
    if (await recorded("first_impressions_noted", project.id)) return "done before";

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
    const sent = await send(
      to,
      `Google is showing your article on ${domain}`,
      `Hi,\n\n` +
        `People searching on Google have seen this article from ${domain} in their results ${seen} so far:\n\n` +
        `${article.title}\n${article.url}\n\n` +
        `That was the slow part. A new page often waits weeks before Google shows it to anyone. ` +
        `Clicks usually follow as the article moves up the results.\n\n` +
        `Your dashboard: ${dashboard}\n\n` +
        `DispatchSEO`,
      firstImpressionsHtml({ base: dashboard, domain, title: article.title, url: article.url, impressions, dashboard }),
      project.slug,
    );
    if (!sent) return "send failed, retrying tomorrow";
    await captureServer(project.owner_user_id, "first_impressions_noted", { project_id: project.id, emailed: true, first_date: firstDate });
    return `sent (${seen})`;
  } catch (e) {
    console.warn(`[good-news-email] ${project.slug}: ${e instanceof Error ? e.message : String(e)}`);
    return `skipped: ${e instanceof Error ? e.message : String(e)}`;
  }
}

// ---- "Your <month> on <site>" -----------------------------------------------

const MONTHLY_FROM_DAY = 4; // Search Console runs 2-3 days behind
const MONTHLY_TO_DAY = 12; // a site that missed the window waits for next month
const MONTHLY_LIST = 5;

/**
 * Last month's summary, sent once between the 4th and the 12th. Something to
 * show = at least one new article, or our articles seen on Google. Google
 * numbers cover every live article we wrote for the site, not only the
 * month's new ones, since older articles are what climb.
 */
export async function maybeSendMonthlySummary(project: Site, now = new Date()): Promise<string> {
  try {
    const day = now.getUTCDate();
    if (day < MONTHLY_FROM_DAY || day > MONTHLY_TO_DAY) return "not the week";
    if (!canEmail(project)) return "skipped: no sender, owner or hosted writer";
    if (!articlesReachable(project)) return "skipped: blog not live yet";

    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const month = start.toISOString().slice(0, 7);
    const monthName = start.toLocaleString("en-US", { month: "long", timeZone: "UTC" });
    if (await recorded("monthly_summary_emailed", project.id, month)) return "done before";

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
    const { data: days, error: gscErr } = await db()
      .from("gsc_stats")
      .select("top_pages")
      .eq("project_id", project.id)
      .gte("date", start.toISOString().slice(0, 10))
      .lt("date", end.toISOString().slice(0, 10));
    if (gscErr) return `skipped: ${gscErr.message}`;
    let impressions = 0;
    let clicks = 0;
    for (const row of (days ?? []) as Array<{ top_pages: PageRow[] | null }>) {
      for (const pg of row.top_pages ?? []) {
        if (!pg.page || !articles.has(norm(pg.page))) continue;
        impressions += pg.impressions ?? 0;
        clicks += pg.clicks ?? 0;
      }
    }
    const google = impressions > 0 ? { impressions, clicks } : null;
    if (!published.length && !google) return "nothing to show";

    const to = await ownerEmail(project.owner_user_id);
    if (!to) return "skipped: owner has no email";
    const { backendBaseUrl } = await import("./pipeline-pack");
    const dashboard = await backendBaseUrl();
    const domain = siteName(project);
    const list = published.slice(0, MONTHLY_LIST).map((r) => ({ title: r.title?.trim() || "Your article", url: r.published_url }));

    const head = published.length
      ? plural(published.length, "new article", "new articles")
      : `seen on Google ${plural(impressions, "time", "times")}`;
    const text =
      `Hi,\n\n` +
      `Here's ${monthName} on ${domain}.\n\n` +
      (published.length ? `${plural(published.length, "new article", "new articles")}:\n` + list.map((a) => `- ${a.title}\n  ${a.url}`).join("\n") + "\n\n" : "") +
      (google
        ? `Google showed your articles ${plural(impressions, "time", "times")}` + (clicks > 0 ? ` and sent ${plural(clicks, "visit", "visits")} to them` : "") + `.\n\n`
        : "") +
      `Your dashboard: ${dashboard}\n\n` +
      `DispatchSEO`;

    const sent = await send(
      to,
      `${domain} in ${monthName}: ${head}`,
      text,
      monthlySummaryHtml({ base: dashboard, domain, month: monthName, articles: list, published: published.length, google, dashboard }),
      project.slug,
    );
    if (!sent) return "send failed, retrying tomorrow";
    await captureServer(project.owner_user_id, "monthly_summary_emailed", { project_id: project.id, month, published: published.length, impressions, clicks });
    return `sent (${head})`;
  } catch (e) {
    console.warn(`[good-news-email] ${project.slug}: ${e instanceof Error ? e.message : String(e)}`);
    return `skipped: ${e instanceof Error ? e.message : String(e)}`;
  }
}
