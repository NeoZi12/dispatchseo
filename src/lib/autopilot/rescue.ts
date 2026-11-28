import { db } from "@/lib/db";
import { FREE_ARTICLES_PER_MONTH, isFreePlan, projectPlan } from "@/lib/billing";
import { isDuplicateKeyError } from "@/lib/suggestion-dedupe";
import { isDryRun } from "@/lib/writer/models";
import { writerMode, type Project } from "@/lib/projects";
import { DAY_MS, FIT_MIN, LIST_WINDOW, monthStartUtc, nearMissRanking, pageTypeRoom, pickNearMiss, type NearMiss, type RefusedIdea } from "./math";
import { blockedTopicsOf } from "./prefs";
import { existingTopics, JUDGE_REFUSAL_PREFIX } from "./research";
import { approvedIdeaCount } from "./scheduler";

// The near-miss rescue (owner rule, 2026-11-28: every free site gets its two
// articles a month). When research leaves a free site with no approved topic,
// the closest refusal research already measured - fit alone, at 0.65 or more,
// with a measured volume and KD - is approved instead, so the month's article
// is not lost to a judge that is strict for a thin niche. It costs nothing:
// no keyword data, no model call. The choice is math.ts pickNearMiss; this
// file only reads the rows and writes the one approval.
//
// Free plan only. A paid plan buys research until something passes (its
// budget allows it), and its owner pays for a bar, not for a near miss.

export type RescueOutcome =
  | { rescued: NearMiss; rescuedThisMonth: number }
  | { skipped: string };

/** spec.rescued_at marks a rescue: the month's count reads it, and it stays
 *  on the row whatever happens to it later (parked by the writer, done,
 *  removed), so a rescue the writer refused still counts - it can never
 *  loop the same morning into a third. */
const RESCUED_AT = "rescued_at";

export async function rescuedThisMonth(projectId: string, now: Date): Promise<number | { readError: string }> {
  const { count, error } = await db()
    .from("suggestions")
    .select("id", { count: "exact", head: true })
    .eq("project_id", projectId)
    .eq("type", "guide")
    .gte(`spec->>${RESCUED_AT}`, monthStartUtc(now).toISOString());
  if (error) return { readError: error.message };
  return count ?? 0;
}

/**
 * Approve at most one of this project's fit-only refusals, or say why not.
 * Quiet skips only: "nothing qualifies" is the state the scheduler was
 * already in ("no ideas"), not a fault. `opts.dryRun` decides and writes
 * nothing (scripts and the lead's read-only checks).
 */
export async function rescueNearMiss(project: Project, now = new Date(), opts: { dryRun?: boolean } = {}): Promise<RescueOutcome> {
  if (writerMode(project) !== "hosted") return { skipped: "not a hosted project" };
  // A dry-run deploy approves nothing on a real site, same as research.
  if (isDryRun()) return { skipped: "dry run" };
  if (project.writer_paused_at) return { skipped: "paused" };
  const plan = await projectPlan(project.id);
  if (plan.readError) return { skipped: `the plan could not be read (${plan.readError})` };
  if (!isFreePlan(plan)) return { skipped: "not on the free plan" };

  const [waiting, pending, used] = await Promise.all([
    approvedIdeaCount(project.id),
    // The backlog (status pending) holds ideas that PASSED the judge;
    // promoteBacklog moves them up as the queue drains, and a near miss must
    // never jump ahead of one.
    db().from("suggestions").select("id", { count: "exact", head: true }).eq("project_id", project.id).eq("type", "guide").eq("status", "pending"),
    rescuedThisMonth(project.id, now),
  ]);
  if (typeof used !== "number") return { skipped: `this month's rescues could not be counted (${used.readError})` };
  if (pending.error) return { skipped: `the backlog could not be read (${pending.error.message})` };
  if ((pending.count ?? 0) > 0) return { skipped: "ideas that passed research are waiting in the backlog" };

  const { data, error } = await db()
    .from("suggestions")
    .select("id, primary_keyword, keyword_volume, keyword_difficulty, rationale, spec")
    .eq("project_id", project.id)
    .eq("type", "guide")
    .eq("status", "rejected")
    .like("rationale", `${JUDGE_REFUSAL_PREFIX}%`)
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) return { skipped: `the refused ideas could not be read (${error.message})` };
  const rows: RefusedIdea[] = ((data ?? []) as { id: string; primary_keyword: string | null; keyword_volume: number | null; keyword_difficulty: number | string | null; rationale: string | null; spec: { intent?: string | null } | null }[]).map((r) => ({
    id: r.id,
    keyword: r.primary_keyword,
    volume: r.keyword_volume,
    kd: r.keyword_difficulty,
    rationale: r.rationale,
    intent: r.spec?.intent ?? null,
  }));
  const specOf = new Map(((data ?? []) as { id: string; spec: Record<string, unknown> | null }[]).map((r) => [r.id, r.spec ?? {}]));

  // The same duplicate checks research applies (math.ts filterCandidates):
  // the site's pages, crawled pages, drafts and live ideas, near-duplicates
  // included, the owner's blocked topics and the page-type guards.
  const existing = await existingTopics(project.id, { withoutJudgeRefusals: true });
  const { data: recentIdeas } = await db()
    .from("suggestions")
    .select("primary_keyword, created_at")
    .eq("project_id", project.id)
    .eq("type", "guide")
    .neq("status", "rejected")
    .order("created_at", { ascending: false })
    .limit(LIST_WINDOW);
  const siteAgeDays = project.created_at ? (now.getTime() - Date.parse(project.created_at)) / DAY_MS : 0;
  const ctx = {
    languageCode: project.language_code,
    blockedTopics: blockedTopicsOf(project),
    takenKeywords: existing.keywords,
    existingTexts: existing.texts,
    pageTypeRoom: pageTypeRoom(
      siteAgeDays,
      ((recentIdeas ?? []) as { primary_keyword: string | null; created_at: string }[]).map((r) => ({ keyword: r.primary_keyword ?? "", createdAt: r.created_at })),
      now,
    ),
  };
  const limits = { ideasWaiting: waiting, rescuedThisMonth: used, perMonth: FREE_ARTICLES_PER_MONTH };
  const first = pickNearMiss(rows, ctx, limits);
  if (!first) {
    if (waiting > 0) return { skipped: "approved topics are waiting" };
    if (used >= FREE_ARTICLES_PER_MONTH) return { skipped: `this month's ${FREE_ARTICLES_PER_MONTH} rescues are used` };
    return { skipped: "no refused topic is close enough to rescue" };
  }
  if (opts.dryRun) return { rescued: first, rescuedThisMonth: used };

  // The best first; the next only when another write took this one in
  // between (status no longer rejected, or the live-keyword unique index
  // says a live idea now has the keyword). Still one approval per call.
  for (const c of nearMissRanking(rows, ctx)) {
    const { data: updated, error: writeError } = await db()
      .from("suggestions")
      .update({
        status: "approved",
        decided_at: now.toISOString(),
        // Shown as it is on the Queue page and in get_suggestions: the owner
        // reads why this topic is in the queue though research refused it.
        rationale: `autopilot research rescued: fit ${c.fit.toFixed(2)} (the bar is ${FIT_MIN}), volume ${c.volume}, KD ${c.kd} - no topic cleared the bar, so the closest measured match is written instead of losing this month's article`,
        spec: { ...specOf.get(c.id), [RESCUED_AT]: now.toISOString(), rescued_fit: c.fit },
      })
      .eq("id", c.id)
      .eq("project_id", project.id)
      .eq("status", "rejected")
      .select("id")
      .maybeSingle();
    if (writeError) {
      if (isDuplicateKeyError(writeError)) continue;
      throw new Error(`could not rescue "${c.keyword}": ${writeError.message}`);
    }
    if (updated) return { rescued: c, rescuedThisMonth: used + 1 };
  }
  return { skipped: "no refused topic is close enough to rescue" };
}
