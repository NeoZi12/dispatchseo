"use client";

import { useEffect, useState } from "react";
import { cx, CONTROL, FOCUS_RING } from "@/components/ui/styles";
import { BTN_PRIMARY, BTN_QUIET, BTN_SECONDARY, Check, SceneCard, StepRow, type StepState } from "./primitives";
import { FrameStrip } from "./strip";
import { SHOTS } from "./shot";
import s from "./stage.module.css";

// The scenes of the setup stage. Each is pure: it renders the state it
// is given and reports clicks; the stage (or the preview) owns the state.
// The things only the customer can do - the address, an account, a plan
// (and the card for a paid one), GitHub, Google -
// and everything between them is ours and shows itself happening.

// ---------------------------------------------------------------- address

export type SiteVerdict =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "ok"; framework: string | null; host: string | null; hasBlog: boolean }
  /** `final`: no "wrong guess" button (a WordPress site served by its own
   *  PHP host is not a repo, whatever the owner believes). */
  | { kind: "refused"; platform: string; final?: boolean }
  | { kind: "unknown" };

// The host in whatever the customer has typed so far, once it looks like a
// domain ("neozino.dev", "https://neozino.dev/blog"), else null.
function faviconHost(value: string): string | null {
  const host = value
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .split(/[/?#\s]/)[0]
    .replace(/:\d+$/, "");
  return /^([a-z0-9-]+\.)+[a-z]{2,}$/.test(host) ? host : null;
}

// The site's icon inside the address field, fetched from Google's favicon
// service as soon as the text looks like a domain - so the customer sees
// "yes, that site" while still typing. Invisible until it has loaded, so a
// slow or missing icon never shows a broken image.
function SiteFavicon({ value }: { value: string }) {
  const host = faviconHost(value);
  const [src, setSrc] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!host) {
      setSrc(null);
      setLoaded(false);
      return;
    }
    const t = setTimeout(() => {
      setLoaded(false);
      setSrc(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`);
    }, 200);
    return () => clearTimeout(t);
  }, [host]);
  if (!src) return null;
  return (
    <img
      key={src}
      src={src}
      alt=""
      aria-hidden="true"
      width={28}
      height={28}
      onLoad={() => setLoaded(true)}
      onError={() => setLoaded(false)}
      className={cx("pointer-events-none absolute left-5 top-1/2 h-7 w-7 -translate-y-1/2 rounded-md transition-opacity duration-200", loaded ? "opacity-100" : "opacity-0")}
    />
  );
}

export function AddressScene({
  value,
  onChange,
  onSubmit,
  onOverride,
  onAnswer,
  verdict,
  busy,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  onOverride?: () => void;
  /** The check could not tell how the site is built: the owner's answer to
   *  "is its code in a GitHub repo?". With it, "unknown" is a question and
   *  its two buttons replace Continue; without it, "unknown" lets through. */
  onAnswer?: (onGithub: boolean) => void;
  verdict: SiteVerdict;
  busy?: boolean;
}) {
  const asking = verdict.kind === "unknown" && Boolean(onAnswer);
  const canGo = verdict.kind === "ok" || (verdict.kind === "unknown" && !asking);
  return (
    <SceneCard id="address" title="Enter your website" lead="We will check if it fits.">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (canGo) onSubmit();
        }}
      >
        <label htmlFor="site-address" className="sr-only">
          Website address
        </label>
        <div className="relative">
          <SiteFavicon value={value} />
          <input
            id="site-address"
            type="text"
            inputMode="url"
            autoComplete="url"
            spellCheck={false}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder="yoursite.com"
            className={cx(CONTROL, "h-16 rounded-2xl pr-5 text-[22px] tracking-tight transition-[padding] duration-200", faviconHost(value) ? "pl-14" : "pl-5")}
          />
          {verdict.kind === "checking" ? (
            <span aria-hidden="true" className="pointer-events-none absolute inset-x-5 bottom-2 h-[3px] overflow-hidden rounded-full">
              <span className={cx("block h-full w-full", s.shimmer)} />
            </span>
          ) : null}
        </div>

        <div className="mt-4 min-h-[4.5rem]" aria-live="polite">
          {verdict.kind === "checking" ? <p className="text-[14px] text-ink-faint">Taking a look…</p> : null}
          {verdict.kind === "ok" ? (
            <div className={cx("flex flex-wrap items-center gap-2 rounded-2xl border border-ok/30 bg-ok-soft px-4 py-3", s.pop)}>
              <span className="grid h-6 w-6 place-items-center rounded-full bg-ok text-canvas">
                <Check className="h-4 w-4" />
              </span>
              <span className="text-[15px] font-medium text-ink">We can work with this.</span>
              <span className="ml-auto flex flex-wrap gap-1.5">
                {verdict.framework ? <Chip>{verdict.framework}</Chip> : null}
                {verdict.host ? <Chip>on {verdict.host}</Chip> : null}
                <Chip>{verdict.hasBlog ? "has a blog" : "no blog yet"}</Chip>
              </span>
              <span className="basis-full text-[13.5px] text-ink-muted">You&apos;ll connect the GitHub repo its code lives in.</span>
            </div>
          ) : null}
          {verdict.kind === "refused" ? (
            <div className={cx("rounded-2xl border border-warn/30 bg-warn-soft px-4 py-3 text-[14.5px] leading-relaxed text-ink", s.pop)}>
              <p className="font-medium">This looks like a {verdict.platform} site.</p>
              <p className="mt-1 text-ink-muted">We write for sites built from code on GitHub, so we can&apos;t add articles to {verdict.platform} yet. Sorry - we&apos;d rather tell you now than after you&apos;ve paid.</p>
              {onOverride && !verdict.final ? (
                <button
                  type="button"
                  onClick={onOverride}
                  disabled={busy}
                  className={cx("mt-2 cursor-pointer text-[13.5px] text-ink-muted underline decoration-line underline-offset-4 hover:text-ink disabled:opacity-50", FOCUS_RING)}
                >
                  Wrong guess? My site&apos;s code is on GitHub - continue anyway
                </button>
              ) : null}
            </div>
          ) : null}
          {verdict.kind === "unknown" && !asking ? (
            <p className={cx("text-[14px] text-ink-muted", s.pop)}>We couldn&apos;t tell what it&apos;s built on. If its code is in a GitHub repo, you&apos;re good to go.</p>
          ) : null}
          {asking ? (
            <div className={cx("rounded-2xl border border-[#8b5cf6]/30 bg-[#8b5cf6]/[0.07] px-4 py-3.5", s.pop)}>
              <p className="text-[15.5px] font-medium text-ink">Is this site&apos;s code in a GitHub repo?</p>
              <p className="mt-1 text-[13.5px] leading-relaxed text-ink-muted">
                We couldn&apos;t tell how it&apos;s built, and the repo is where your articles get published. Sites made with Lovable, Next.js or Astro usually have one. Sites on WordPress or a hosting control panel usually
                don&apos;t.
              </p>
            </div>
          ) : null}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-3">
          {asking ? (
            <>
              <button type="button" className={BTN_PRIMARY} onClick={() => onAnswer?.(true)} disabled={busy}>
                <GithubMark />
                Yes, it&apos;s on GitHub
              </button>
              <button type="button" className={BTN_QUIET} onClick={() => onAnswer?.(false)} disabled={busy}>
                No, or I&apos;m not sure
              </button>
            </>
          ) : (
            <button type="submit" className={BTN_PRIMARY} disabled={!canGo || busy}>
              Continue
              <Arrow />
            </button>
          )}
        </div>
      </form>
    </SceneCard>
  );
}

function Chip({ children }: { children: React.ReactNode }) {
  return <span className="rounded-full border border-line bg-surface px-2.5 py-1 text-[12.5px] text-ink-muted">{children}</span>;
}

// ----------------------------------------------------------------- github

export function GithubScene({ onContinue, handoffHref, alreadyHref, busy, error }: { onContinue: () => void; handoffHref?: string; /** GitHub's sign-in, for an account that already has the app (install/start?check=1). */ alreadyHref?: string; busy?: boolean; error?: string | null }) {
  return (
    <SceneCard
      id="github"
      actionFirst
      title="Connect GitHub"
      lead="GitHub opens in a new tab. Three clicks there, then come back to this one."
      action={
        <>
          <button type="button" className={BTN_PRIMARY} onClick={onContinue} disabled={busy}>
            <GithubMark />
            Open GitHub
          </button>
          {alreadyHref ? (
            <p className="basis-full text-center">
              <a href={alreadyHref} className="text-[14px] text-ink-muted underline decoration-line underline-offset-4 hover:text-ink">
                Already installed DispatchSEO on GitHub? Find my repositories.
              </a>
            </p>
          ) : null}
          {handoffHref ? (
            <p className="basis-full text-center">
              <a href={handoffHref} className="text-[14px] text-ink-muted underline decoration-line underline-offset-4 hover:text-ink">
                Not the person with the code? Send this link to whoever is.
              </a>
            </p>
          ) : null}
        </>
      }
    >
      <FrameStrip
        frames={[
          { caption: "If asked where to install: pick the account that owns your site.", ...SHOTS.githubWhere },
          { caption: "Click \u201cOnly select repositories\u201d, then pick your site.", ...SHOTS.githubPickRepo },
          { caption: "Click \u201cInstall & Authorize\u201d.", ...SHOTS.githubInstall },
        ]}
      />
      {error ? <p className="mt-5 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-[14px] text-ink">{error}</p> : null}
    </SceneCard>
  );
}

function GithubMark() {
  return (
    <svg viewBox="0 0 16 16" className="h-[18px] w-[18px]" aria-hidden="true" fill="currentColor">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

// ------------------------------------------------------------------ setup

/** The one automatic step, after both human trips (GitHub, then Google):
 *  read the site, find where articles live, switch on /blog when there is
 *  no blog, and - when the Google step found the site missing from Search
 *  Console - place Google's verification file in the SAME change, so one
 *  deploy carries both; then check the blog answers and ask Google to
 *  confirm. Nothing to click. The work runs on our side, so closing the tab
 *  changes nothing: coming back lands on this scene at its current state.
 *  Only when Google will not confirm do we show the short by-hand guide,
 *  and Continue is available from the moment the blog answers. */
export type BlogProgress = {
  reading: StepState;
  locating: StepState;
  switching: StepState;
  live: StepState;
  /** 'existing' = the repo has a blog, articles go there; 'hosted' = we host
   *  it at /blog and switched the route on. */
  mode: "existing" | "hosted" | null;
  domain: string;
  /** The crawl could not read the site: ask one sentence, right here. */
  needsSentence?: boolean;
  /** Google's side of the same deploy. null = the site was already in
   *  Search Console, nothing to add. */
  google: null | { file: StepState; confirm: StepState; stuck?: boolean; consoleHref?: string };
};

export function BlogScene({ p, sentence, onSentence, onContinue }: { p: BlogProgress; sentence?: string; onSentence?: (v: string) => void; onContinue: () => void }) {
  const url = `${p.domain.replace(/^https?:\/\//, "")}/blog`;
  const blogLive = p.live === "done";
  const googleDone = !p.google || p.google.confirm === "done" || p.google.stuck;
  const allDone = blogLive && googleDone;
  const title = !blogLive ? "Setting up your site" : p.google?.stuck ? "Your blog is live. One thing Google wouldn’t confirm yet" : allDone ? "Your site is ready." : "Your blog is live. Waiting for Google";
  const lead = !blogLive
    ? "Nothing to do - watch it happen. You can close this tab; it carries on without you."
    : p.google?.stuck
      ? "We added your site to Search Console and the verification file is on your site, but Google hasn’t confirmed it yet. Your articles don’t wait on this. If you’d rather not wait either, the two-minute version by hand is below."
      : allDone
        ? `Articles will appear at ${url}${p.google ? ", and Google has confirmed the site is yours" : ""}. Nothing for you to do here.`
        : `Articles will appear at ${url}. Google usually confirms within a minute.`;
  return (
    <SceneCard
      id="blog"
      title={title}
      lead={lead}
      action={
        blogLive ? (
          <button type="button" className={BTN_PRIMARY} onClick={onContinue}>
            Continue
            <Arrow />
          </button>
        ) : undefined
      }
    >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <ol className="m-0 list-none p-0">
          <StepRow index={0} state={p.reading} label="Reading your site" detail={p.reading === "done" ? "What you sell, and to whom." : undefined} />
          <StepRow
            index={1}
            state={p.locating}
            label="Finding where articles will live"
            detail={p.locating === "done" ? (p.mode === "existing" ? "You already have a blog. New articles go next to your posts." : "No blog yet. We’ll host one for you at /blog.") : undefined}
          />
          <StepRow
            index={2}
            state={p.switching}
            label={p.google ? (p.mode === "existing" ? "Adding Google’s verification file" : "Switching on /blog and adding Google’s verification file") : p.mode === "existing" ? "Checking we can publish" : "Switching on /blog"}
            detail={p.switching === "done" ? "One small change to your site, made by us. Nothing visible changes." : undefined}
          />
          <StepRow index={3} state={p.live} label="Live check" detail={p.live === "done" ? `${url} answers.` : undefined} />
          {p.google ? <StepRow index={4} state={p.google.stuck ? "doing" : p.google.confirm} label="Google confirms the site is yours" detail={p.google.confirm === "done" ? "It’s in your Search Console now." : undefined} /> : null}
        </ol>
        <MiniBrowser domain={p.domain} stage={p.live === "done" ? "live" : p.switching !== "todo" ? "loading" : p.reading !== "todo" ? "home" : "blank"} />
      </div>
      {p.needsSentence ? (
        <div className={cx("mt-6 rounded-2xl border border-accent/30 bg-accent-soft p-4", s.pop)}>
          <p className="text-[15px] font-medium text-ink">We couldn&apos;t read your site, so tell us in one sentence:</p>
          <p className="mt-0.5 text-[13.5px] text-ink-muted">What does it sell, and to whom?</p>
          <input value={sentence ?? ""} onChange={(e) => onSentence?.(e.target.value)} placeholder="Handmade leather bags for people who hate plastic" className={cx(CONTROL, "mt-3 h-12")} />
        </div>
      ) : null}
      {p.google?.stuck ? (
        <div className="mt-7">
          <FrameStrip
            frames={[
              { caption: "Type your address under \u201cURL prefix\u201d, click \u201cContinue\u201d.", ...SHOTS.gscPropertyType },
              { caption: "Click \u201cVerify\u201d. The file is already on your site.", ...SHOTS.gscVerify },
            ]}
          />
          <div className="mt-5 text-center">
            <a href={p.google.consoleHref ?? "https://search.google.com/search-console"} target="_blank" rel="noreferrer" className={BTN_QUIET}>
              Open Search Console
            </a>
            <p className="mt-4 text-[13.5px] text-ink-faint">We keep checking in the background and connect it the moment Google confirms.</p>
          </div>
        </div>
      ) : null}
    </SceneCard>
  );
}

/** A tiny browser showing the customer's domain, then /blog arriving. */
function MiniBrowser({ domain, stage }: { domain: string; stage: "blank" | "home" | "loading" | "live" }) {
  const host = domain.replace(/^https?:\/\//, "");
  return (
    <div className="overflow-hidden rounded-2xl border border-line-soft bg-surface-2" aria-hidden="true">
      <div className="flex items-center gap-2 border-b border-line-soft px-3 py-2">
        <span className="flex gap-1">
          <i className="h-2 w-2 rounded-full bg-line" />
          <i className="h-2 w-2 rounded-full bg-line" />
          <i className="h-2 w-2 rounded-full bg-line" />
        </span>
        <span className="ml-1 flex h-6 flex-1 items-center rounded-md bg-surface px-2 font-mono text-[11.5px] text-ink-muted">
          {stage === "blank" ? "" : host}
          {stage === "loading" || stage === "live" ? <span className="text-accent">/blog</span> : null}
          {stage === "loading" ? <span className={cx("ml-px inline-block h-3 w-px bg-ink", s.caret)} /> : null}
        </span>
      </div>
      <div className="min-h-[9.5rem] p-4">
        {stage === "home" ? (
          <div className={cx("space-y-2", s.riseIn)}>
            <span className="block h-3 w-2/3 rounded bg-surface-3" />
            <span className="block h-2 w-1/2 rounded bg-surface-3" />
            <span className="mt-4 block h-16 w-full rounded-lg bg-surface-3" />
          </div>
        ) : null}
        {stage === "loading" ? (
          <div className={cx("space-y-2", s.pageSkeleton)}>
            <span style={{ width: "60%" }} />
            <span style={{ width: "40%" }} />
            <span style={{ width: "90%" }} />
            <span style={{ width: "75%" }} />
          </div>
        ) : null}
        {stage === "live" ? (
          <div className={s.pop}>
            <p className="text-[15px] font-semibold text-ink">Blog</p>
            <p className="mt-1 text-[12.5px] text-ink-muted">Your first article is on its way.</p>
            <div className="mt-3 flex items-center gap-2 rounded-lg bg-ok-soft px-2.5 py-1.5 text-[12px] font-medium text-ok">
              <Check className="h-3.5 w-3.5" /> live at {host}/blog
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ----------------------------------------------------------------- google

/** Google is a setup step, done once (owner, 2026-11-05: "everything in the
 *  setup, then you never do anything again"). One trip: the account chooser
 *  and the consent screen, both shown as real screenshots first. Back here
 *  we look for the domain in that account's Search Console and say what we
 *  found; when it isn't there, the next (automatic) step adds and verifies
 *  it, so the person never opens Search Console. */
export type GoogleProgress = { kind: "ask" } | { kind: "checking" } | { kind: "found"; property: string } | { kind: "missing" };

export function GoogleScene({ p, domain, onContinueWithGoogle, onContinue, busy, error }: { p: GoogleProgress; domain: string; onContinueWithGoogle: () => void; onContinue: () => void; busy?: boolean; error?: string | null }) {
  const host = domain.replace(/^https?:\/\//, "");
  const settled = p.kind === "found" || p.kind === "missing";
  const title = p.kind === "ask" || p.kind === "checking" ? "Connect Google" : "Google is connected.";
  const lead =
    p.kind === "ask"
      ? "Two clicks on Google, so you can see your visitors."
      : p.kind === "checking"
        ? "Back from Google. One moment."
        : p.kind === "found"
          ? `Clicks and impressions for ${host} will show on your Home as Google starts showing your pages.`
          : `${host} isn’t in your Search Console yet. We add it for you in the next step - nothing to do.`;
  return (
    <SceneCard
      id="google"
      title={title}
      lead={lead}
      // The button sits above the walkthrough (owner, 2026-11-09): the two
      // frames explain what Google will show, they are not the step.
      actionFirst={p.kind === "ask"}
      action={
        p.kind === "ask" ? (
          <button type="button" className={BTN_PRIMARY} onClick={onContinueWithGoogle} disabled={busy}>
            <GoogleG />
            Open Google
          </button>
        ) : settled ? (
          <button type="button" className={BTN_PRIMARY} onClick={onContinue}>
            Continue
            <Arrow />
          </button>
        ) : undefined
      }
    >
      {p.kind === "ask" ? (
        <FrameStrip
          frames={[
            { caption: "Pick your Google account.", ...SHOTS.googleAccounts },
            { caption: "Click \u201cContinue\u201d.", ...SHOTS.googleConsent },
          ]}
        />
      ) : null}
      {p.kind === "checking" ? (
        <ol className="mx-auto m-0 max-w-md list-none p-0">
          <StepRow index={0} state="doing" label={`Looking for ${host} in your Search Console`} />
        </ol>
      ) : null}
      {settled ? (
        <div className={cx("mx-auto flex max-w-lg items-center gap-3 rounded-2xl border border-ok/30 bg-ok-soft px-4 py-3", s.pop)}>
          <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-ok text-canvas">
            <Check className="h-4 w-4" />
          </span>
          <span className="text-[15px] text-ink">
            {p.kind === "found" ? (
              <>
                Found <span className="font-medium">{p.property}</span> in your Search Console.
              </>
            ) : (
              <>Google access granted. We&apos;ll add {host} to your Search Console next.</>
            )}
          </span>
        </div>
      ) : null}
      {error ? <p className="mt-5 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-[14px] text-ink">{error}</p> : null}
    </SceneCard>
  );
}

function GoogleG() {
  return (
    <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" aria-hidden="true">
      <path fill="#fff" d="M21.6 12.2c0-.7-.1-1.4-.2-2H12v3.9h5.4c-.2 1.2-.9 2.3-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.4z" opacity="0.95" />
      <path fill="#fff" d="M12 22c2.7 0 5-.9 6.6-2.4l-3.2-2.5c-.9.6-2 1-3.4 1-2.6 0-4.8-1.8-5.6-4.1H3.1v2.6C4.8 19.8 8.1 22 12 22z" opacity="0.8" />
      <path fill="#fff" d="M6.4 14c-.2-.6-.3-1.3-.3-2s.1-1.4.3-2V7.4H3.1C2.4 8.8 2 10.4 2 12s.4 3.2 1.1 4.6L6.4 14z" opacity="0.65" />
      <path fill="#fff" d="M12 5.9c1.5 0 2.8.5 3.8 1.5l2.8-2.8C17 3 14.7 2 12 2 8.1 2 4.8 4.2 3.1 7.4L6.4 10c.8-2.3 3-4.1 5.6-4.1z" opacity="0.9" />
    </svg>
  );
}

// ---------------------------------------------------------------- account

/** Step 2: an account. Three ways in, one screen: GitHub (the one most
 *  people pick, since the site's code is there anyway), Google, or a link by
 *  email. The terms box is the clickwrap /signup has. */
export function AccountScene({
  domain,
  accept,
  onAccept,
  onProvider,
  email,
  onEmail,
  onEmailSubmit,
  sentTo,
  onOtherWay,
  onChangeAddress,
  busy,
  error,
}: {
  domain: string;
  accept: boolean;
  onAccept: (v: boolean) => void;
  onProvider: (p: "github" | "google") => void;
  email: string;
  onEmail: (v: string) => void;
  onEmailSubmit: () => void;
  sentTo: string | null;
  /** Leaves the "check your inbox" screen for the sign-in buttons again. */
  onOtherWay?: () => void;
  onChangeAddress?: () => void;
  busy?: boolean;
  error?: string | null;
}) {
  if (sentTo) {
    return (
      <SceneCard id="account" title="Check your inbox" lead={`We sent a sign-in link to ${sentTo}. Open it on this device and setup carries on from here.`}>
        <p className="text-[14px] text-ink-muted">
          Nothing there after a minute? Check spam, or{" "}
          {onOtherWay ? (
            <button type="button" onClick={onOtherWay} className="rounded underline decoration-line underline-offset-4 hover:text-ink">
              use a different email or sign in another way
            </button>
          ) : (
            "send another"
          )}
          .
        </p>
      </SceneCard>
    );
  }
  return (
    <SceneCard id="account" title="Create your account" lead={`${domain} fits. Next, an account so your articles have a home.`}>
      {/* Order (owner, 2026-11-09): the two sign-in buttons first, then the
          email fallback behind an "or", and the Terms tick last. */}
      <div className="grid gap-3 sm:grid-cols-2">
        <button type="button" className={cx(BTN_PRIMARY, "w-full")} onClick={() => onProvider("github")} disabled={busy}>
          <GithubMark />
          Continue with GitHub
        </button>
        <button type="button" className={cx(BTN_SECONDARY, "w-full")} onClick={() => onProvider("google")} disabled={busy}>
          <GoogleG />
          Continue with Google
        </button>
      </div>
      <div className="my-5 flex items-center gap-3 text-[12px] font-medium uppercase tracking-wider text-ink-faint" aria-hidden="true">
        <span className="h-px flex-1 bg-line" />
        or
        <span className="h-px flex-1 bg-line" />
      </div>
      <form
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          onEmailSubmit();
        }}
      >
        <input
          type="email"
          value={email}
          onChange={(e) => onEmail(e.target.value)}
          placeholder="Your email"
          autoComplete="email"
          className={cx(CONTROL, "h-12 flex-1 rounded-xl text-[15px]")}
        />
        <button
          type="submit"
          className={cx(/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim()) ? BTN_PRIMARY : BTN_SECONDARY, "h-12 whitespace-nowrap px-5 py-0 text-[15px] transition-all duration-300")}
          disabled={busy}
        >
          Email me a link
        </button>
      </form>
      <label className="mt-6 flex cursor-pointer items-start gap-3 text-[13.5px] text-ink-muted">
        <input type="checkbox" checked={accept} onChange={(e) => onAccept(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[#8b5cf6]" />
        <span>
          I agree to the{" "}
          <a href="/terms" target="_blank" className="text-ink underline decoration-line underline-offset-4">
            Terms
          </a>{" "}
          and{" "}
          <a href="/privacy" target="_blank" className="text-ink underline decoration-line underline-offset-4">
            Privacy Policy
          </a>
          .
        </span>
      </label>
      {error ? <p className="mt-4 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-[14px] text-ink">{error}</p> : null}
      {onChangeAddress ? (
        <button type="button" onClick={onChangeAddress} className="mt-4 rounded text-[13px] text-ink-faint underline decoration-line underline-offset-4 hover:text-ink">
          Use a different address
        </button>
      ) : null}
    </SceneCard>
  );
}

// ------------------------------------------------------------------- plan

export type PaidTier = "starter" | "growth" | "scale";
export type PlanTier = "free" | PaidTier;
export type PlanInterval = "month" | "year";
export type PlanChoice = { tier: PlanTier; interval: PlanInterval };

/** One paid plan as the plan step shows it. Every number comes from
 *  billing.ts on the server (TIER_LIMITS, annualCharge, annualSavingsPct,
 *  articlesPerMonthFor) - none is typed here. */
export type PlanOffer = {
  tier: PaidTier;
  name: string;
  /** Articles a month on the plan (the owner's pool). */
  perMonth: number;
  /** Websites the plan covers (TIER_LIMITS sites). Optional so the card
   *  simply drops the row if the server does not send it. */
  sites?: number;
  /** Per month, billed monthly. */
  monthly: number;
  /** Null = no yearly product on this deployment. */
  yearly: { perMonth: number; charge: number; savePct: number } | null;
};
export type PlanMenu = {
  /** Null = the free plan is closed: no Free card. */
  free: { perMonth: number } | null;
  paid: PlanOffer[];
  /** Every paid plan can be bought yearly, so the toggle shows. */
  yearly: boolean;
};

// The same rule as billing.ts priceLabel (server-only, so not importable
// here): whole dollars plain, half-dollars with cents, never rounded.
const money = (n: number) => (Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`);

/** Who each plan is for, one short row (owner, 2026-11-09): the same
 *  words as the landing's pricing cards and /plans. */
const WHO: Record<PlanTier, string> = {
  free: "Try it on a side project",
  starter: "Steady start, monthly articles",
  growth: "Serious about traffic",
  scale: "All in on content",
};

// Plans are stated per month everywhere, flat (owner, 2026-11-11): 5 / 15 /
// 30, the same count the landing cards show.
const perMonthLine = (n: number) => (n === 1 ? "1 article a month" : `${n} articles a month`);
// The plan's websites, worded as on every plan card: "1 website", "Up to 3
// websites" (an owner may use fewer sites than the plan covers).
const sitesLine = (n: number) => (n === 1 ? "1 website" : `Up to ${n} websites`);
// Three rows at most after the pace (and the websites row on a paid card).
const PAID_ROWS = ["Topics people search for", "Rankings and analytics", "No badge"];
const FREE_ROWS = ["Topics people search for", "Your Google stats", "Small DispatchSEO badge"];

function PlanCard({
  tier,
  name,
  price,
  billing,
  pace,
  who,
  rows,
  popular,
  on,
  busy,
  onPick,
}: {
  tier: PlanTier;
  name: string;
  price: string;
  billing: string;
  /** "5 articles a month": the first row, in bold. */
  pace: string;
  who: string;
  rows: string[];
  popular?: boolean;
  on: boolean;
  busy?: boolean;
  onPick: (tier: PlanTier) => void;
}) {
  // The landing's pricing card (landing.css .plan), shortened to fit the
  // stage: same border, radius, type sizes, floating "Most popular" pill and
  // violet ticks; picking a card gives it the hero-plan's 2px violet border.
  return (
    <label
      className={cx(
        "relative flex cursor-pointer flex-col rounded-2xl border bg-surface px-5 pb-5 pt-6 transition duration-200 motion-reduce:transition-none",
        on
          ? "border-2 border-accent-strong shadow-[0_0_60px_-24px_rgba(139,92,246,0.7)]"
          : "border-line hover:-translate-y-0.5 hover:border-ink-faint/50 motion-reduce:hover:translate-y-0",
        "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent/70 has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-surface",
        busy ? "pointer-events-none opacity-60" : "",
      )}
    >
      <input type="radio" name="plan" value={tier} checked={on} onChange={() => onPick(tier)} disabled={busy} className="sr-only" />
      {popular ? (
        <span className="absolute -top-3 left-5 rounded-full bg-accent-strong px-3 py-1 text-[11.5px] font-bold tracking-wide text-white">Most popular</span>
      ) : null}

      <span className="flex items-center justify-between gap-2">
        <span className="text-[17px] font-bold text-ink">{name}</span>
        <span
          aria-hidden="true"
          className={cx("grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full border-2 transition-colors", on ? "border-accent bg-accent" : "border-line")}
        >
          {on ? <span className="h-1.5 w-1.5 rounded-full bg-white" /> : null}
        </span>
      </span>

      <span className="mt-2 flex items-baseline gap-1">
        <span className="text-[36px] font-extrabold leading-none tracking-tight text-white tabular-nums">{price}</span>
        <span className="text-[14px] font-semibold text-ink-faint">/mo</span>
      </span>
      <span className="mt-1.5 text-[13px] font-medium text-ink-muted">{billing}</span>
      <span className="mt-1 text-[13.5px] font-medium text-accent">{who}</span>

      {/* Phones: only the picked card lists its rows, so four plans fit on
          a screen; from sm up every card shows them. A tick row is always ONE
          row (owner rule, 2026-11-09): nowrap here, and the grid only goes to
          four columns at xl, where a card is wide enough for the longest row. */}
      <ul className={cx("mt-5 space-y-1 text-[14px] text-ink", on ? "block" : "hidden sm:block")}>
        {[pace, ...rows].map((r, i) => (
          <li key={r} className={cx("flex items-center gap-2.5 py-1 whitespace-nowrap", i === 0 ? "font-semibold" : "")}>
            <Check className="h-4 w-4 shrink-0 text-accent" delay={i * 40} />
            <span>{r}</span>
          </li>
        ))}
      </ul>
    </label>
  );
}

/** Step 3: every new site picks a plan here. Free goes straight on to
 *  GitHub; a paid plan goes through Polar first. */
export function PlanScene({
  menu,
  choice,
  onChoice,
  onContinue,
  domain,
  busy,
  error,
}: {
  menu: PlanMenu;
  choice: PlanChoice;
  onChoice: (c: PlanChoice) => void;
  onContinue: () => void;
  domain: string;
  busy?: boolean;
  error?: string | null;
}) {
  const yearly = menu.yearly && choice.interval === "year";
  const picked = choice.tier === "free" ? null : (menu.paid.find((o) => o.tier === choice.tier) ?? null);
  const pick = (tier: PlanTier) => onChoice({ ...choice, tier });
  const bestSave = Math.max(0, ...menu.paid.map((o) => o.yearly?.savePct ?? 0));
  const cards = (menu.free ? 1 : 0) + menu.paid.length;

  const cta = picked
    ? yearly && picked.yearly
      ? `Continue to payment · ${money(picked.yearly.charge)}/year`
      : `Continue to payment · ${money(picked.monthly)}/month`
    : "Start free";

  return (
    // The plan cards need more room than one column of text: from lg up
    // this scene reaches past the stage's column, still centred under it.
    <div className="lg:-mx-28 xl:-mx-44">
      <SceneCard
        id="checkout"
        title="Pick your plan"
        lead={`How often should we publish on ${domain}? You can switch plans any time.`}
        action={
          <>
            <button type="button" className={BTN_PRIMARY} onClick={onContinue} disabled={busy}>
              {cta}
              <Arrow />
            </button>
            <span className="text-[13px] text-ink-faint">{picked ? "Cancel any time." : "No card needed."}</span>
          </>
        }
      >
        {menu.yearly ? (
          <div role="radiogroup" aria-label="Billing period" className="mx-auto mb-6 flex w-fit items-center gap-1 rounded-xl border border-line-soft bg-surface-2 p-1">
            {(["month", "year"] as const).map((iv) => {
              const on = choice.interval === iv;
              return (
                <label
                  key={iv}
                  className={cx(
                    "cursor-pointer rounded-lg px-4 py-2 text-[13.5px] font-medium transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent/70",
                    on ? "bg-surface-3 text-ink shadow-sm" : "text-ink-muted hover:text-ink",
                  )}
                >
                  <input type="radio" name="interval" value={iv} checked={on} onChange={() => onChoice({ ...choice, interval: iv })} disabled={busy} className="sr-only" />
                  {iv === "month" ? "Monthly" : "Yearly"}
                  {iv === "year" && bestSave > 0 ? <span className="ml-1.5 text-ok">save up to {bestSave}%</span> : null}
                </label>
              );
            })}
          </div>
        ) : null}

        <fieldset className="min-w-0">
          <legend className="sr-only">Plan</legend>
          <div className={cx("grid gap-3.5 pt-3", cards >= 4 ? "sm:grid-cols-2 xl:grid-cols-4" : cards === 3 ? "md:grid-cols-3" : "sm:grid-cols-2")}>
            {menu.free ? (
              <PlanCard
                tier="free"
                name="Free"
                price="$0"
                billing="Free forever"
                pace={perMonthLine(menu.free.perMonth)}
                who={WHO.free}
                rows={FREE_ROWS}
                on={choice.tier === "free"}
                busy={busy}
                onPick={pick}
              />
            ) : null}
            {menu.paid.map((o) => {
              const y = yearly && o.yearly ? o.yearly : null;
              return (
                <PlanCard
                  key={o.tier}
                  tier={o.tier}
                  name={o.name}
                  price={money(y ? y.perMonth : o.monthly)}
                  billing={y ? `Billed ${money(y.charge)} a year, save ${y.savePct}%` : "Billed monthly"}
                  pace={perMonthLine(o.perMonth)}
                  who={WHO[o.tier]}
                  rows={[...(o.sites ? [sitesLine(o.sites)] : []), ...PAID_ROWS, ...(o.tier === "scale" ? ["Priority support"] : [])]}
                  popular={o.tier === "growth"}
                  on={choice.tier === o.tier}
                  busy={busy}
                  onPick={pick}
                />
              );
            })}
          </div>
        </fieldset>

        {error ? <p className="mt-5 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-[14px] text-ink">{error}</p> : null}
        {/* The point of purchase, so the express-consent line /plans carries
            (EU/UK 14-day withdrawal waiver - see app/plans/page.tsx). Shown
            whenever a paid plan is selected; the free plan buys nothing. */}
        {picked ? (
          <p className="mx-auto mt-6 max-w-[44rem] text-center text-[12.5px] leading-relaxed text-ink-faint">
            Your subscription renews automatically until you cancel. By subscribing you agree to the{" "}
            <a className="underline underline-offset-2 hover:text-ink-muted" href="/terms" target="_blank">
              terms of service
            </a>
            , and you ask us to start the service straight away - which means that once it has been fully performed you lose the 14-day right of
            withdrawal you would otherwise have as a consumer. Cancel any time from your billing page.
          </p>
        ) : null}
      </SceneCard>
    </div>
  );
}

// ------------------------------------------------------------- publishing

export type PublishMode = "auto" | "review";

type RouteNode = { key: string; label: string; icon: React.ReactNode; stop?: boolean };

const DOC_ICON = (
  <svg viewBox="0 0 20 20" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5.5 2.75h6l3 3v11.5h-9z" />
    <path d="M11.5 2.75v3h3M8 10h4.5M8 13h3" />
  </svg>
);
const YOU_ICON = (
  <svg viewBox="0 0 20 20" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="10" cy="7" r="3" />
    <path d="M4.5 16.5c.8-2.9 3-4.5 5.5-4.5s4.7 1.6 5.5 4.5" />
  </svg>
);
const SITE_ICON = (
  <svg viewBox="0 0 20 20" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2.75" y="4" width="14.5" height="12" rx="2" />
    <path d="M2.75 7.5h14.5M5.25 5.75h.01M7.25 5.75h.01" />
  </svg>
);

/** The route an article takes, drawn: article, (you,) your site. On the
 *  picked card a dot carries it along, straight through or with a stop. */
function Route({ nodes, on }: { nodes: RouteNode[]; on: boolean }) {
  const stops = nodes.some((n) => n.stop);
  return (
    <span aria-hidden="true" className="block rounded-xl border border-line-soft bg-surface-2/60 px-4 pb-3 pt-4">
      <span className="relative flex items-start justify-between">
        {/* The line runs centre to centre of the end nodes (w-14, h-9). */}
        <span className="absolute inset-x-[28px] top-[18px] h-px bg-line">
          {on ? (
            <span
              className={cx(
                "absolute top-1/2 -ml-1 -mt-1 h-2 w-2 rounded-full bg-accent shadow-[0_0_10px_rgba(167,139,250,0.8)]",
                stops ? cx("left-1/2", s.travelStop) : cx("left-full", s.travelDirect),
              )}
            />
          ) : null}
        </span>
        {nodes.map((n) => (
          <span key={n.key} className="relative flex w-14 flex-col items-center gap-1.5">
            <span
              className={cx(
                "grid h-9 w-9 place-items-center rounded-lg border bg-surface transition-colors",
                on && n.stop ? "border-accent/50 text-accent" : "border-line text-ink-muted",
              )}
            >
              {n.icon}
            </span>
            <span className={cx("whitespace-nowrap text-[11.5px] font-medium", on && n.stop ? "text-ink" : "text-ink-faint")}>{n.label}</span>
          </span>
        ))}
      </span>
    </span>
  );
}

function ModeCard({
  mode,
  title,
  line,
  nodes,
  recommended,
  on,
  busy,
  onPick,
}: {
  mode: PublishMode;
  title: string;
  line: string;
  nodes: RouteNode[];
  recommended?: boolean;
  on: boolean;
  busy?: boolean;
  onPick: (m: PublishMode) => void;
}) {
  // The plan step's card, one step earlier: same border, the same 2px violet
  // border and glow when picked, the same round radio at the top right.
  return (
    <label
      className={cx(
        "relative flex cursor-pointer flex-col gap-4 rounded-2xl border bg-surface p-4 transition duration-200 motion-reduce:transition-none sm:p-5",
        on
          ? "border-2 border-accent-strong shadow-[0_0_60px_-24px_rgba(139,92,246,0.7)]"
          : "border-line hover:-translate-y-0.5 hover:border-ink-faint/50 motion-reduce:hover:translate-y-0",
        "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent/70 has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-surface",
        busy ? "pointer-events-none opacity-60" : "",
      )}
    >
      <input type="radio" name="publish-mode" value={mode} checked={on} onChange={() => onPick(mode)} disabled={busy} className="sr-only" />
      <Route nodes={nodes} on={on} />
      <span className="block">
        <span className="flex items-center justify-between gap-3">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-[16.5px] font-bold text-ink">{title}</span>
            {recommended ? <span className="rounded-md bg-accent-soft px-1.5 py-0.5 text-[11.5px] font-semibold text-accent">Recommended</span> : null}
          </span>
          <span
            aria-hidden="true"
            className={cx("grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full border-2 transition-colors", on ? "border-accent bg-accent" : "border-line")}
          >
            {on ? <span className="h-1.5 w-1.5 rounded-full bg-white" /> : null}
          </span>
        </span>
        <span className="mt-1.5 block text-[14px] leading-relaxed text-ink-muted">{line}</span>
      </span>
    </label>
  );
}

/** The two choices as cards, each drawing the route an article takes. The
 *  setup's Publishing step and the dashboard's switch (Articles, Settings)
 *  render this same pair, so the choice looks the same wherever it's made. */
export function PublishModeCards({
  mode,
  onMode,
  busy,
  recommended = true,
}: {
  mode: PublishMode;
  onMode: (m: PublishMode) => void;
  busy?: boolean;
  /** The "Recommended" chip on the automatic card (setup asks; the
   *  dashboard just switches). */
  recommended?: boolean;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="sr-only">How articles go live</legend>
      <div className="grid gap-3.5 sm:grid-cols-2">
        <ModeCard
          mode="auto"
          title="Publish automatically"
          line="Each article goes live on your site the moment it's ready."
          nodes={[
            { key: "doc", label: "Article", icon: DOC_ICON },
            { key: "site", label: "Your site", icon: SITE_ICON },
          ]}
          recommended={recommended}
          on={mode === "auto"}
          busy={busy}
          onPick={onMode}
        />
        <ModeCard
          mode="review"
          title="Let me review each one"
          line="We email you when one is ready. Read it, edit if you like, and press Publish."
          nodes={[
            { key: "doc", label: "Article", icon: DOC_ICON },
            { key: "you", label: "You", icon: YOU_ICON, stop: true },
            { key: "site", label: "Your site", icon: SITE_ICON },
          ]}
          on={mode === "review"}
          busy={busy}
          onPick={onMode}
        />
      </div>
    </fieldset>
  );
}

/** Between the plan and GitHub: asked once, changeable in Settings. Each
 *  card draws the route an article takes, so the difference is seen, not
 *  read: straight to the site, or a stop with the owner first. */
export function PublishModeScene({
  mode,
  onMode,
  onContinue,
  busy,
  error,
}: {
  mode: PublishMode;
  onMode: (m: PublishMode) => void;
  onContinue: () => void;
  busy?: boolean;
  error?: string | null;
}) {
  return (
    <SceneCard
      id="publishing"
      title="How should articles go live?"
      action={
        <>
          <button type="button" className={BTN_PRIMARY} onClick={onContinue} disabled={busy}>
            Continue
            <Arrow />
          </button>
          <span className="text-[13px] text-ink-faint">You can change this any time in Settings.</span>
        </>
      }
    >
      <PublishModeCards mode={mode} onMode={onMode} busy={busy} />
      {error ? <p className="mt-5 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-[14px] text-ink">{error}</p> : null}
    </SceneCard>
  );
}

export function Arrow() {
  return (
    <svg viewBox="0 0 20 20" className="h-4 w-4" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 10h11M11 5l5 5-5 5" />
    </svg>
  );
}

export { BTN_QUIET };
