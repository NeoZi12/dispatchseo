import { db } from "@/lib/db";
import { enqueue } from "@/lib/jobs";
import { projectPlan, writerGate } from "@/lib/billing";
import { isCloudMode } from "@/lib/cloud";
import { rateLimitHit, rateLimitKey } from "@/lib/rate-limit";
import { loadSiteProfile } from "@/lib/site-profile";
import { publishRoute } from "@/lib/job-handlers/draft-status";
import { repoStillNotTheSite } from "@/lib/repo-site-check";
import { isDryRun, missingCredentials } from "@/lib/writer/models";
import { startWriterRun, suggestionIdsInFlight } from "@/lib/writer/runs";
import { rewriteLiveCached } from "@/lib/hosted-rewrite";
import { hostedPath } from "@/lib/hosted-blog";
import { publishTarget, writerMode, type Project } from "@/lib/projects";
import { repoCanStandInForSite } from "@/lib/repo-site-read";
import { cadence, DAY_MS, researchEveryMs, utcDay } from "./math";
import { generateSiteProfile } from "./profile";
import { keywordDataBlocked, runResearch, type ResearchOutcome } from "./research";
import { firstTryGraceRunIdFor, monthAllowanceWithCount, ourFailure, paceToday, weekUsage } from "./usage";
import { readResearchState } from "@/lib/keyword-research-cache";
import { rampFor } from "./ramp";
import { pauseWriter } from "./pause";
import { countAwaitingReview, MAX_WAITING_FOR_REVIEW, reviewsArticlesNow } from "@/lib/article-review";
import { afterQuiet, QUIET_DAY_SKIP, quietUntil } from "@/lib/quiet-days";
import { rescueNearMiss, type RescueOutcome } from "./rescue";

export { weekUsage, type WeekUsage } from "./usage";

// The autopilot's daily decision for one site: write an article today, or say
// why not. Called once a day by /api/cron/autopilot (and on demand by nothing
// else - an owner cannot ask for "one more today", decision 7).
//
// Every "no" is a QUIET skip with a reason ({ skipped }): a paused site, a
// lapsed plan, a site still mid-setup, a met quota, a first article waiting
// for the owner's read are all normal states, and the cron must not turn any
// of them into a red banner. Persistent trouble (no article for two weeks, a
// run of failures) is made loud by health.ts, not here. Only a real fault (a
// DB write failing, startWriterRun throwing) propagates.
//
// The cadence rule lives in math.ts (`cadence`): N articles per ISO week by
// plan, never two closer than the plan's spacing (math.ts spacingDaysFor). startWriterRun enforces the same gate for
// every other caller; this module passes `gated: true` so it is not computed
// twice, after claiming the day's slot atomically (claimSlot).

const CLIENT_KIND = "dispatchseo-writer";

export type SchedulerOutcome =
  | { skipped: string; next_article_at?: string | null; research?: ResearchOutcome; profile?: unknown; rescue?: RescueOutcome }
  | { started: string; keyword: string | null; next_article_at: string; research?: ResearchOutcome; profile?: unknown; rescue?: RescueOutcome };

/** Approved guide ideas no run is working on. Counted as "approved ids not
 *  in the busy set" - the busy set can hold ideas already moved to
 *  in_progress, so subtracting its size would double-count them. */
export async function approvedIdeaCount(projectId: string): Promise<number> {
  const [{ data: rows }, busy] = await Promise.all([
    db().from("suggestions").select("id").eq("project_id", projectId).eq("type", "guide").eq("status", "approved").limit(500),
    suggestionIdsInFlight(projectId),
  ]);
  const taken = new Set(busy);
  return ((rows ?? []) as { id: string }[]).filter((r) => !taken.has(r.id)).length;
}

async function setNextArticleAt(projectId: string, at: Date | null): Promise<void> {
  const { error } = await db().from("projects").update({ next_article_at: at ? at.toISOString() : null }).eq("id", projectId);
  if (error) console.warn(`[autopilot] next_article_at not saved for ${projectId}: ${error.message}`);
}

/**
 * Claim today's article slot in one conditional write: next_article_at moves
 * to the next allowed start ONLY if it is unset or already due. Two scheduler
 * runs racing (the Vercel cron and a manual trigger, or a retry) cannot both
 * win, so a site never gets two articles from one decision.
 *
 * Trade-off, accepted: next_article_at is also the informational "next
 * article" date, so a mid-week plan upgrade takes effect from the date
 * already shown (usually the following Monday), not instantly.
 */
/** The date to store in next_article_at for a site on a pooled plan: never
 *  later than tomorrow. The column is a claim marker (claimSlot only takes a
 *  slot that is unset or due); the real spacing is asked again on every
 *  pass from the last start (cadence). Stored at the plan's even spacing, a
 *  date two or six days out stopped a site that had since fallen behind
 *  from catching up (usage.ts paceToday) on the days in between. Sites
 *  without a pool keep the date as it is. */
function claimMarker(plan: { poolPerMonth?: number | null }, at: Date, now: Date): Date {
  if (plan.poolPerMonth == null) return at;
  const tomorrow = utcDay(now).getTime() + DAY_MS;
  return at.getTime() > tomorrow ? new Date(tomorrow) : at;
}

async function claimSlot(project: Project, now: Date, next: Date): Promise<boolean> {
  const { data, error } = await db()
    .from("projects")
    .update({ next_article_at: next.toISOString() })
    .eq("id", project.id)
    .or(`next_article_at.is.null,next_article_at.lte.${now.toISOString()}`)
    .select("id")
    .maybeSingle();
  if (error) throw new Error(`could not claim today's article slot: ${error.message}`);
  return Boolean(data);
}

/** Queue a crawl the way daily-ranks does (dated idempotency key). Not when
 *  a crawl already gave up on this site in the last week: a bot wall or a
 *  login does not lift overnight, and re-reading 150 pages a day into it
 *  only repeats the failure. The Home card asks the owner to describe the
 *  site instead (report.ts siteUnreadable), and the weekly retry stays.
 *
 *  The hold is for a site with no connected repository. One WITH a repo
 *  that is the site's is re-queued like a first crawl (at most once a day,
 *  the key is dated): the crawl job reads its pages from the repo when the
 *  site turns us away (job-handlers/crawl.ts), so a site stuck behind a
 *  wall before that fallback existed heals on the next daily pass, with
 *  nobody touching the database. */
async function queueCrawl(project: Project, now: Date): Promise<boolean | "walled"> {
  if (!project.domain) return false;
  const { data: last } = await db()
    .from("jobs")
    .select("finished_at, error")
    .eq("project_id", project.id)
    .eq("kind", "crawl")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const gaveUp = last as { finished_at: string | null; error: string | null } | null;
  const repoStandsIn = repoCanStandInForSite(project);
  if (!repoStandsIn && gaveUp?.finished_at && gaveUp.error && now.getTime() - Date.parse(gaveUp.finished_at) < 7 * 86_400_000) return "walled";
  const job = await enqueue({
    projectId: project.id,
    kind: "crawl",
    payload: { isWordPress: publishTarget(project) === "wordpress", maxPages: 150 },
    idempotencyKey: `crawl:${project.id}:${now.toISOString().slice(0, 10)}`,
  });
  return Boolean(job);
}

async function hasPublishedHostedArticle(projectId: string): Promise<boolean> {
  const { count } = await db()
    .from("article_drafts")
    .select("id", { count: "exact", head: true })
    .eq("project_id", projectId)
    .eq("client_kind", CLIENT_KIND)
    // A removed article was live (article-owner.ts): the forwarding gate
    // must not reopen because the owner took the first one down.
    .in("status", ["published", "removing", "removed"]);
  return (count ?? 0) > 0;
}

export async function runScheduler(
  project: Project,
  now = new Date(),
  opts: { researchedThisRun?: boolean; /** A later pass of the day (autopilot/index.ts): start an article, buy no research. */ retryPass?: boolean } = {},
): Promise<SchedulerOutcome> {
  if (writerMode(project) !== "hosted") return { skipped: "not a hosted project" };
  // A dry-run deploy writes canned articles; it must never start one for a
  // real customer from the daily cron (the smoke test uses write_article).
  if (isDryRun()) return { skipped: "dry run" };
  if (project.writer_paused_at) return { skipped: `paused: ${project.writer_pause_reason ?? "by the owner"}`, next_article_at: null };
  const gate = await writerGate(project.id);
  if (!gate.allowed) return { skipped: `plan inactive: ${gate.reason}` };
  // A cloud site whose setup never finished (setup_connected_at is stamped
  // by setup's last step, after every check that can refuse the site) gets
  // no crawl, research or article: tikariymachupicchu and evnmovies were
  // refused at that step and still got a paid writer run each. Strictly
  // null: undefined is a database without the column (migration 0062).
  if (isCloudMode() && project.setup_connected_at === null) return { skipped: "setup incomplete: the owner hasn't finished setup" };
  // Setup first (CLAUDE.md: crons never run what setup hasn't finished). An
  // article with nowhere to go would only pile up as blocked_setup and eat
  // the week's quota before the owner connected anything.
  if (publishRoute(project) === "blocked") return { skipped: "setup incomplete: nowhere to publish yet" };
  // A connected repo that doesn't build the site (empty, or another
  // project's) publishes nowhere either: the article would only be held.
  // The owner's Home card asks them to connect the right one.
  if (await repoStillNotTheSite(project)) return { skipped: "setup incomplete: the connected repository isn't the site's" };
  // Operator configuration, not the owner's: reported once per cron run by
  // the route (loudly), skipped quietly per project here.
  if (missingCredentials().length) return { skipped: "the writer has no model credentials on this deploy" };
  // A quiet day (quiet-days.ts): the site publishes nothing today, so nothing
  // starts either. The owner's choice, quiet like "quota met"; the date shown
  // as "next article" moves to the day the hold lifts when it sat inside it.
  const quiet = quietUntil(project, now);
  if (quiet) {
    if (project.next_article_at && Date.parse(project.next_article_at) < quiet.getTime()) await setNextArticleAt(project.id, quiet);
    return { skipped: QUIET_DAY_SKIP, next_article_at: quiet.toISOString() };
  }
  // The hosted blog: the FIRST article may go out before /blog forwards (it
  // is how the owner sees the blog at all). After that, more pages on an
  // address nobody can reach from the site is spend with no return.
  if (publishTarget(project) === "hosted" && !project.hosted_rewrite_live_at && (await hasPublishedHostedArticle(project.id))) {
    const live = await rewriteLiveCached(project).catch(() => false);
    if (!live) return { skipped: `setup incomplete: your /${hostedPath(project)} isn't forwarding yet` };
  }

  // Review before publishing: articles the owner hasn't read yet. A few
  // waiting is normal (they review weekly); a pile means nobody is reading,
  // and every further article is spend that never reaches the site. The
  // next one starts as soon as they publish or drop one. A quiet skip, not
  // a fault - it is the owner's pace, not a breakage.
  if (await reviewsArticlesNow(project)) {
    const waiting = await countAwaitingReview(project.id);
    if (waiting >= MAX_WAITING_FOR_REVIEW) return { skipped: `waiting on the owner: ${waiting} articles ready for review` };
  }

  // The profile: research seeds from it and the writer judges topics against
  // it. Written from the crawl digest; no digest yet means read the site first.
  // A READ ERROR is not "no profile": regenerating on a blip would overwrite
  // the real one with a fresh model guess.
  let profileOutcome: unknown;
  const loaded = await loadSiteProfile(project);
  if (loaded.error) return { skipped: `could not read the site profile: ${loaded.error}` };
  if (!loaded.fromDb) {
    const generated = await generateSiteProfile(project);
    profileOutcome = generated;
    if (!("written" in generated)) {
      // Only a missing digest is cured by reading the site; a thin model
      // answer is retried tomorrow without re-crawling 150 pages.
      const needsCrawl = generated.skipped.includes("crawl digest");
      const queued = needsCrawl ? await queueCrawl(project, now) : false;
      return {
        // Setup, not a fault: quiet, and named so the run log says which.
        skipped: queued === "walled" ? "setup incomplete: we couldn't read the site; the owner can describe it in Settings" : "profile pending",
        profile: { ...generated, crawl_queued: queued === true },
      };
    }
  }

  // A run our side killed (failure_kind "infra") gives its slot back: the
  // claim moved next_article_at two days out, and an outage is not a reason
  // for the customer to wait two more days (audit C2). So does a run that
  // died at pick - the idea was refused before any work (off-topic, a
  // duplicate, blocked), the week's count ignores it, and the next idea
  // should get the same slot today, not next time. A research park on an
  // unreadable page one (under a cent) counts the same. Only when the newest
  // run is that failure, so a real article in between keeps its spacing.
  await returnSlotAfterOurFailure(project, now);

  const plan = await projectPlan(project.id);
  // The owner's sites could not be read, so the site's share is unknown:
  // wait for tomorrow's pass quietly rather than act on a guessed 0.
  if (plan.readError) return { skipped: `this site's plan could not be read (${plan.readError})`, next_article_at: project.next_article_at, profile: profileOutcome };
  // The ramp and index-rate brake cap the plan's weekly number (ramp.ts);
  // on a paid pool only the brake's pause does.
  const ramp = await rampFor(project.id, plan, now);
  if (ramp.stage === "pause") {
    await pauseWriter(project.id, `Auto-paused: ${ramp.reason}. More pages on a site Google is not indexing will not help - check Search Console's Pages report, then resume.`, { auto: true, slug: project.slug, rule: "low-index" });
    return { skipped: `paused: ${ramp.reason}`, next_article_at: null };
  }
  // The month gate (multi-site plans): this site's share of the owner's
  // monthly pool, and the pool across their sites. Quiet like "quota met":
  // a used month is the plan working, and the next one starts on the 1st.
  // A month that could not be counted waits for tomorrow's pass.
  //
  // next_article_at is NOT written here. The row's date is a claim marker
  // (claimSlot only takes a slot that is unset or due), so stamping the 1st
  // stranded the site there even when its share rose the same day - a new
  // site joining, a sibling paused, an owner's Custom change. Each daily
  // pass asks the month gate again instead; the date rides in the outcome.
  const { gate: month, siteCount } = await monthAllowanceWithCount(project, plan, now);
  if (month && "readError" in month) return { skipped: `this month's usage could not be read (${month.readError})`, next_article_at: project.next_article_at, profile: profileOutcome };
  if (month) {
    return { skipped: month.reason, next_article_at: month.nextAt.toISOString(), profile: profileOutcome };
  }
  const usage = await weekUsage(project.id, now);
  // A pooled site behind on its month may start sooner than its even
  // spacing (usage.ts paceToday), so a skipped day costs the owner nothing.
  const pace = paceToday(plan, ramp.quota, siteCount, now);
  const verdict = cadence({ now, quota: pace.quota, spacingDays: pace.spacingDays, countThisWeek: usage.count, lastStartedAt: usage.lastStartedAt });
  if (!verdict.write) {
    // Past a quiet day (quiet-days.ts): the pass on it starts nothing, so the
    // date stored and shown is the day the hold lifts.
    const nextAt = verdict.nextAt ? afterQuiet(project, verdict.nextAt) : null;
    await setNextArticleAt(project.id, nextAt ? afterQuiet(project, claimMarker(plan, nextAt, now)) : null);
    return { skipped: verdict.reason, next_article_at: nextAt?.toISOString() ?? null, profile: profileOutcome };
  }

  // The keyword data a run needs, checked BEFORE the slot is claimed. A run
  // started into a spent DataForSEO budget or ceiling dies at research with
  // nothing to read - and used to take the week's slot with it (audit C2/H4).
  // With a topic already waiting the run needs only its own SERP; with an
  // empty queue it needs research first, and that is what the free plan's
  // keyword budget is for (keywordDataBlocked says why the two differ).
  const ideasWaiting = await approvedIdeaCount(project.id);
  let dfsBlocked = await keywordDataBlocked(project, { articleOnly: ideasWaiting > 0 });

  // The near-miss rescue (rescue.ts): a free site with no approved topic
  // gets research's closest measured refusal instead of a month with no
  // article. Only where the site would otherwise get nothing - research
  // cannot run now (budget, ran recently, a retry pass) or just ran and
  // queued nothing - and it buys no keyword data. A rescued topic is then
  // an ordinary queued topic, so the start needs only its own SERP and the
  // keyword-data check is asked again as articleOnly. Nothing qualifying
  // leaves today's skip exactly as it was.
  let rescue: RescueOutcome | null = null;
  const rescueNow = async (): Promise<RescueOutcome> => {
    const r = await rescueNearMiss(project, now);
    if ("rescued" in r) dfsBlocked = await keywordDataBlocked(project, { articleOnly: true });
    return r;
  };
  const withRescue = (r: RescueOutcome | null) => (r ? { rescue: r } : {});

  if (dfsBlocked && ideasWaiting === 0) rescue = await rescueNow();
  if (dfsBlocked) return { skipped: dfsBlocked, next_article_at: project.next_article_at, profile: profileOutcome, ...withRescue(rescue) };

  let research: ResearchOutcome | undefined;
  // A rescue that already ran above succeeded (a failed one returned).
  if (ideasWaiting === 0 && !rescue) {
    // Research that came back empty is not retried daily: the site has run
    // out of winnable keywords for now, and re-buying the same Labs rows
    // changes nothing until the next regular run (weekly, or every four
    // weeks on a niche that keeps coming back empty - math.ts researchEveryMs).
    const recent = project.last_research_at && now.getTime() - Date.parse(project.last_research_at) < researchEveryMs(await readResearchState(project.id));
    if (opts.researchedThisRun || recent || opts.retryPass) {
      rescue = await rescueNow();
      if (!("rescued" in rescue)) return { skipped: "no ideas", next_article_at: null, profile: profileOutcome, rescue };
    } else {
      research = await runResearch(project, now);
      if ((await approvedIdeaCount(project.id)) === 0) {
        rescue = await rescueNow();
        if (!("rescued" in rescue)) return { skipped: "skipped" in research ? `no ideas (${research.skipped})` : "no ideas", research, profile: profileOutcome, rescue };
      }
    }
    // The rescued topic's own SERP may still be refused (the daily ceiling).
    if (dfsBlocked) return { skipped: dfsBlocked, next_article_at: project.next_article_at, research, profile: profileOutcome, ...withRescue(rescue) };
  }

  const previous = project.next_article_at;
  const nextAfter = afterQuiet(project, verdict.nextAfter);
  if (!(await claimSlot(project, now, afterQuiet(project, claimMarker(plan, nextAfter, now))))) {
    // Two causes, told apart so the run log does not cry "race" for the
    // common one: next_article_at was already in the future when this pass
    // read it (set while the old plan's quota was met - a mid-week upgrade
    // applies from that date, see claimSlot), or another pass really did
    // claim it in between.
    const scheduledAhead = previous != null && Date.parse(previous) > now.getTime();
    return {
      skipped: scheduledAhead
        ? `the next article is already scheduled for ${previous!.slice(0, 10)}; a plan change applies from that date`
        : "another run already claimed today's article",
      research,
      profile: profileOutcome,
      ...withRescue(rescue),
    };
  }
  const started = await startWriterRun({ projectId: project.id, gated: true });
  if (!started.run) {
    // Give the slot back: nothing started, so the next run may try again.
    await setNextArticleAt(project.id, previous ? new Date(previous) : null);
    return { skipped: `writer refused: ${started.refused}`, research, profile: profileOutcome, ...withRescue(rescue) };
  }
  return {
    started: started.run.id,
    keyword: started.run.keyword,
    next_article_at: nextAfter.toISOString(),
    research,
    profile: profileOutcome,
    ...withRescue(rescue),
  };
}

/** See the call site: hand back the slot a run lost to OUR failure, or to a
 *  pick that refused the idea before any work. */
async function returnSlotAfterOurFailure(project: Project, now: Date): Promise<void> {
  if (!project.next_article_at || Date.parse(project.next_article_at) <= now.getTime()) return;
  const { data } = await db()
    .from("writer_runs")
    .select("id, created_at, status, stage, cost_usd, failure_kind:stage_outputs->>failure_kind, unreadable:stage_outputs->>unreadable_serp")
    .eq("project_id", project.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const last = data as { id: string; created_at: string; status: string; stage: string; cost_usd: number | string | null; failure_kind: string | null; unreadable: string | null } | null;
  if (last?.status !== "failed") return;
  // Research that found page one unreadable (bot walls) spent about a cent
  // and wrote nothing: same as a refusal at pick, the next idea gets the slot.
  if (ourFailure(last) || last.stage === "pick") {
    await setNextArticleAt(project.id, now);
    project.next_article_at = now.toISOString();
    return;
  }
  // A new site's first article failed (usage.ts firstTryGraceRunId): one
  // more try the day AFTER it failed, not in two weeks. Not the same day -
  // that day's later passes would only re-run into whatever just failed.
  if ((await firstTryGraceRunIdFor(project.id)) !== last.id) return;
  const tomorrow = new Date(utcDay(new Date(last.created_at)).getTime() + DAY_MS);
  if (Date.parse(project.next_article_at) <= tomorrow.getTime()) return;
  await setNextArticleAt(project.id, tomorrow);
  project.next_article_at = tomorrow.toISOString();
}

/**
 * A hosted article started by hand (the write_article MCP tool), bound to the
 * same atomic slot as the daily scheduler. writerStartGate checks quota and
 * spacing, but two calls racing both passed it and both started a paid run
 * (audit B12, TOCTOU). Here the slot is claimed with a compare-and-set on the
 * value this call read, so exactly one of any concurrent calls wins; the
 * loser is refused, and a start that fails afterwards gives the slot back.
 */
export async function startHostedRunClaimed(
  project: Project,
  input: { suggestionId?: string | null; keyword?: string | null; titleHint?: string | null },
  now = new Date(),
): Promise<Awaited<ReturnType<typeof startWriterRun>>> {
  const { writerStartGate } = await import("./usage");
  // One manual start at a time per OWNER on a pooled plan. The month gate
  // reads the owner's pool count and then starts the run, so two starts on
  // two of their sites at the same instant both passed at pool minus one;
  // the per-site slot claim below can't see the sibling. The cron already
  // runs an owner's sites one after another, so only the manual doors
  // (write_article, the dashboard's Retry - both land here) need this.
  // failOpen: a limiter hiccup must not block a paying owner's article.
  if (isCloudMode() && project.owner_user_id) {
    const pooled = await projectPlan(project.id).then((p) => p.poolPerMonth != null).catch(() => false);
    if (pooled && !(await rateLimitHit(rateLimitKey("owner-start", project.owner_user_id), 1, 10, { failOpen: true }))) {
      return { refused: "Another article for this account is starting right now. Try again in a few seconds." };
    }
  }
  // Not gated: this applies the plan, pause, month (share and pool), quota
  // and spacing rules in full, so the month gate needs no second copy here.
  const gated = await writerStartGate(project, {}, now);
  if (gated) return { refused: gated };
  // A queued topic is already researched: the run buys only its SERP.
  const dfsBlocked = await keywordDataBlocked(project, { articleOnly: Boolean(input.suggestionId) });
  if (dfsBlocked) return { refused: `Not now: ${dfsBlocked}.` };
  const plan = await projectPlan(project.id);
  const ramp = await rampFor(project.id, plan, now);
  const usage = await weekUsage(project.id, now);
  // The same pace the gate above used, so the two can never disagree.
  const { siteCount } = await monthAllowanceWithCount(project, plan, now);
  const pace = paceToday(plan, ramp.quota, siteCount, now);
  const verdict = cadence({ now, quota: pace.quota, spacingDays: pace.spacingDays, countThisWeek: usage.count, lastStartedAt: usage.lastStartedAt });
  if (!verdict.write) return { refused: "This site's next article can't start yet (weekly quota or spacing between articles)." };
  const previous = project.next_article_at;
  let q = db().from("projects").update({ next_article_at: claimMarker(plan, verdict.nextAfter, now).toISOString() }).eq("id", project.id);
  q = previous ? q.eq("next_article_at", previous) : q.is("next_article_at", null);
  const { data, error } = await q.select("id").maybeSingle();
  if (error) throw new Error(`could not claim the article slot: ${error.message}`);
  if (!data) return { refused: "Another article for this site was started at the same moment. Check get_writer_runs." };
  try {
    const started = await startWriterRun({ projectId: project.id, gated: true, ...input });
    if (!started.run) await setNextArticleAt(project.id, previous ? new Date(previous) : null);
    return started;
  } catch (e) {
    await setNextArticleAt(project.id, previous ? new Date(previous) : null);
    throw e;
  }
}
