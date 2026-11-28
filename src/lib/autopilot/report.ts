import { unstable_cache } from "next/cache";
import { thinNote, WIDER_SEARCH_TAG } from "./research";
import { db } from "@/lib/db";
import { isFreePlan, planGate, primeProjectHint, projectPlan } from "@/lib/billing";
import { credsForProject } from "@/lib/dataforseo";
import { loadSiteProfile } from "@/lib/site-profile";
import { normalizeContentPrefs } from "@/lib/content-prefs";
import { aggregatePageTraffic, aggregateQueries, normalizePageUrl, type GscPageStat, type GscQueryStat, type PageTraffic } from "@/lib/metrics";
import { getProjectById, publishTarget, writerMode, type Project } from "@/lib/projects";
import { reachableArticleUrl } from "@/lib/hosted-blog";
import { backendBaseUrl } from "@/lib/pipeline-pack";
import { deltaPct, monthStartUtc } from "./math";
import { blockedTopicsOf } from "./prefs";
import { weekUsage } from "./scheduler";
import { monthCount, monthUsage, weekUsageSince } from "./usage";
import { staleSitemap } from "@/lib/gsc-sitemaps";
import { ownerFactsOf } from "@/lib/content-prefs";
import { sortIdeas, type RankableIdea } from "./idea-order";

// The autopilot report: the ONE data shape the hosted dashboard renders and
// the get_autopilot MCP tool returns (the parity rule, satisfied by
// construction - both doors call this function). Read-only; every number here
// is derived from rows other modules write.

export type AutopilotArticleStatus =
  | "writing"
  | "verifying"
  | "scheduled"
  | "published"
  | "failed"
  | "needs_setup"
  /** Written and waiting for the owner's Publish (review before
   *  publishing, article-review.ts). */
  | "review";

export type AutopilotArticle = {
  /** The article_drafts id. EMPTY STRING for a run that has not produced a
   *  draft yet (still writing, or failed before handoff) - key such rows by
   *  runId. "page:<pages.id>" for an article published before autopilot
   *  (source "agent"). */
  draftId: string;
  /** Who wrote it: the hosted writer, or the site's coding agent before the
   *  switch to autopilot (a `pages` row with no draft behind it). */
  source: "writer" | "agent";
  runId: string | null;
  title: string;
  keyword: string | null;
  status: AutopilotArticleStatus;
  /** The writer stage while a run is in flight (pick/research/plan/write/verify). */
  stage: string | null;
  url: string | null;
  publishedAt: string | null;
  createdAt: string;
  costUsd: number;
  /** The plan's information gain: what this article has that page one lacks. */
  gain: string | null;
  clicks28d: number;
  impressions28d: number;
  position: number | null;
  error: string | null;
  /** The writer run's own status, when there is a run: "failed" is the only
   *  state a retry makes sense from (a rejected draft's run is "done"). */
  runStatus: "running" | "done" | "failed" | null;
  /** Why a failed run failed (stage_outputs.failure_kind): "content" = the
   *  writer set the idea aside on purpose, so "Try again" would only pay for
   *  the same refusal; "infra" = a vendor fault; null = neither recorded. */
  failureKind: "infra" | "content" | null;
  /** The pull request a repo-route article went out as, and whether it is
   *  merged. An open one is "waiting for a merge on GitHub" - the article
   *  page shows the link instead of "Publishing" forever (audit H1). */
  prUrl: string | null;
  prMerged: boolean;
};

export type AutopilotReport = {
  mode: "hosted" | "agent";
  paused: { at: string; reason: string } | null;
  /** free: the site is on the free tier (billing.ts isFreePlan) - the one
   *  rule the dashboard locks by and the blog credit shows by. */
  plan: {
    tier: string;
    /** The internal weekly pace of the site's monthly number (site-shares
     *  paceFor) - never the plan's promise; articlesPerMonth is. */
    articlesPerWeek: number;
    /** This site's articles this month (billing.ts projectPlan): its share
     *  of the owner's pool, the free plan's number, or null where there is
     *  no monthly number (self-host, unbilled, the operator's override). */
    articlesPerMonth: number | null;
    status: string;
    free: boolean;
  };
  nextArticleAt: string | null;
  /** Kept for compatibility with readers of the pre-pool shape. The week's
   *  quota only paces the month (thisMonth); nothing should show it as the
   *  number of articles the plan buys. */
  thisWeek: { published: number; inFlight: number; quota: number };
  /** The site's month as the month gate counts it (usage.ts monthAllowance),
   *  UTC calendar month. */
  thisMonth: {
    /** Articles counted against this site's month: published, in progress,
     *  and failed after the topic was picked. What `share` is compared to. */
    used: number;
    published: number;
    inFlight: number;
    /** Same as plan.articlesPerMonth. 0 on a paid plan = none of the pool
     *  goes to this site this month (see `covered`). */
    share: number | null;
    /** The owner's articles a month across every covered site; null = no
     *  pool (free, self-host, unbilled, the operator's override). */
    pool: number | null;
    /** The owner's count this month across the pool (deleted sites' carry
     *  included); null without a pool or when it could not be read. */
    ownerUsed: number | null;
    /** Whether the owner's plan covers this site (billing.ts planGate);
     *  null without a pool. A covered site with share 0 is getting none of
     *  the pool this month, not a lapsed plan. */
    covered: boolean | null;
  };
  articles: AutopilotArticle[];
  /** True only when the list really is a slice (the query or display cap
   *  was hit), so a headline may say "N+"; otherwise N is the real count. */
  articlesTruncated: boolean;
  traffic: {
    days: Array<{ date: string; clicks: number; impressions: number }>;
    clicks28d: number;
    impressions28d: number;
    deltaClicksPct: number | null;
    topQueries: Array<{ query: string; clicks: number; impressions: number; position: number }>;
  };
  ideas: {
    approved: number;
    nextTitles: string[];
    /** Queued ideas research found through its wider search (thin-market
     *  rung 4: extra seeds from the site's profile, every idea still with a
     *  measured volume and KD), told by their rationale tag. */
    wider: number;
    /** The one-line explanation for a thin market, or null. */
    note: string | null;
    /** When research last ran (projects.last_research_at). With approved 0,
     *  a recent run means "no winnable keywords found yet", not "not run". */
    lastResearchAt: string | null;
  };
  setup: {
    google: boolean;
    publish: "github" | "wordpress" | "hosted" | "manual" | "none";
    hostedLive: boolean | null;
    profile: boolean;
    keywordSource: boolean;
    /** The forwarding pull request we opened (hosted blog), "manual" when
     *  the host needs the owner's own rule, null when none. */
    rewritePrUrl: string | null;
    /** The crawl gave up on the site (a bot wall, a login, a site that
     *  answers nothing to a server) and no profile exists: only the owner
     *  can describe the site now (Settings > General). */
    siteUnreadable: boolean;
    /** Google has not read the site's sitemap in 14+ days (or ever); we
     *  resubmitted it. needsAccess: the resubmit was refused - the owner must
     *  give the Search Console connection Full permission. null = fine or
     *  unknown. */
    sitemap: { lastReadAt: string | null; url: string; needsAccess: boolean } | null;
  };
  controls: {
    brand: { name: string; tagline: string; short: string; long: string; categories: string[] };
    tone: string;
    blockedTopics: string[];
    author: { name: string | null; bio: string | null; url: string | null };
    /** The owner's own facts (content_prefs.owner_facts). */
    ownerFacts: string[];
  };
  spend: { monthUsd: number };
};

type RunRow = {
  id: string;
  suggestion_id: string | null;
  keyword: string | null;
  title_hint: string | null;
  stage: string;
  status: string;
  draft_id: string | null;
  error: string | null;
  cost_usd: number | string;
  created_at: string;
  updated_at: string;
  failure_kind: string | null;
};

type DraftRow = {
  id: string;
  title: string;
  primary_keyword: string | null;
  status: string;
  published_url: string | null;
  published_at: string | null;
  created_at: string;
  cost_usd: number | string;
  pr_url: string | null;
  pr_merged_at: string | null;
  plan: { gain?: { type?: string; where?: string } } | null;
};

// The list holds every writer article and every earlier guide; the writer's
// own rows are read in a bounded window, the merged list is capped higher.
const DRAFT_LIMIT = 100;
const ARTICLE_LIMIT = 300;

/** Tag on every cached Google-derived read for a project; a GSC sync (or
 *  anything else that changes Google numbers) can revalidateTag it. */
export const gscTag = (projectId: string) => `gsc:${projectId}`;

/** The last 28 days of Google's per-page and per-search numbers, folded to
 *  what the report shows. The raw rows are ~450 KB (a top-100 pages and
 *  top-100 searches list per day) and change only when Google syncs, so the
 *  FOLDED result is cached for 10 minutes - never the raw rows, never past
 *  a failed read (unstable_cache doesn't store a throw). */
function gsc28Folded(projectId: string) {
  return unstable_cache(
    async () => {
      const res = await db().from("gsc_stats").select("date, top_queries, top_pages").eq("project_id", projectId).order("date", { ascending: false }).limit(28);
      if (res.error) throw new Error(`could not read searches: ${res.error.message}`);
      const rows = (res.data ?? []) as { date: string; top_queries: GscQueryStat[] | null; top_pages: GscPageStat[] | null }[];
      return {
        pages: [...aggregatePageTraffic(rows)] as Array<[string, PageTraffic]>,
        topQueries: aggregateQueries(rows, 10).map((q) => ({ ...q, position: q.position == null ? 0 : Math.round(q.position * 10) / 10 })),
      };
    },
    ["autopilot-gsc28", projectId],
    { revalidate: 600, tags: [gscTag(projectId)] },
  )();
}
const CHART_DAYS = 90;

/** The status one article shows, from its run and its draft (spec A5). Once a
 *  draft exists it is the truth; before that, the run is. */
export function articleStatus(run: Pick<RunRow, "status" | "stage"> | null, draft: Pick<DraftRow, "status"> | null): AutopilotArticleStatus {
  if (draft) {
    switch (draft.status) {
      case "published": return "published";
      // A repo removal waiting on its pull request (article-owner.ts): the
      // page is still up, so it is still Live here; its own page says more.
      case "removing": return "published";
      case "blocked_setup": return "needs_setup";
      case "review": return "review";
      case "rejected": return "failed";
      default: return "scheduled"; // submitted / accepted / finished
    }
  }
  if (run?.status === "failed") return "failed";
  if (run && (run.stage === "write" || run.stage === "verify")) return "verifying";
  return "writing";
}

function gainText(plan: DraftRow["plan"]): string | null {
  const g = plan?.gain;
  if (!g?.where && !g?.type) return null;
  const kind = g.type ? g.type.replace(/_/g, " ") : null;
  return [kind, g.where].filter(Boolean).join(": ");
}

function monthStartIso(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

/** The site's month in its plan (multi-site plans, 2026-11-11): its share,
 *  what it used, and - where the owner has a pool - the pool, the owner's
 *  count across sites and whether this site is covered at all. The same
 *  reads the month gate makes (usage.ts monthUsage), memoized per request,
 *  so the report and the gate never disagree. Display-only: a read error
 *  shows the site's count as zero and the owner's as unknown, never throws. */
async function monthSummary(project: Project, now: Date): Promise<AutopilotReport["thisMonth"]> {
  const [plan, site] = await Promise.all([projectPlan(project.id), weekUsageSince(project.id, monthStartUtc(now).toISOString())]);
  // The month gate's own count: on a pooled plan failed runs do not use the
  // month (usage.ts monthCount); without a pool, the count as it always was.
  const used = monthCount(site, plan.poolPerMonth != null);
  const base = { used, published: site.published, inFlight: site.inFlight, share: plan.articlesPerMonth, pool: plan.poolPerMonth };
  if (plan.poolPerMonth == null || !project.owner_user_id) return { ...base, ownerUsed: null, covered: null };
  const [owner, gate] = await Promise.all([monthUsage(project.id, project.owner_user_id, now), planGate(project.id)]);
  return { ...base, ownerUsed: "readError" in owner ? null : owner.ownerCount, covered: gate.allowed };
}

export async function getAutopilotReport(projectId: string, opts: { project?: Project | null } = {}): Promise<AutopilotReport> {
  // The dashboard already holds the active project's row; re-reading it
  // here put one round trip in front of everything below on every page.
  const project = opts.project && opts.project.id === projectId ? opts.project : await getProjectById(projectId);
  if (!project) throw new Error("no such project");
  // The plan and usage reads below take the row's facts from here instead
  // of re-reading them one column at a time (billing.ts projectHint).
  primeProjectHint(project);
  const now = new Date();

  const [plan, usage, month, runsRes, draftsRes, gscLightRes, gsc28, ideas, profile, setup, spend, earlier] = await Promise.all([
    projectPlan(project.id),
    weekUsage(project.id, now),
    monthSummary(project, now),
    db()
      .from("writer_runs")
      .select("id, suggestion_id, keyword, title_hint, stage, status, draft_id, error, cost_usd, created_at, updated_at, failure_kind:stage_outputs->>failure_kind")
      .eq("project_id", project.id)
      .order("created_at", { ascending: false })
      .limit(DRAFT_LIMIT + 20),
    db()
      .from("article_drafts")
      .select("id, title, primary_keyword, status, published_url, published_at, created_at, cost_usd, pr_url, pr_merged_at, plan:validation->plan")
      .eq("project_id", project.id)
      // Discarded never went out; removed was taken down by the owner
      // (article-owner.ts). Neither is an article the list should show.
      .not("status", "in", "(discarded,removed)")
      .order("created_at", { ascending: false })
      .limit(DRAFT_LIMIT),
    // Newest first with a limit, then re-sorted: ascending + limit would pin
    // the window to the oldest days ever collected.
    db().from("gsc_stats").select("date, clicks, impressions").eq("project_id", project.id).order("date", { ascending: false }).limit(CHART_DAYS),
    gsc28Folded(project.id),
    ideaSummary(project.id),
    loadSiteProfile(project),
    setupSummary(project),
    monthSpend(project.id, now),
    earlierArticles(project.id),
  ]);

  // A failed read must surface as "the report didn't load", never as an
  // empty report: an owner shown "no articles yet" for a database hiccup
  // would reasonably conclude the product stopped working.
  for (const [what, res] of [["writer runs", runsRes], ["articles", draftsRes], ["traffic", gscLightRes]] as const) {
    if (res.error) throw new Error(`could not read ${what}: ${res.error.message}`);
  }

  // --- traffic
  const days = ((gscLightRes.data ?? []) as { date: string; clicks: number | null; impressions: number | null }[])
    .map((d) => ({ date: d.date, clicks: Number(d.clicks) || 0, impressions: Number(d.impressions) || 0 }))
    .reverse();
  const last28 = days.slice(-28);
  const prev28 = days.slice(-56, -28);
  const clicks28d = last28.reduce((s, d) => s + d.clicks, 0);
  const impressions28d = last28.reduce((s, d) => s + d.impressions, 0);
  const prevClicks = prev28.reduce((s, d) => s + d.clicks, 0);
  const pageTraffic = new Map(gsc28.pages);
  const topQueries = gsc28.topQueries;

  // --- articles: every draft, joined to its run; plus runs with no draft yet
  const runs = (runsRes.data ?? []) as RunRow[];
  const drafts = (draftsRes.data ?? []) as DraftRow[];
  const backend = await backendBaseUrl();
  const runByDraft = new Map(runs.filter((r) => r.draft_id).map((r) => [r.draft_id!, r]));
  const articles: AutopilotArticle[] = drafts.map((d) => {
    const run = runByDraft.get(d.id) ?? null;
    const t = d.published_url ? pageTraffic.get(normalizePageUrl(d.published_url)) : undefined;
    return {
      draftId: d.id,
      source: "writer" as const,
      runId: run?.id ?? null,
      title: d.title,
      keyword: d.primary_keyword,
      status: articleStatus(run, d),
      stage: null,
      url: reachableArticleUrl(project, d.published_url, backend),
      publishedAt: d.published_at,
      createdAt: d.created_at,
      costUsd: Number(run?.cost_usd ?? d.cost_usd) || 0,
      gain: gainText(d.plan),
      clicks28d: t?.clicks ?? 0,
      impressions28d: t?.impressions ?? 0,
      position: t?.avgPosition == null ? null : Math.round(t.avgPosition * 10) / 10,
      error: d.status === "rejected" ? "The article failed the quality gate." : null,
      runStatus: runStatusOf(run),
      failureKind: failureKindOf(run),
      prUrl: d.pr_url,
      prMerged: Boolean(d.pr_merged_at),
    };
  });
  const ideaStatus = await failedRunIdeaStatus(runs);
  for (const [i, r] of runs.entries()) {
    if (r.draft_id) continue;
    // A run refused at pick never became an article (nothing approved, an
    // off-topic idea parked): bookkeeping, not something to show the owner.
    if (r.status === "failed" && r.stage === "pick") continue;
    if (r.status === "done") continue;
    if (r.status === "failed" && quietFailure(r, runs.slice(0, i), ideaStatus)) continue;
    articles.push({
      draftId: "",
      source: "writer",
      runId: r.id,
      title: r.title_hint ?? r.keyword ?? "Choosing a topic",
      keyword: r.keyword,
      status: articleStatus(r, null),
      stage: r.status === "running" ? r.stage : null,
      url: null,
      publishedAt: null,
      createdAt: r.created_at,
      costUsd: Number(r.cost_usd) || 0,
      gain: null,
      clicks28d: 0,
      impressions28d: 0,
      position: null,
      error: r.status === "failed" ? r.error : null,
      runStatus: runStatusOf(r),
      failureKind: failureKindOf(r),
      prUrl: null,
      prMerged: false,
    });
  }
  // Articles from before autopilot: every guide the site's coding agent
  // published (the `pages` table), unless a writer draft already stands for
  // the same URL.
  const drafted = new Set(drafts.map((d) => d.published_url).filter(Boolean).map((u) => normalizePageUrl(u!)));
  for (const pg of earlier) {
    const key = normalizePageUrl(pg.url);
    if (drafted.has(key)) continue;
    const t = pageTraffic.get(key);
    const at = pg.published_at ?? pg.live_at ?? pg.created_at;
    articles.push({
      draftId: `page:${pg.id}`,
      source: "agent",
      runId: null,
      title: pg.title?.trim() || pg.url,
      keyword: pg.primary_keyword,
      status: "published",
      stage: null,
      url: pg.url,
      publishedAt: at,
      createdAt: at,
      costUsd: 0,
      gain: null,
      clicks28d: t?.clicks ?? 0,
      impressions28d: t?.impressions ?? 0,
      position: t?.avgPosition == null ? null : Math.round(t.avgPosition * 10) / 10,
      error: null,
      runStatus: null,
      failureKind: null,
      prUrl: null,
      prMerged: false,
    });
  }
  // Newest first by the date that matters: when it went live, else when it
  // was started.
  const when = (a: AutopilotArticle) => Date.parse(a.publishedAt ?? a.createdAt);
  articles.sort((a, b) => when(b) - when(a));

  const prefs = normalizeContentPrefs(project.content_prefs);
  return {
    mode: writerMode(project),
    paused: project.writer_paused_at ? { at: project.writer_paused_at, reason: project.writer_pause_reason ?? "Paused." } : null,
    plan: { tier: plan.tier ?? "none", articlesPerWeek: plan.articlesPerWeek, articlesPerMonth: plan.articlesPerMonth, status: plan.status, free: isFreePlan(plan) },
    nextArticleAt: project.writer_paused_at ? null : project.next_article_at,
    thisWeek: { published: usage.published, inFlight: usage.inFlight, quota: plan.articlesPerWeek },
    thisMonth: month,
    articles: articles.slice(0, ARTICLE_LIMIT),
    articlesTruncated: articles.length > ARTICLE_LIMIT || drafts.length >= DRAFT_LIMIT,
    traffic: { days, clicks28d, impressions28d, deltaClicksPct: prev28.length >= 14 ? deltaPct(clicks28d, prevClicks) : null, topQueries },
    ideas: { ...ideas, note: ideas.wider > 0 ? thinNote(project.language_code, 4, ideas.wider) : null, lastResearchAt: project.last_research_at ?? null },
    setup: { ...setup, profile: profile.fromDb, siteUnreadable: setup.siteUnreadable && !profile.fromDb },
    controls: {
      brand: {
        name: profile.profile.name || project.name,
        tagline: profile.profile.tagline,
        short: profile.profile.short,
        long: profile.profile.long,
        categories: profile.profile.categories,
      },
      tone: prefs.house_rules,
      blockedTopics: blockedTopicsOf(project),
      ownerFacts: ownerFactsOf(project.content_prefs),
      author: { name: project.author_name, bio: project.author_bio, url: project.author_url },
    },
    spend: { monthUsd: spend },
  };
}

type EarlierPage = { id: string; url: string; title: string | null; type: string | null; primary_keyword: string | null; published_at: string | null; live_at: string | null; created_at: string };

/** Guides the site's coding agent published before autopilot (pages rows of
 *  type "guide"; untyped legacy rows only when they sit under /blog/). Tools
 *  are the Tools page's. One project-scoped read of a few columns, cached
 *  10 minutes with the Google numbers (tag gsc:<id>); a failed read throws
 *  like the report's other reads and is never cached. */
function earlierArticles(projectId: string): Promise<EarlierPage[]> {
  return unstable_cache(
    async () => {
      const { data, error } = await db()
        .from("pages")
        .select("id, url, title, type, primary_keyword, published_at, live_at, created_at")
        .eq("project_id", projectId)
        .or("type.eq.guide,type.is.null");
      if (error) throw new Error(`could not read earlier articles: ${error.message}`);
      return ((data ?? []) as EarlierPage[]).filter((p) => p.type === "guide" || /\/blog\//.test(p.url));
    },
    ["autopilot-earlier-articles", projectId],
    { revalidate: 600, tags: [gscTag(projectId)] },
  )();
}

/** A failed attempt the owner never needs to see as "Stopped" (owner,
 *  2026-11-05: a red row means something really went wrong, not that the
 *  writer is doing its job). Three cases are routine, not breakage:
 *  - a later attempt took the same idea over (it went live, or is being
 *    written now) - the failure is history;
 *  - the idea is back in the queue, so it retries by itself and the calendar
 *    already shows it as "Up next";
 *  - the writer set the idea aside on purpose (failure_kind "content": the
 *    facts didn't hold up, too few readable sources). A quality call is the
 *    product working; the site's health banner still catches a real streak.
 *  `newer` holds the runs started after this one (the list is newest first). */
export function quietFailure(
  run: Pick<RunRow, "suggestion_id" | "keyword" | "failure_kind">,
  newer: Pick<RunRow, "suggestion_id" | "keyword">[],
  ideaStatus: Map<string, string>,
): boolean {
  if (run.failure_kind === "content") return true;
  const sameIdea = (o: Pick<RunRow, "suggestion_id" | "keyword">) =>
    run.suggestion_id ? o.suggestion_id === run.suggestion_id : Boolean(run.keyword) && o.keyword?.toLowerCase() === run.keyword!.toLowerCase();
  if (newer.some(sameIdea)) return true;
  const s = run.suggestion_id ? ideaStatus.get(run.suggestion_id) : undefined;
  return s === "approved" || s === "in_progress";
}

/** Current status of each idea a failed run was started for. A failed read
 *  answers an empty map: the row then falls back to showing, never hiding a
 *  failure we couldn't check. */
async function failedRunIdeaStatus(runs: RunRow[]): Promise<Map<string, string>> {
  const ids = [...new Set(runs.filter((r) => r.status === "failed" && !r.draft_id && r.suggestion_id).map((r) => r.suggestion_id!))];
  if (!ids.length) return new Map();
  const { data, error } = await db().from("suggestions").select("id, status").in("id", ids);
  if (error) return new Map();
  return new Map(((data ?? []) as { id: string; status: string }[]).map((s) => [s.id, s.status]));
}

function failureKindOf(run: Pick<RunRow, "status" | "failure_kind"> | null): AutopilotArticle["failureKind"] {
  if (run?.status !== "failed") return null;
  return run.failure_kind === "content" || run.failure_kind === "infra" ? run.failure_kind : null;
}

function runStatusOf(run: Pick<RunRow, "status"> | null): AutopilotArticle["runStatus"] {
  const s = run?.status;
  return s === "running" || s === "done" || s === "failed" ? s : null;
}

async function ideaSummary(projectId: string): Promise<Omit<AutopilotReport["ideas"], "lastResearchAt">> {
  const [{ data: rows, error: rowsError }, { data: busy, error: busyError }] = await Promise.all([
    db()
      .from("suggestions")
      .select("id, title, rationale, keyword_volume, keyword_difficulty, queue_position, created_at, source")
      .eq("project_id", projectId)
      .eq("type", "guide")
      .eq("status", "approved")
      .limit(200),
    db().from("writer_runs").select("suggestion_id").eq("project_id", projectId).eq("status", "running").not("suggestion_id", "is", null),
  ]);
  if (rowsError || busyError) throw new Error(`could not read the idea queue: ${(rowsError ?? busyError)!.message}`);
  const taken = new Set(((busy ?? []) as { suggestion_id: string }[]).map((r) => r.suggestion_id));
  // idea-order.ts sortIdeas: the order the writer's pick stage takes them in.
  const free = sortIdeas(((rows ?? []) as ({ id: string; title: string; rationale: string | null } & RankableIdea)[]).filter((r) => !taken.has(r.id)));
  const wider = free.filter((r) => (r.rationale ?? "").includes(WIDER_SEARCH_TAG)).length;
  return { approved: free.length, nextTitles: free.slice(0, 3).map((r) => r.title), wider, note: null };
}

async function setupSummary(project: Project): Promise<Omit<AutopilotReport["setup"], "profile">> {
  const target = publishTarget(project);
  // "github" is also what an unset target resolves to: without a repo it is
  // nowhere at all, which is what the setup card needs to say.
  // "manual" (copy it over yourself) is a route for an agent-mode owner who
  // wants the files; on a hosted site nothing reaches the site that way, so
  // it is a setup gap like having no route at all.
  const publish: AutopilotReport["setup"]["publish"] =
    target === "github" && !project.github_repo
      ? "none"
      : target === "wordpress" && !project.wp_app_password
        ? "none"
        : target === "manual" && writerMode(project) === "hosted"
          ? "none"
          : target;
  const [gscRows, creds, unreadable, sitemap] = await Promise.all([
    project.gsc_oauth_refresh_token
      ? Promise.resolve(1)
      : db().from("gsc_stats").select("id", { count: "exact", head: true }).eq("project_id", project.id).then((r) => r.count ?? 0),
    credsForProject(project, { skipBudgetGate: true }).catch(() => null),
    crawlGaveUp(project.id),
    staleSitemap(project),
  ]);
  return {
    google: Boolean(project.gsc_site_url) && gscRows > 0,
    publish,
    hostedLive: target === "hosted" ? Boolean(project.hosted_rewrite_live_at) : null,
    keywordSource: creds != null,
    rewritePrUrl: target === "hosted" ? (project.hosted_rewrite_pr_url ?? null) : null,
    siteUnreadable: unreadable,
    sitemap: sitemap ? { lastReadAt: sitemap.lastReadAt, url: sitemap.sitemap, needsAccess: sitemap.resubmit === "no-scope" } : null,
  };
}

/** No crawl digest, and the newest crawl job gave up (attempts spent). A
 *  failed read answers false: the card is a nudge, never a false alarm. */
async function crawlGaveUp(projectId: string): Promise<boolean> {
  const [{ data: digest, error: dErr }, { data: job, error: jErr }] = await Promise.all([
    db().from("site_digests").select("project_id").eq("project_id", projectId).maybeSingle(),
    db()
      .from("jobs")
      .select("finished_at, error, attempts")
      .eq("project_id", projectId)
      .eq("kind", "crawl")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  if (dErr || jErr || digest) return false;
  const j = job as { finished_at: string | null; error: string | null; attempts: number } | null;
  return Boolean(j?.finished_at && j.error);
}

/** Model spend (model_calls) plus platform-billed DataForSEO spend for this
 *  project, this calendar month, in USD. */
async function monthSpend(projectId: string, now: Date): Promise<number> {
  const since = monthStartIso(now);
  const [models, dfs] = await Promise.all([
    db().from("model_calls").select("cost_microusd").eq("project_id", projectId).gte("created_at", since).limit(20000),
    db().from("dataforseo_usage").select("cost_microusd").eq("project_id", projectId).gte("day", since.slice(0, 10)).gt("cost_microusd", 0),
  ]);
  const sum = (rows: unknown) => ((rows ?? []) as { cost_microusd: number | null }[]).reduce((s, r) => s + (Number(r.cost_microusd) || 0), 0);
  return Math.round((sum(models.data) + sum(dfs.data)) / 10_000) / 100;
}
