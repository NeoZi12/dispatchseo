import Link from "next/link";
import type { AutopilotArticle } from "@/lib/autopilot/report";
import type { HostedQueue } from "@/lib/autopilot/queue";
import { keywordKey, keywordStatsBulk, type KeywordStats } from "@/lib/article-keyword-stats";
import { SearchIcon } from "@/components/ui/icons";
import { cx } from "@/components/ui/styles";
import { articleHref, articleStep, shortDate, statusLabel } from "../article-status";

// The half under the road on a new site's overview card, where "Times you
// showed up on Google: 0" would be: how many people search Google each month
// for the topics picked for this site, and the first few of them.
//
// Every number is one research already measured (the article's keyword on
// keywords / suggestions, the queue's own volume) - nothing is looked up
// here and nothing is estimated. It is the demand the articles go after,
// said as that: never a forecast of visitors. With no measured number at
// all (an older site, a thin market) it counts the topics instead.
//
// Streamed (Suspense in hosted-report.tsx): the article keywords are one
// small read, and the card never waits on it.

type Topic = {
  key: string;
  title: string;
  volume: number | null;
  /** live = on the site; writing = in progress; next = still in the queue. */
  state: "live" | "writing" | "next";
  sub: string;
  href: string | null;
};

const SHOWN = 3;

const DOT: Record<Topic["state"], string> = {
  live: "bg-ok",
  writing: "bg-accent",
  next: "border-[1.5px] border-ink-faint/60",
};

export async function TopicDemand({
  projectId,
  articles,
  queue,
  nextTitles,
}: {
  projectId: string;
  articles: AutopilotArticle[];
  /** The Queue page's own list; null when it didn't load. */
  queue: Pick<HostedQueue, "upcoming"> | null;
  /** The report's next titles, standing in when the queue didn't load. */
  nextTitles: string[];
}) {
  // What the writer has taken on: live or on its way (a stopped one is not
  // a topic the site is going after).
  const written = articles.filter((a) => a.status !== "failed");
  const stats = await keywordStatsBulk(
    projectId,
    written.map((a) => a.keyword),
  ).catch(() => new Map<string, KeywordStats>());

  const fromArticles: Topic[] = written.map((a) => {
    const live = a.status === "published";
    return {
      key: a.draftId || a.runId || a.createdAt,
      title: a.title,
      volume: a.keyword ? (stats.get(keywordKey(a.keyword))?.volume ?? null) : null,
      state: live ? "live" : articleStep(a) != null ? "writing" : "next",
      sub: live ? `Live since ${shortDate(a.publishedAt ?? a.createdAt)}` : statusLabel(a),
      href: articleHref(a),
    };
  });
  // In progress first, then live newest first (the report's own order).
  fromArticles.sort((a, b) => Number(b.state === "writing") - Number(a.state === "writing"));
  const fromQueue: Topic[] = queue
    ? queue.upcoming.map((q) => ({
        key: `q-${q.suggestion_id}`,
        title: q.title,
        volume: q.volume,
        state: "next" as const,
        sub: q.expected_start ? `Up next, ${shortDate(q.expected_start)}` : "Up next",
        href: null,
      }))
    : nextTitles.map((title, i) => ({ key: `n-${i}`, title, volume: null, state: "next" as const, sub: "Up next", href: null }));

  const topics = [...fromArticles, ...fromQueue];
  const measured = topics.filter((t) => t.volume != null && t.volume > 0);
  const total = measured.reduce((s, t) => s + (t.volume ?? 0), 0);
  // The site's own articles lead, but never crowd out what comes next.
  const shown = [...fromArticles.slice(0, fromQueue.length ? SHOWN - Math.min(2, fromQueue.length) : SHOWN), ...fromQueue].slice(0, SHOWN);
  const rest = topics.length - shown.length;

  return (
    <div>
      <p className="text-[14px] font-medium text-ink-muted">{total > 0 ? "People searching for your topics" : "Topics picked for your site"}</p>
      <p className="mt-2 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <span className="text-[2rem] font-semibold leading-none tracking-tight text-ink tabular-nums">{(total > 0 ? total : topics.length).toLocaleString("en-US")}</span>
        {total > 0 ? <span className="text-[14px] font-medium text-ink-muted">a month</span> : null}
      </p>
      <p className="mt-3 flex items-center gap-2 text-[12.5px] text-ink-faint">
        <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full border-[1.5px] border-info" />
        {total > 0
          ? `Google searches for the ${measured.length === 1 ? "topic" : `${measured.length} topics`} researched for your site so far`
          : "Researched for your site, written one at a time"}
      </p>
      <ul className="mt-4 divide-y divide-line-soft">
        {shown.map((t) => (
          <li key={t.key} className="flex items-center gap-3.5 py-2.5 last:pb-0">
            <span aria-hidden="true" className={cx("h-2 w-2 shrink-0 rounded-full", DOT[t.state])} />
            <span className="min-w-0 flex-1">
              {t.href ? (
                <Link href={t.href} className="block truncate text-[14px] font-medium text-ink underline-offset-[3px] hover:underline" title={t.title}>
                  {t.title}
                </Link>
              ) : (
                <span className="block truncate text-[14px] font-medium text-ink" title={t.title}>
                  {t.title}
                </span>
              )}
              <span className="mt-0.5 block text-[12.5px] text-ink-faint">{t.sub}</span>
            </span>
            {total > 0 ? (
              <span className="w-[4.5rem] shrink-0 text-right">
                <span className="flex items-center justify-end gap-1.5">
                  <SearchIcon className="h-3.5 w-3.5 shrink-0 text-ink-faint" />
                  <span className="text-[1.0625rem] font-semibold leading-6 tabular-nums text-ink-muted">{t.volume ? t.volume.toLocaleString("en-US") : "-"}</span>
                </span>
                <span className="block text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                  a month<span className="sr-only"> searching Google for it</span>
                </span>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      {rest > 0 ? (
        <p className="mt-3 text-[12.5px] text-ink-faint">
          and {rest} more {rest === 1 ? "topic" : "topics"} lined up
        </p>
      ) : null}
    </div>
  );
}

/** While the article keywords load: the same shape, no numbers. */
export function TopicDemandSkeleton() {
  return (
    <div aria-hidden="true">
      <p className="text-[14px] font-medium text-ink-muted">People searching for your topics</p>
      <div className="mt-3 h-7 w-28 animate-pulse rounded-md bg-surface-2 motion-reduce:animate-none" />
      <div className="mt-8 space-y-4">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-9 animate-pulse rounded-md bg-surface-2/70 motion-reduce:animate-none" />
        ))}
      </div>
    </div>
  );
}
