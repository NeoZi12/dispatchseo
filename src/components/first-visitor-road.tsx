import Link from "next/link";
import { CardMascot } from "@/components/card-mascot";
import { cx } from "@/components/ui/styles";
import type { FirstVisitorRoad as Road, RoadStep } from "@/lib/first-visitor-road";

// The top of Home's overview card while Google has not shown the site in a
// single search yet (lib/first-visitor-road.ts decides the stops; this only
// draws them). It takes the place of "People from Google: 0" over an empty
// chart: the same quiet label, then what is happening in the dispatcher's
// words, then the road itself - finished stops ticked green with the day
// they happened, the dispatcher sitting on the stop being waited on, and
// what usually comes next under the ones ahead.
//
// Same road shape as the journey bar in the header (a dot, then the stretch
// to the next stop), which steps aside while this shows: one road at a time.
// From sm it runs left to right; on a phone five stops don't fit, so it
// reads top to bottom with the dispatcher beside the current one.
//
// Server component. The dispatcher is the card mascot (an SVG that blinks
// in CSS, globals.css .dash-mascot), so the road costs no JavaScript.

const css = (v: Record<string, string | number>) => v as React.CSSProperties;

type State = "done" | "current" | "ahead";

function Dot({ state }: { state: State }) {
  if (state === "done") {
    return (
      <span aria-hidden="true" className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-ok/40 bg-ok-soft text-ok">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" className="h-2.5 w-2.5">
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      </span>
    );
  }
  if (state === "current") {
    return <span aria-hidden="true" className="h-3.5 w-3.5 shrink-0 rounded-full bg-accent shadow-[0_0_14px_2px_rgb(167_139_250/0.45)] ring-4 ring-accent/15" />;
  }
  return <span aria-hidden="true" className="mx-[3px] h-2.5 w-2.5 shrink-0 rounded-full border-2 border-surface-3 bg-canvas" />;
}

function Words({ step, state }: { step: RoadStep; state: State }) {
  const label = cx(
    "text-[13.5px] leading-tight sm:text-[14px]",
    state === "current" ? "font-semibold text-ink" : state === "done" ? "font-medium text-ink-muted" : "text-ink-faint",
  );
  return (
    <>
      {step.done && step.href ? (
        <Link href={step.href} className={cx(label, "block w-fit underline-offset-[3px] hover:text-ink hover:underline")}>
          {step.label}
        </Link>
      ) : (
        <p className={label}>{step.label}</p>
      )}
      <span className="sr-only">{state === "done" ? " (done)" : state === "current" ? " (you are here)" : " (still ahead)"}</span>
      <p className={cx("mt-1 text-[12.5px] leading-snug", state === "current" ? "text-ink-muted" : "text-ink-faint")}>{step.detail}</p>
    </>
  );
}

export function FirstVisitorRoad({ road, action }: { road: Road; /** At most one button (connect Search Console). */ action?: React.ReactNode }) {
  const stateOf = (i: number): State => (road.steps[i].done ? "done" : i === road.current ? "current" : "ahead");
  const last = road.steps.length - 1;
  return (
    <div className="relative isolate px-5 pb-1 pt-6 sm:px-8 sm:pt-7">
      {/* One soft violet glow where the dispatcher sits. */}
      <div aria-hidden="true" className="pointer-events-none absolute -top-24 right-0 -z-10 h-64 w-96 rounded-full bg-accent-strong/10 blur-3xl" />

      <p className="text-[14px] font-medium text-ink-muted">People from Google</p>
      <p className="arrive-up mt-2 text-balance text-[1.5rem] font-semibold leading-tight tracking-tight text-ink sm:text-[1.75rem]" style={css({ "--at": "220ms" })}>
        {road.title}
      </p>
      <p className="arrive-up mt-2.5 max-w-2xl text-[14.5px] leading-relaxed text-ink-muted" style={css({ "--at": "260ms" })}>
        {road.say}
      </p>
      {action ? <div className="mt-4">{action}</div> : null}

      {/* ---- from sm: left to right ---- */}
      <ol className="mt-4 hidden grid-cols-5 pt-14 sm:grid" aria-label="The road to your first visitor from Google">
        {road.steps.map((step, i) => {
          const state = stateOf(i);
          return (
            <li key={step.key} aria-current={state === "current" ? "step" : undefined} className="min-w-0">
              <div className="relative flex h-4 items-center">
                {state === "current" ? (
                  // Standing on the stop he's waiting at.
                  <CardMascot className="dash-mascot arrive-up absolute -left-[17px] bottom-full h-12 w-12 translate-y-[3px]" />
                ) : null}
                <span className="arrive-up flex shrink-0" style={css({ "--at": "320ms", "--i": i })}>
                  <Dot state={state} />
                </span>
                {/* The stretch after this stop: green once both ends are
                    done, green running into violet on the way to where we
                    are; past the last stop it fades on - the road goes on. */}
                <span
                  aria-hidden="true"
                  style={css({ "--at": "360ms", "--i": i })}
                  className={cx(
                    "arrive-grow mx-2 h-0.5 flex-1 rounded-full",
                    i === last
                      ? "bg-gradient-to-r from-surface-3 to-transparent"
                      : i < road.current - 1
                        ? "bg-ok/60"
                        : i === road.current - 1
                          ? "bg-gradient-to-r from-ok/60 to-accent/70"
                          : "bg-surface-3",
                  )}
                />
              </div>
              <div className="mt-3 pr-3">
                <Words step={step} state={state} />
              </div>
            </li>
          );
        })}
      </ol>

      {/* ---- phone: top to bottom ---- */}
      <ol className="mt-6 sm:hidden" aria-label="The road to your first visitor from Google">
        {road.steps.map((step, i) => {
          const state = stateOf(i);
          return (
            <li key={step.key} aria-current={state === "current" ? "step" : undefined} className="arrive-up flex gap-3.5" style={css({ "--at": "320ms", "--i": i, "--step": "60ms" })}>
              <div className="flex w-4 shrink-0 flex-col items-center">
                <span className="flex h-5 items-center">
                  <Dot state={state} />
                </span>
                {i === last ? null : (
                  <span
                    aria-hidden="true"
                    className={cx(
                      "my-1 w-0.5 flex-1 rounded-full",
                      i < road.current - 1 ? "bg-ok/60" : i === road.current - 1 ? "bg-gradient-to-b from-ok/60 to-accent/70" : "bg-surface-3",
                    )}
                  />
                )}
              </div>
              <div className={cx("min-w-0 flex-1", i === last ? "" : "pb-5")}>
                <Words step={step} state={state} />
              </div>
              {state === "current" ? <CardMascot className="dash-mascot h-10 w-10 shrink-0" /> : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
