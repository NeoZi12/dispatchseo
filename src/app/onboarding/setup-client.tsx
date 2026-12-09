"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { SetupStageShell } from "@/components/setup-stage/stage";
import {
  AccountScene,
  AddressScene,
  GithubScene,
  GoogleScene,
  PlanScene,
  PublishModeScene,
  type PaidTier,
  type PlanChoice,
  type PlanMenu,
  type PublishMode,
  type SiteVerdict,
} from "@/components/setup-stage/scenes";
import { BTN_SECONDARY, railFor, type SceneId } from "@/components/setup-stage/primitives";
import { cleanDomain, isValidDomain } from "@/lib/domain";
import { cx, FOCUS_RING } from "@/components/ui/styles";
import { answerRepoQuestion, checkSite, chooseFreePlan, choosePublishMode, createSite, overrideSiteCheck, pickSetupRepo, startEmailSignIn, startOAuthSignIn } from "./setup-actions";

// The live setup stage. The server decides which step this is (from
// evidence, lib/setup-flow.ts) and hands it in; this only holds what is
// typed and what is in flight. Address -> account is the one move made here
// without a reload - everything after it is a trip to GitHub, Google, the
// inbox or Polar and back, and the server picks the next step on return.

export type SetupClientStage = "address" | "checkout" | "publishing" | "github" | "google";

/** A paid plan already picked (pricing page, or Starter while the free plan
 *  is closed): carried across sign-in and preselected on the plan step. */
export type CheckoutPlan = { tier: PaidTier; interval: "month" | "year" };

function okLine(v: Extract<SiteVerdict, { kind: "ok" }>): string {
  if (v.framework && v.host) return `${v.framework} on ${v.host}. I can work with this.`;
  if (v.host) return `A site on ${v.host}. I can work with this.`;
  if (v.framework) return `${v.framework}. I can work with this.`;
  return "I can work with this.";
}

/** "taken" rides the refused shape from the server (scenes.tsx has no
 *  kind for it); this file words it. */
const isTaken = (v: SiteVerdict) => v.kind === "refused" && v.platform === "taken";
/** "no-page" rides the same shape: the address answers "not found". */
const isNoPage = (v: SiteVerdict) => v.kind === "refused" && v.platform === "no-page";
/** "no-repo" too: the check couldn't tell how the site is built, asked, and
 *  the owner said its code is not in a GitHub repo. */
const isNoRepo = (v: SiteVerdict) => v.kind === "refused" && v.platform === "no-repo";
/** "lovable-old" too: a Lovable project on Lovable's older setup, which
 *  shows nothing we add until the owner upgrades it in Lovable. */
const isLovableOld = (v: SiteVerdict) => v.kind === "refused" && v.platform === "lovable-old";
/** "moved:<host>" too: the address sends visitors on to <host> (a Lovable
 *  site's lovable.app address once a custom domain is primary). The field
 *  switches to <host> and checks that instead. */
const movedTo = (v: SiteVerdict): string | null =>
  v.kind === "refused" && v.platform.startsWith("moved:") ? v.platform.slice("moved:".length) : null;

function lineFor(v: SiteVerdict, signedIn: boolean): string {
  if (v.kind === "checking") return "One second…";
  if (isTaken(v)) return "You've started this one before. Sign in and we pick it up from there.";
  if (isNoPage(v)) return "Hm. There's no page at that address.";
  if (isNoRepo(v)) return "Ah. Then this one I can't write for, sorry.";
  if (isLovableOld(v)) return "Almost. Your Lovable project needs one upgrade first.";
  if (v.kind === "refused") return "Ah. This one I can't write for, sorry.";
  if (v.kind === "ok") return okLine(v);
  if (v.kind === "unknown") return "I couldn't tell how it's built. Is its code on GitHub?";
  return signedIn ? "You're signed in. Which site is it for?" : "Hi. What's your site's address?";
}

export function SetupClient(props: {
  stage: SetupClientStage;
  slug: string | null;
  domain: string | null;
  prefill: string;
  initialVerdict: SiteVerdict;
  signedIn: boolean;
  /** The paid plan to preselect on the plan step; null = none picked. */
  checkoutPlan: CheckoutPlan | null;
  /** The plan step is in this setup's rail (billing is on here). */
  planStep: boolean;
  /** The plan step's cards; null when the step is not shown this visit. */
  planMenu: PlanMenu | null;
  sentTo: string | null;
  repos: string[] | null;
  /** Repositories another live site of theirs is built from: they must stay
   *  ticked on GitHub's settings page. */
  keepRepos?: string[];
  ghError: string | null;
  /** The list was narrowed to repositories the installer can push to. */
  reposVerified?: boolean;
  /** The owner's GitHub accounts that have the app, the one on screen first
   *  (only after the "already installed" path found several). */
  ghAccounts?: { id: number; login: string }[];
  googleError: string | null;
  notice: string | null;
}) {
  const router = useRouter();
  const [scene, setScene] = useState<SceneId>(props.sentTo && props.stage === "address" && !props.signedIn ? "account" : props.stage);
  const [accept, setAccept] = useState(false);
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(props.sentTo);
  const steps = railFor(props.planStep);
  // The plan step's selection. The pricing-page pick wins; otherwise Growth
  // (the most popular plan), yearly where yearly can be bought.
  const [plan, setPlan] = useState<PlanChoice>(() => {
    const m = props.planMenu;
    const yearOk = Boolean(m?.yearly);
    const p = props.checkoutPlan;
    const paidTiers = m?.paid.map((o) => o.tier) ?? [];
    const tier = p && paidTiers.includes(p.tier) ? p.tier : paidTiers.includes("growth") ? "growth" : (paidTiers[0] ?? "free");
    return { tier, interval: yearOk && (p ? p.interval === "year" : true) ? "year" : "month" };
  });
  // Automatic is the default and the recommendation; review is opt-in.
  const [publishMode, setPublishMode] = useState<PublishMode>("auto");
  const [address, setAddress] = useState(props.prefill);
  const [verdict, setVerdict] = useState<SiteVerdict>(props.initialVerdict);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hop, setHop] = useState(false);
  const [say, setSay] = useState<string>(() => props.notice ?? (props.stage === "address" ? lineFor(props.initialVerdict, props.signedIn) : ""));
  const asked = useRef(0);
  const checked = useRef<string | null>(props.initialVerdict.kind === "idle" ? null : cleanDomain(props.prefill));

  const cheer = useCallback((text: string) => {
    setSay(text);
    setHop(true);
    setTimeout(() => setHop(false), 700);
  }, []);

  /** The address the owner typed, when it forwarded and the field moved on. */
  const movedFrom = useRef<string | null>(null);
  // Check the address once typing pauses. Every request is numbered, so an
  // answer for something already retyped is dropped.
  const check = useCallback(
    async (raw: string) => {
      const domain = cleanDomain(raw);
      if (!isValidDomain(domain)) return;
      const mine = ++asked.current;
      checked.current = domain;
      setVerdict({ kind: "checking" });
      setSay("One second…");
      let v: SiteVerdict;
      try {
        v = await checkSite(domain);
      } catch {
        v = { kind: "unknown" };
      }
      if (asked.current !== mine) return;
      const to = movedTo(v);
      if (to) {
        // Switch once: two addresses that forward to each other must not
        // bounce the field back and forth.
        if (!movedFrom.current && cleanDomain(to) !== domain) {
          movedFrom.current = domain;
          setVerdict({ kind: "idle" });
          setAddress(to);
          return;
        }
        v = { kind: "unknown" };
      }
      setVerdict(v);
      const from = movedFrom.current && movedFrom.current !== domain ? `${movedFrom.current} sends visitors to ${domain}, so I'm using ${domain}. ` : "";
      if (v.kind === "ok") cheer(from + okLine(v));
      else setSay(from + lineFor(v, props.signedIn));
    },
    [cheer, props.signedIn],
  );

  // An address that arrived with the page (typed on the landing hero) is
  // checked at once - the person already finished typing it. Usually the
  // hero's own pre-check has answered by now and the verdict came in with the
  // page, so this never runs. Typing here waits for a pause instead.
  const typed = useRef(false);
  useEffect(() => {
    if (scene !== "address") return;
    const domain = cleanDomain(address);
    if (!isValidDomain(domain) || checked.current === domain) return;
    const t = setTimeout(() => void check(address), typed.current ? 700 : 0);
    return () => clearTimeout(t);
  }, [address, scene, check]);

  async function overrideCheck() {
    const mine = ++asked.current;
    setBusy(true);
    let v: SiteVerdict;
    try {
      v = await overrideSiteCheck(cleanDomain(address));
    } catch {
      v = { kind: "unknown" };
    }
    setBusy(false);
    if (asked.current !== mine) return;
    setVerdict(v);
    cheer("Fair enough - GitHub will tell us for sure.");
  }

  // The check couldn't tell how the site is built and asked. "Yes" is the
  // owner's Continue as well: one click, not an answer and then a button.
  async function answerRepo(onGithub: boolean) {
    const mine = ++asked.current;
    setBusy(true);
    setError(null);
    let v: SiteVerdict;
    try {
      v = await answerRepoQuestion(cleanDomain(address), onGithub);
    } catch {
      v = { kind: "unknown" };
    }
    setBusy(false);
    if (asked.current !== mine) return;
    setVerdict(v);
    if (v.kind !== "ok") {
      setSay(lineFor(v, props.signedIn));
      return;
    }
    cheer("Good. GitHub is the next thing we'll connect.");
    await addressContinue();
  }

  // GitHub opens in its own tab so the guide stays here to look back at.
  // Every time the person returns to this tab, ask the server which step
  // we are on - once the install finished, that is the Google step.
  const [githubTabOpen, setGithubTabOpen] = useState(false);
  useEffect(() => {
    if (!githubTabOpen) return;
    const back = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [githubTabOpen, router]);

  // Back from Polar/GitHub/Google with the browser's back button: the page
  // comes out of the bfcache with its buttons still "busy".
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) setBusy(false);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  // Scene-entry lines for the steps the server lands on.
  // The server's notice belongs to the scene it landed on, not the next one.
  useEffect(() => {
    const notice = scene === props.stage ? props.notice : null;
    if (scene === "account") setSay(notice ?? (sentTo ? "Open the link and I'll take it from there." : "One click and you're in."));
    if (scene === "checkout") setSay(notice ?? (props.planMenu?.free ? "Pick a plan. Free is a real plan." : "Pick a plan, then I take it from there."));
    if (scene === "publishing") setSay(notice ?? "Most people let me publish. Your call.");
    if (scene === "github") setSay(notice ?? (props.ghError ? "GitHub didn't finish. Let's try that again." : props.repos ? (props.repos.length > 0 ? "Which of these is your site?" : "I can't see your site's repository yet.") : "Three clicks. I'll show you each one."));
    if (scene === "google") setSay(notice ?? (props.googleError ? "Google didn't finish. One more try?" : "Last step. Two clicks."));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene]);

  const domain = props.domain ?? cleanDomain(address);

  async function addressContinue() {
    if (!props.signedIn) {
      setError(null);
      setScene("account");
      return;
    }
    setBusy(true);
    setError(null);
    const res = await createSite();
    if ("error" in res) {
      setBusy(false);
      setError(res.error);
      setSay("Hm. That didn't take.");
      return;
    }
    router.refresh();
  }

  const pickInput = () => ({ accept, tier: props.checkoutPlan?.tier ?? null, interval: props.checkoutPlan?.interval ?? null });

  async function signIn(provider: "github" | "google") {
    if (!accept) {
      setError("Tick the box to accept the Terms first.");
      return;
    }
    setBusy(true);
    setError(null);
    const res = await startOAuthSignIn(provider, pickInput());
    if ("error" in res) {
      setBusy(false);
      setError(res.error);
      return;
    }
    window.location.href = res.url;
  }

  async function emailSignIn() {
    if (!accept) {
      setError("Tick the box to accept the Terms first.");
      return;
    }
    setBusy(true);
    setError(null);
    const res = await startEmailSignIn(email, pickInput());
    setBusy(false);
    if ("error" in res) {
      setError(res.error);
      return;
    }
    setSentTo(res.to);
    setSay("Open the link and I'll take it from there.");
  }

  async function startFree() {
    setBusy(true);
    setError(null);
    const res = await chooseFreePlan();
    if ("error" in res) {
      setBusy(false);
      setError(res.error);
      return;
    }
    window.location.href = "/onboarding";
  }

  async function savePublishMode() {
    if (!props.slug) return;
    setBusy(true);
    setError(null);
    const res = await choosePublishMode(props.slug, publishMode);
    if ("error" in res) {
      setBusy(false);
      setError(res.error);
      setSay("Hm. That didn't take.");
      return;
    }
    // The server lands on the GitHub step; the page remounts on it.
    router.refresh();
  }

  async function pick(repo: string) {
    if (!props.slug) return;
    setBusy(true);
    setError(null);
    const res = await pickSetupRepo(props.slug, repo);
    if ("error" in res) {
      setBusy(false);
      setError(res.error);
      return;
    }
    router.refresh();
  }

  // GitHub opens in a new tab so the guide stays in this one to look back at
  // (owner, 2026-11-08). When the person comes back here, the page re-asks
  // the server which step it is on; GitHub's own tab lands on the next step
  // too.
  //
  // "noopener" must NOT be passed as a window.open feature: with it the spec
  // makes window.open return null even when the tab opened, so this would
  // read as "blocked" and also navigate this tab away from the guide. Open
  // normally, then cut the opener link by hand.
  function openGithub() {
    if (!props.slug) return;
    const url = `/api/github/install/start?slug=${encodeURIComponent(props.slug)}`;
    const tab = window.open(url, "_blank");
    if (tab) {
      try {
        tab.opener = null;
      } catch {
        // Cross-origin already: nothing to cut.
      }
      setGithubTabOpen(true);
      return;
    }
    // A popup blocker ate it: go there in this tab instead.
    setBusy(true);
    window.location.href = url;
  }

  // The repository list shows whenever GitHub has told us what we can see
  // and the site has no repository yet. Also for one repository or none: a
  // first install with exactly one attaches it on the way back and never
  // stops here, so a short list at this step is a second site looking at
  // the first site's installation, and it has to choose (or add) its own.
  const showRepos = scene === "github" && props.repos != null;

  return (
    <SetupStageShell scene={scene} done={Math.max(0, steps.findIndex((x) => x.id === scene))} say={say} hop={hop} steps={steps}>
      {scene === "address" ? (
        <>
          <AddressScene
            value={address}
            onChange={(v) => {
              typed.current = true;
              asked.current += 1;
              checked.current = null;
              movedFrom.current = null;
              setAddress(v);
              setVerdict({ kind: "idle" });
              setSay(lineFor({ kind: "idle" }, props.signedIn));
            }}
            onSubmit={() => void addressContinue()}
            onOverride={() => void overrideCheck()}
            onAnswer={(onGithub) => void answerRepo(onGithub)}
            verdict={isTaken(verdict) || isNoPage(verdict) || isNoRepo(verdict) || isLovableOld(verdict) || movedTo(verdict) ? { kind: "idle" } : verdict}
            busy={busy}
          />
          {isNoRepo(verdict) ? (
            <div className="mt-4 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-[14.5px] leading-relaxed text-ink">
              <p className="font-medium">Then we can&apos;t publish to {domain} yet.</p>
              <p className="mt-1 text-ink-muted">Every article goes out through the GitHub repo a site is built from, so without one there&apos;s nowhere for them to land. Sorry - we&apos;d rather tell you now than after you&apos;ve signed up.</p>
              <button
                type="button"
                onClick={() => void answerRepo(true)}
                disabled={busy}
                className="mt-2 cursor-pointer text-[13.5px] text-ink-muted underline decoration-line underline-offset-4 hover:text-ink disabled:opacity-50"
              >
                Actually, its code is on GitHub - continue
              </button>
            </div>
          ) : null}
          {isLovableOld(verdict) ? (
            <div className="mt-4 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-[14.5px] leading-relaxed text-ink">
              <p className="font-medium">Upgrade your Lovable project first.</p>
              <p className="mt-1 text-ink-muted">
                {domain} runs on Lovable&apos;s older setup, which can&apos;t show a blog we add. In Lovable, open your project&apos;s settings, choose &ldquo;Migrate to TanStack Start&rdquo; under Project actions, and
                press Publish when it finishes. Lovable charges credits for the upgrade (
                <a href="https://docs.lovable.dev/features/upgrade-to-tanstack-start" target="_blank" rel="noopener noreferrer" className="text-ink underline decoration-line underline-offset-4">
                  how it works
                </a>
                ).
              </p>
              <button
                type="button"
                onClick={() => void check(domain)}
                disabled={busy}
                className="mt-2 cursor-pointer text-[13.5px] text-ink-muted underline decoration-line underline-offset-4 hover:text-ink disabled:opacity-50"
              >
                I&apos;ve upgraded it, check again
              </button>
            </div>
          ) : null}
          {isNoPage(verdict) ? (
            <p className="mt-4 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-[14.5px] text-ink">
              {domain} answers &quot;page not found&quot;, so there&apos;s nothing there for us to read or publish next to. Type the address your site opens at.
            </p>
          ) : null}
          {isTaken(verdict) ? (
            <p className="mt-4 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-[14.5px] text-ink">
              {domain} is already being set up on a DispatchSEO account.{" "}
              <a href="/login?resume=1" className="font-medium underline underline-offset-4">
                Sign in the same way you did before
              </a>{" "}
              and you&apos;ll be back at the step you stopped on. Not your account, but your site? Ask on Discord and we&apos;ll release it.
            </p>
          ) : null}
          {error ? <p className="mt-4 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-[14px] text-ink">{error}</p> : null}
        </>
      ) : null}

      {scene === "account" ? (
        <AccountScene
          domain={domain}
          accept={accept}
          onAccept={(v) => {
            setAccept(v);
            if (v) setError(null);
          }}
          onProvider={(p) => void signIn(p)}
          email={email}
          onEmail={setEmail}
          onEmailSubmit={() => void emailSignIn()}
          sentTo={sentTo}
          onOtherWay={() => {
            setError(null);
            setSentTo(null);
            setSay("One click and you're in.");
          }}
          onChangeAddress={() => {
            setError(null);
            setScene("address");
          }}
          busy={busy}
          error={error}
        />
      ) : null}

      {scene === "checkout" && props.planMenu ? (
        <PlanScene
          menu={props.planMenu}
          choice={plan}
          onChoice={(c) => {
            setError(null);
            setPlan(c);
          }}
          domain={domain}
          busy={busy}
          error={error}
          onContinue={() => {
            if (plan.tier === "free") {
              void startFree();
              return;
            }
            setBusy(true);
            // Yearly only where this plan has a yearly product (the menu
            // knows); a free choice never gets here, so Polar only ever
            // sees a paid tier.
            const offer = props.planMenu!.paid.find((o) => o.tier === plan.tier);
            const interval = plan.interval === "year" && offer?.yearly ? "year" : "month";
            const q = new URLSearchParams({ tier: plan.tier, interval, flow: "setup" });
            window.location.href = `/api/polar/checkout?${q.toString()}`;
          }}
        />
      ) : null}

      {scene === "publishing" ? (
        <PublishModeScene
          mode={publishMode}
          onMode={(m) => {
            setError(null);
            setPublishMode(m);
          }}
          onContinue={() => void savePublishMode()}
          busy={busy}
          error={error}
        />
      ) : null}

      {scene === "github" && !showRepos ? (
        <GithubScene
          busy={busy}
          error={props.ghError ?? error}
          onContinue={openGithub}
          alreadyHref={props.slug ? `/api/github/install/start?slug=${encodeURIComponent(props.slug)}&check=1` : undefined}
        />
      ) : null}

      {showRepos ? (
        <section className="rounded-3xl border border-line bg-surface p-6 sm:p-8">
          <h2 className="text-[22px] font-semibold tracking-tight text-ink">Which one is your site?</h2>
          <p className="mt-1 text-[15px] text-ink-muted">
            {props.repos!.length > 0 ? `Pick the repository ${domain ?? "your site"} is built from.` : `We can't see any repository on your GitHub yet. Give us access to the one ${domain ?? "your site"} is built from.`}
          </p>
          <ul className="mt-5 grid gap-2" data-verified={props.reposVerified ? "yes" : "no"}>
            {props.repos!.map((r) => (
              <li key={r}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void pick(r)}
                  className={cx("w-full rounded-xl border border-line bg-surface-2 px-4 py-3 text-left font-mono text-[14px] text-ink transition hover:border-accent disabled:opacity-50", FOCUS_RING)}
                >
                  {r}
                </button>
              </li>
            ))}
          </ul>
          {(error ?? props.ghError) ? <p className="mt-4 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-[14px] text-ink">{error ?? props.ghError}</p> : null}
          {props.slug && props.ghAccounts && props.ghAccounts.length > 1 ? (
            <p className="mt-4 text-[14px] text-ink-muted">
              These are from <span className="font-medium text-ink">{props.ghAccounts[0].login || "your first GitHub account"}</span>. Use{" "}
              {props.ghAccounts.slice(1).map((a, i) => (
                <span key={a.id}>
                  {i > 0 ? ", " : ""}
                  <a
                    href={`/api/github/install/start?slug=${encodeURIComponent(props.slug!)}&check=1&installation=${a.id}`}
                    className="underline decoration-line underline-offset-4 hover:text-ink"
                  >
                    {a.login || "another account"}
                  </a>
                </span>
              ))}{" "}
              instead.
            </p>
          ) : null}
          <div className="mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-t border-line-soft pt-5">
            <p className="text-[14px] text-ink-muted">
              {props.repos!.length > 0 ? "Not in the list? " : ""}Add it on GitHub, then come back to this tab.
              {props.keepRepos && props.keepRepos.length > 0 ? (
                <>
                  {" "}
                  Keep <span className="font-mono text-ink">{props.keepRepos.join(", ")}</span> ticked there too: your other site publishes through it.
                </>
              ) : null}
            </p>
            <button type="button" disabled={busy} onClick={openGithub} className={cx(BTN_SECONDARY, "px-4 py-2.5 text-[14px]")}>
              Open GitHub
            </button>
          </div>
        </section>
      ) : null}

      {scene === "google" ? (
        <GoogleScene
          p={{ kind: "ask" }}
          domain={domain}
          busy={busy}
          error={props.googleError}
          onContinueWithGoogle={() => {
            if (!props.slug) return;
            setBusy(true);
            window.location.href = `/api/oauth/google/start?slug=${encodeURIComponent(props.slug)}&returnTo=onboarding`;
          }}
          onContinue={() => router.refresh()}
        />
      ) : null}
    </SetupStageShell>
  );
}
