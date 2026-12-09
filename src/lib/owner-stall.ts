import { db } from "./db";
import { captureServer } from "./posthog-server";

// Where a customer stopped, for /owner (operator-only telemetry: no tenant
// state, nothing an agent sets, so no MCP counterpart). The account-first
// setup's steps in the order setup-flow.ts resolveSetupStage asks them -
// plan, publishing, GitHub, Google, the launch's final checks - and, past
// the launch, what is keeping a site without a published article from one.
//
// Read from the database alone. Two facts the rows can't hold are recorded
// as app_events here: the free-plan pick (a browser cookie otherwise) and
// which final-check refusal a site was shown (a render, otherwise gone).

export type Stall = {
  /** The step, in a few words: "Connect GitHub". */
  step: string;
  /** One line more, when there is one: the refusal, the failure, how long. */
  detail: string | null;
  /** Whose move it is. */
  waitingOn: "them" | "us";
  /** Since when, when known. */
  since: string | null;
};

export type RefusalReason = "free-plan-used" | "wrong-repo" | "cant-publish" | "folder-site";

/** The free plan picked on the plan step. Never throws. */
export async function recordFreePlanChosen(userId: string): Promise<void> {
  await captureServer(userId, "free_plan_chosen", {}).catch(() => undefined);
}

/** A final-check refusal screen was shown for this site. At most one row per
 *  site, reason and hour: the screen re-renders on every reload. Never throws. */
export async function recordSetupRefusal(userId: string, projectId: string, reason: RefusalReason, why?: string | null): Promise<void> {
  try {
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const { data } = await db()
      .from("app_events")
      .select("id")
      .eq("event", "setup_refused")
      .eq("distinct_id", userId)
      .eq("props->>project_id", projectId)
      .eq("props->>reason", reason)
      .gte("at", hourAgo)
      .limit(1);
    if (data?.length) return;
    await captureServer(userId, "setup_refused", { project_id: projectId, reason, why: why ? String(why).slice(0, 200) : null });
  } catch {
    // Telemetry only.
  }
}

const REFUSAL_WORDS: Record<RefusalReason, string> = {
  "free-plan-used": "Refused: free plan already used",
  "wrong-repo": "Refused: wrong repository",
  "cant-publish": "Refused: we can't publish to this site",
  "folder-site": "Refused: folder site we can't publish to",
};

type SiteRow = {
  id: string;
  owner_user_id: string | null;
  created_at: string;
  publish_mode: string | null;
  github_repo: string | null;
  github_installation_id: number | string | null;
  google: boolean;
  setup_connected_at: string | null;
  publish_target: string | null;
  hosted_rewrite_live_at: string | null;
};

type EventRow = { distinct_id: string; event: string; at: string; props: Record<string, unknown> | null };

/** Where each of these sites stopped, keyed by project id. A site with a
 *  published article is not stalled and is left out. Only hosted-writer
 *  sites are asked. Never throws: a read error answers an empty map, and
 *  /owner then shows what it showed before. */
export async function stallsFor(projectIds: string[], hasActivePlan: (ownerId: string) => boolean): Promise<Map<string, Stall>> {
  const out = new Map<string, Stall>();
  if (!projectIds.length) return out;
  try {
    const [sitesRes, draftsRes, runsRes, claimsRes] = await Promise.all([
      db()
        .from("projects")
        .select("id, owner_user_id, created_at, publish_mode, github_repo, github_installation_id, gsc_oauth_refresh_token, setup_connected_at, publish_target, hosted_rewrite_live_at, writer_mode")
        .in("id", projectIds),
      db().from("article_drafts").select("project_id, status, created_at").in("project_id", projectIds).order("created_at", { ascending: false }),
      db().from("writer_runs").select("project_id, status, stage, error, created_at").in("project_id", projectIds).order("created_at", { ascending: false }),
      db().from("free_claims").select("project_id").eq("kind", "domain").in("project_id", projectIds),
    ]);
    if (sitesRes.error || draftsRes.error || runsRes.error) return out;
    const sites = ((sitesRes.data ?? []) as (Omit<SiteRow, "google"> & { gsc_oauth_refresh_token: string | null; writer_mode: string | null })[])
      .filter((s) => s.writer_mode === "hosted")
      .map((s): SiteRow => ({ ...s, google: Boolean(s.gsc_oauth_refresh_token) }));
    const owners = [...new Set(sites.map((s) => s.owner_user_id).filter((o): o is string => Boolean(o)))];
    const eventsRes = owners.length
      ? await db().from("app_events").select("distinct_id, event, at, props").in("distinct_id", owners).in("event", ["checkout_started", "free_plan_chosen", "setup_refused"]).order("at", { ascending: false })
      : { data: [], error: null };
    const events = (eventsRes.error ? [] : eventsRes.data ?? []) as EventRow[];
    const drafts = (draftsRes.data ?? []) as { project_id: string; status: string; created_at: string }[];
    const runs = (runsRes.data ?? []) as { project_id: string; status: string; stage: string; error: string | null; created_at: string }[];
    const claimed = new Set(((claimsRes.data ?? []) as { project_id: string }[]).map((r) => r.project_id));

    for (const s of sites) {
      const mine = drafts.filter((d) => d.project_id === s.id);
      if (mine.some((d) => d.status === "published" || d.status === "removing" || d.status === "removed")) continue;
      const evs = events.filter((e) => e.distinct_id === s.owner_user_id);
      const stall = s.setup_connected_at
        ? afterLaunch(s, mine, runs.filter((r) => r.project_id === s.id))
        : inSetup(s, evs, claimed.has(s.id), s.owner_user_id ? hasActivePlan(s.owner_user_id) : false);
      out.set(s.id, stall);
    }
  } catch {
    // An empty answer: the page shows the mode alone.
  }
  return out;
}

/** Still in setup: the step resolveSetupStage would show them, in its order. */
function inSetup(s: SiteRow, evs: EventRow[], claimed: boolean, paid: boolean): Stall {
  const them = (step: string, detail: string | null = null): Stall => ({ step, detail, waitingOn: "them", since: s.created_at });
  // Since 2026-12-09 a new site starts on the free plan with no plan step,
  // and only a paid plan is asked "automatic or review". A plan step is
  // left only for someone who picked a paid plan and did not pay.
  if (s.publish_mode === null && paid) return them("Auto-publish or review question");
  if (s.publish_mode === null && !paid) {
    const checkout = evs.find((e) => e.event === "checkout_started");
    if (checkout && !evs.some((e) => e.event === "free_plan_chosen")) {
      const tier = typeof checkout.props?.tier === "string" ? checkout.props.tier : "a paid plan";
      return them("Choose a plan", `Opened ${tier} checkout, didn't pay`);
    }
  }
  if (!s.github_repo) return them(s.github_installation_id ? "GitHub: pick the repository" : "Connect GitHub");
  if (!s.google) return them("Connect Google");
  // Every step done and no stamp: a final check refused the site.
  const refusal = evs.find((e) => e.event === "setup_refused" && e.props?.project_id === s.id);
  if (refusal) {
    const reason = refusal.props?.reason as RefusalReason | undefined;
    const why = typeof refusal.props?.why === "string" ? refusal.props.why : null;
    const words = (reason && REFUSAL_WORDS[reason]) || "Refused";
    return { step: "Final check", detail: why ? `${words} (${why})` : words, waitingOn: "them", since: refusal.at };
  }
  // Refused before refusals were recorded (2026-12-09): the free gate records
  // a claim only when it passes, so no claim reads as the gate's refusal.
  return {
    step: "Final check",
    detail: claimed ? "Refused: can't publish or wrong repo (not recorded)" : "Refused: free plan already used (likely)",
    waitingOn: "them",
    since: null,
  };
}

/** Launched, nothing published: what is holding the first article. */
function afterLaunch(
  s: SiteRow,
  drafts: { status: string; created_at: string }[],
  runs: { status: string; stage: string; error: string | null; created_at: string }[],
): Stall {
  const review = drafts.find((d) => d.status === "review");
  if (review) return { step: "Article waiting for their review", detail: null, waitingOn: "them", since: review.created_at };
  if (drafts.some((d) => d.status === "blocked_setup")) return { step: "Article held", detail: "The connected repo isn't the site's", waitingOn: "them", since: null };
  if (s.github_repo && !s.github_installation_id) return { step: "GitHub access removed", detail: "Nothing can publish", waitingOn: "them", since: null };
  const last = runs[0];
  if (last?.status === "running") return { step: "First article being written", detail: null, waitingOn: "us", since: last.created_at };
  if (last?.status === "failed") return { step: "First article failed", detail: last.error ? last.error.slice(0, 140) : null, waitingOn: "us", since: last.created_at };
  if (drafts.length) return { step: "First article publishing", detail: null, waitingOn: "us", since: drafts[0].created_at };
  return { step: "Launched, first article not started", detail: null, waitingOn: "us", since: s.setup_connected_at };
}
