import Link from "next/link";
import { cookies, headers } from "next/headers";
import { after } from "next/server";
import { touchOwnerActivity } from "@/lib/free-gate";
import { MobileNav, PageTitle, Sidebar } from "@/components/nav";
import { DispatchMark } from "@/components/logo";
import { ProjectSwitcher } from "@/components/project-switcher";
import { AgentHeaderSwitch, ModeSwitch, SetupPageBar, SetupProgressBanner } from "@/components/agent-chrome";
import { ArrivalMode } from "@/components/ui/arrival-mode";
import { DEFAULT_AGENT, projectAgent } from "@/lib/agents";
import { getActiveProjectOrNull, scopedProjects } from "@/lib/active-project";
import { isCloudMode } from "@/lib/cloud";
import { currentUser } from "@/lib/cloud-auth";
import { isOperator } from "@/lib/autopilot/operator";
import { homeHasCriticalIssue } from "@/lib/cron-alerts";
import { getSetupStepCached } from "@/lib/setup-path";
import { requestOrigin } from "@/lib/request-origin";
import { RepoCleanupBanner } from "@/components/repo-cleanup-banner";
import { PlanLapsedBanner } from "@/components/plan-lapsed-banner";
import { getSubscription, planBadge, planNotice, sitesRemaining } from "@/lib/billing";
import { githubCostGate } from "@/lib/github-cost-gate";
import { REPO_NOTICE_COOKIE, decodeRepoNotice } from "@/lib/repo-notice";
import { PostHogIdentify } from "@/components/posthog-identify";
import { firstArticleKey, firstArticleProgress } from "@/lib/first-article-progress";
import { getSetupSummary, loadReport, setupGaps, writerMode } from "./mode";
import { HostedSetupBar } from "./setup-bar";
import { FirstArticleCard } from "./first-article-card";

// Shared shell for every dashboard screen. Auth is checked per page (the
// requireDashboard gate in auth-gate.ts) - this layout is presentation only. force-dynamic
// covers the whole group: everything behind the password gate is
// per-request, and it keeps `next build` from prerendering pages that read
// the DB (CI's build-verify runs with no env at all).
export const dynamic = "force-dynamic";

// Vercel-style chrome: a full-height icon sidebar owns the left edge (brand
// at the top),
// and the topbar (project switcher / centered page title) only spans the
// content column, so the sidebar visually cuts through it. Mobile hides the
// sidebar, shows the brand in the topbar, and swaps in a horizontal nav.

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  // scopedProjects: only the signed-in user's projects in CLOUD_MODE. active
  // is null for a cloud account with no projects yet - the page itself
  // redirects to the wizard (getActiveProject), the layout just renders a
  // chrome without switcher/mode for that one request.
  const [projects, active, jar, user] = await Promise.all([
    scopedProjects(),
    getActiveProjectOrNull(),
    cookies(),
    currentUser(),
  ]);

  const billing = isCloudMode();
  // The Owner row in the nav: cross-tenant analytics, operators only.
  const owner = isOperator(user?.id);
  // Hosted writer projects get the short nav, no agent/mode switches, and a
  // one-line "finish setup" bar driven by the autopilot report instead of the
  // agent setup path (whose steps don't apply to them).
  const hosted = active != null && writerMode(active) === "hosted";
  // Everything here needs only `user` and `active`, so it goes out in ONE
  // round trip. These were six awaits in a row (subscription, cost gate,
  // first-article card, report, setup summary, setup step), each waiting on
  // the one before it, on every dashboard page.
  const [sub, firstArticle, report, hostedGap, setupStep, failing] = await Promise.all([
    // One indexed single-row read, cloud only. Worth it: this is the only
    // thing on the dashboard that can explain why a paused account's data
    // stopped moving, and it has to be on every screen, not just the one the
    // owner happens to open.
    billing && user ? getSubscription(user.id) : Promise.resolve(null),
    // A new cloud hosted site, setup done, first article not live yet: every
    // page shows the same first-article card instead of its content (setup
    // asked for everything once; this shows the rest happening). Cloud only -
    // self-host keeps its own wizard and Home - and only for a site the new
    // setup launched (a launch job exists). A failed read shows the normal
    // dashboard, never a card that can't say anything true.
    billing && hosted && active.setup_connected_at ? firstArticleProgress(active, { loadReport }).catch(() => null) : Promise.resolve(null),
    // Free tier (billing.ts isFreePlan, carried on the report): the sidebar
    // marks the screens that come with a plan, and the Billing row says Free.
    // Same cached report the hosted pages read; a failed read is not free.
    billing && hosted ? loadReport(active.id) : Promise.resolve(null),
    // The hosted "finish setup" bar's gaps: project columns plus at most one
    // head count (getSetupSummary).
    hosted
      ? getSetupSummary(active)
          .then((s) => setupGaps(s).filter((g) => !g.done && g.href))
          .catch(() => [] as ReturnType<typeof setupGaps>)
      : Promise.resolve([] as ReturnType<typeof setupGaps>),
    // Cloud: the setup path's one-line "Your next step" bar. The same cached
    // read Home's hero makes (getSetupStepCached is keyed on two strings so the
    // two calls dedupe within the request [R19]); cheap pass only - no GitHub or
    // Google call on a page render [R14]. Self-host never computes a step. A
    // failed read hides the bar; it must never take every page down.
    billing && active && !hosted
      ? headers()
          .then((h) => getSetupStepCached(active.slug, requestOrigin(h)))
          .catch(() => null)
      : Promise.resolve(null),
    // The sidebar's dot on Home: whether Home's red failing-job panel has
    // anything in it, so it can be seen from every dashboard page. Read on the
    // server (cron-alerts uses the service-role client) and handed down as a
    // boolean; Home's own read of the same rows is deduped (homeCronHealth).
    active ? homeHasCriticalIssue(active, hosted) : Promise.resolve(false),
  ]);
  // A signed-in visit is what keeps a free site's articles coming (60-day
  // pause, lib/free-gate.ts). After the response, at most one write a day.
  if (billing && user) after(() => touchOwnerActivity(user.id));
  const notice = planNotice(sub);
  // Which plan this account is on, shown on the Billing row of the sidebar's
  // settings menu (and the mobile drawer's), so the tier is legible without
  // opening /billing. A free site also gets the sidebar's upgrade card. Free-standing from the banner above: that one only appears
  // when something is WRONG, and "which plan am I on" is a question people ask
  // when everything is fine.
  const badge = planBadge(sub);
  // Plan headroom for the switcher's add-project row - computed from the
  // subscription and the project list this layout already loaded, so the
  // "Upgrade to add more sites" state costs no extra query. Same arithmetic the
  // creation gate uses (see sitesRemaining), so the two can't drift apart.
  const sitesLeft = billing && user ? sitesRemaining(sub, projects.length) : null;
  // Third-site GitHub Actions cost step. Cheap by construction: it is handed
  // the subscription read above and the project count is in hand, so this
  // adds no query. The expensive half - proving the owner's repos are public
  // - runs only when someone actually picks that answer, inside the server
  // action, never on a dashboard render.
  const githubCost =
    billing && user ? await githubCostGate(user.id, projects.length, sub) : { required: false as const };
  // Cloud unlocks the dashboard when the wizard reaches its finale
  // (onboarding-gate keys on the c5 stamp), so the owner can explore while
  // the background setup run personalizes their site. Show a top banner in
  // exactly that window - finale reached but the run hasn't stamped
  // pipeline_installed_at yet - so the half-filled dashboard reads as
  // "still setting up", not "broken".
  // Top progress banner: during setup (pipeline not installed yet) AND the
  // first-data window after install, while the auto-fired research + rank checks
  // are still landing. BOTH branches are time-bounded so long-established
  // projects don't mount a permanent polling banner on every load; the banner
  // itself also hides the moment ideas + a rank check exist.
  const POST_INSTALL_WINDOW = 6 * 3_600_000; // first-data window after install
  const SETUP_WINDOW = 24 * 3_600_000; // an install that hasn't landed in a day isn't "in progress"
  const installedAt = active?.pipeline_installed_at
    ? new Date(active.pipeline_installed_at).getTime()
    : null;
  // When onboarding actually began: the GitHub App install, else the project's
  // creation. A legacy/default project (repo connected before pipeline_installed_at
  // tracking existed, so it stayed null) and a long-abandoned setup both have an
  // OLD clock here - so the null-installed branch below no longer treats them as
  // "still setting up" and no longer shows the banner forever.
  const setupStartedAt = active?.github_app_installed_at
    ? new Date(active.github_app_installed_at).getTime()
    : active?.created_at
      ? new Date(active.created_at).getTime()
      : null;
  // Both modes, since 2026-08-06: self-host used to be excluded (billing &&),
  // which meant adding a SECOND self-host site exited the wizard into a
  // silent dashboard - the any-project gate never re-locks, the cards read as
  // clutter, and nothing said "this site isn't publishing yet". The component
  // renders mode-appropriate copy (self-host setup waits on the owner's
  // install command; nothing runs "in the background" until it's run).
  // Self-host only since the setup path: cloud renders the SetupPageBar below
  // instead. Kept for self-host [R18], whose wizard still ends on the banner.
  const setupInProgress =
    active != null &&
    Boolean(active.github_repo) &&
    (installedAt != null
      ? Date.now() - installedAt < POST_INSTALL_WINDOW
      : setupStartedAt != null && Date.now() - setupStartedAt < SETUP_WINDOW);
  // No release bar here any more. "DispatchSEO has been updated" used to run
  // under the topbar on every screen until dismissed, on top of whatever Home
  // was already saying - one more banner on every install the morning after a
  // release. It now lives in one place: the dispatcher's briefing on Home
  // (briefing.release), where the agent reports its own upgrade in its own
  // voice, with the same dismissal. The /changelog page is always a click away.
  // One-shot, set by a project delete whose repo teardown only partly landed.
  // Outranks both banners below: it's the only one reporting something the
  // owner may still need to go switch off.
  const repoNotice = decodeRepoNotice(jar.get(REPO_NOTICE_COOKIE)?.value);
  const showFirstArticle = firstArticle != null && firstArticle.launched && !firstArticle.live;
  const free = report?.plan.free ?? false;
  const navPlan = free ? { label: "Free", tone: "plan" as const } : badge;
  // The pixel dispatcher's dress follows the active project's agent: clay
  // (its default) stays untinted, every other agent resolves from its
  // registry entry. Two CSS variables on the shell, doing different jobs:
  // --dispatcher-agent carries the ID, and the character's palette resolves
  // from the registry inside paletteFor - so the two paths cannot drift.
  // --dispatcher-body stays for the SURFACES tinted to match the agent (the
  // briefing card's glow and speech rule read it directly as a colour).
  // Stamped here because loading screens render synchronously and can't ask
  // which project is active.
  const activeAgent = active ? projectAgent(active) : null;
  const dispatcherTint =
    activeAgent && activeAgent.id !== DEFAULT_AGENT
      ? ({
          "--dispatcher-agent": activeAgent.id,
          "--dispatcher-body": activeAgent.mascot.body,
        } as React.CSSProperties)
      : undefined;
  // The site picker lives at the foot of the sidebar (and of the phone
  // drawer), Polar-style, not in the topbar (owner, 2026-11-11). Built once
  // here, where its props are, and handed to both as a slot.
  const switcher = active ? (
    <ProjectSwitcher
      projects={projects.map((p) => ({ slug: p.slug, name: p.name, domain: p.domain }))}
      activeSlug={active.slug}
      cloud={billing}
      sitesRemaining={sitesLeft}
      githubCostRequired={githubCost.required}
      // "Add website" shows only for an account that can add one (owner,
      // 2026-11-11): self-host (uncapped, null), or a plan with room left.
      // Free and Starter cover one site and a full plan has no room, so
      // those see no row at all. On the hosted version it opens the
      // Websites page's own form - the operator's too, so the old dialog
      // is only ever self-host's.
      canAddSite={!billing || sitesLeft === null || sitesLeft > 0}
      addHref={billing ? "/settings/websites?add=1" : null}
      placement="sidebar"
    />
  ) : null;
  // Who is signed in, for the Log out row: their name when the sign-in gave
  // one (Google, GitHub), else their email. Self-host has no accounts.
  const account = user && (user.name || user.email) ? { label: user.name || user.email!, email: user.email } : null;
  return (
    <div className="flex min-h-screen bg-canvas text-ink" style={dispatcherTint}>
      {/* Arrival pace: full on first load, quick on in-app navigation. */}
      <ArrivalMode />
      {user && <PostHogIdentify userId={user.id} email={user.email} />}
      <Sidebar billing={billing} hasProject={active != null} plan={navPlan} free={free} waiting={showFirstArticle} failing={failing} mode={hosted ? "hosted" : "agent"} owner={owner} switcher={switcher} account={account} />
      <div className="flex min-w-0 flex-1 flex-col">
        {/* One row on every size. Desktop keeps the three-up grid (empty /
            centered title / mode); the site picker that used to sit on the
            left is at the foot of the sidebar now. On a phone the centered
            title drops out - the page's own h1 already names the screen - and
            the hamburger takes the left. The wordmark also goes; the mark
            alone links home and the drawer carries the full brand. */}
        <header className="sticky top-0 z-20 border-b border-line-soft bg-canvas/90 backdrop-blur">
          <div className="flex h-14 items-center gap-2 px-4 sm:px-6 md:grid md:grid-cols-[1fr_auto_1fr]">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 md:flex-none md:gap-2">
              <MobileNav billing={billing} hasProject={active != null} plan={navPlan} free={free} waiting={showFirstArticle} failing={failing} mode={hosted ? "hosted" : "agent"} owner={owner} switcher={switcher} account={account} />
              <Link href="/dashboard" className="shrink-0 md:hidden" aria-label="DispatchSEO home">
                <DispatchMark className="h-7 w-auto" />
              </Link>
            </div>
            <div className="hidden md:block">
              <PageTitle mode={hosted ? "hosted" : "agent"} />
            </div>
            <div className="flex shrink-0 items-center justify-end gap-2">
              {/* Agent first, then mode: "who builds" reads before "how much
                  gets published without me", matching the order the two
                  decisions are made in. */}
              {/* Keyed by project: the layout never remounts on a project
                  switch, and every bit of this component's state (fetched
                  statuses, an open key form, the post-switch reminder) is
                  about ONE project - carrying it across would show project
                  A's reminder while B is active. */}
              {active && !hosted && (
                <AgentHeaderSwitch
                  key={active.slug}
                  current={projectAgent(active).id}
                  slug={active.slug}
                />
              )}
              {active && !hosted && <ModeSwitch mode={active.mode} slug={active.slug} />}
            </div>
          </div>
        </header>
        {/* Outranks every other banner. The rest report things that happened;
            this reports that the product is not currently running, which makes
            a release note or a setup-progress bar beside it noise. */}
        {notice ? (
          <PlanLapsedBanner notice={notice} />
        ) : repoNotice ? (
          <RepoCleanupBanner repo={repoNotice.repo} warnings={repoNotice.warnings} />
        ) : hosted ? (
          // The card replaces the bar while it shows: it already says what
          // is left, step by step. A cloud site still in setup has nothing in
          // Settings to fix yet: the bar sends the owner back to its setup.
          billing && active && !active.setup_connected_at && (!active.github_repo || !active.gsc_oauth_refresh_token) ? (
            <HostedSetupBar title={`${active.domain} isn't connected yet`} href={`/onboarding?site=${encodeURIComponent(active.slug)}`} remaining={1} />
          ) : hostedGap.length && !showFirstArticle ? (
            <HostedSetupBar title={hostedGap[0].title} href={hostedGap[0].href} remaining={hostedGap.length} />
          ) : null
        ) : billing ? (
          active && setupStep && setupStep.id !== "complete" ? (
            <SetupPageBar
              step={{
                id: setupStep.id,
                kind: setupStep.kind,
                phase: setupStep.phase,
                title: setupStep.title,
              }}
              domain={active.domain}
            />
          ) : null
        ) : setupInProgress && active ? (
          <SetupProgressBanner
            slug={active.slug}
            repo={active.github_repo}
            since={active.github_app_installed_at}
            installed={active.pipeline_installed_at != null}
            cloud={billing}
          />
        ) : null}
        <main className="min-w-0 flex-1 px-4 py-8 sm:px-6 lg:px-8">
          {showFirstArticle && active ? (
            <FirstArticleCard siteName={active.name} progress={firstArticle.progress} estimate={firstArticle.estimate} stateKey={firstArticleKey(firstArticle)}>
              {children}
            </FirstArticleCard>
          ) : (
            children
          )}
        </main>
      </div>
    </div>
  );
}
