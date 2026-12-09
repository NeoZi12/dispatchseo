import "server-only";
import { createHash } from "node:crypto";
import { enqueue, type Job } from "@/lib/jobs";
import { getProjectById, publishTarget, type Project } from "@/lib/projects";
import { tokenForRef } from "@/lib/github";
import { githubApi } from "@/lib/repo-publish";
import { db } from "@/lib/db";
import { fetchProjectUrl } from "@/lib/url-guard";
import { notifyFirstArticleLive } from "@/lib/first-article-email";
import { captureServer } from "@/lib/posthog-server";
import { hostedArticleUrl, hostedPath, INDEX_PAGE_SIZE, listHostedPosts, renderHostedArticle, renderHostedFeed, renderHostedIndex, renderHostedSitemap, staticPages } from "@/lib/hosted-blog";

// The hosted blog as plain files in the site's own repo: for a site whose
// /blog cannot be forwarded to us.
//
// WHY. Forwarding (hosted-rewrite.ts) needs a host that takes a rule
// (Vercel, Netlify) or an app that runs on a server (Next.js, TanStack
// Start). A plain HTML site, an Astro, Vite, Hugo or Jekyll site on
// Cloudflare Pages or GitHub Pages, a Next.js static export: none of them
// has anywhere to forward from, so the plan ended as "manual". Setup refused
// such a site, and one launched before that refusal existed wrote articles
// nobody could reach (asgardencare.com, privatetutoringbali.com, 2026-12-09).
// Every one of those hosts does serve the files in the repo, so the blog's
// pages go there: one folder per article with its index.html, the blog's
// index, its sitemap and its feed, rendered by the same code that serves
// the hosted blog (hosted-blog.ts), so the pages are the same pages.
//
// HOW. One pull request on the forwarding branch carries every page that
// changed; on Auto it is merged at once (plain files cannot break a build).
// Each publish, edit and removal queues a sync (queueStaticBlogSync), and
// the daily pass syncs too, so a missed one costs a day at most. Pages are
// folders on purpose: <path>/<slug>/index.html is the one shape every static
// host serves, and its address ends in "/" (hostedArticleUrl adds it for
// these sites), which is where Cloudflare and GitHub Pages redirect anyway.
//
// Only where the folder is free: a file of the owner's at that path, or a
// page their framework builds there, leaves the plan "manual" as before.

/** The folder the host serves at the site's root, as a prefix ("public/",
 *  "static/", "" for the repo's root), or null when that is not known for
 *  sure. Paths are relative to the deployed app (hosted-rewrite.ts
 *  siteAppRoot). A server-rendered app is null: whether its server answers
 *  a folder's index.html is not something the repo says. */
export function staticSiteRoot(paths: string[], packageJson: string | null, nextConfig: string | null): string | null {
  const has = (p: string) => paths.includes(p);
  let deps: Record<string, unknown> = {};
  let scripts: Record<string, unknown> = {};
  if (packageJson) {
    try {
      const j = JSON.parse(packageJson) as { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown>; scripts?: Record<string, unknown> };
      deps = { ...(j.dependencies ?? {}), ...(j.devDependencies ?? {}) };
      scripts = j.scripts ?? {};
    } catch {
      return null;
    }
  }
  const dep = (n: string) => Object.prototype.hasOwnProperty.call(deps, n);
  const names = Object.keys(deps);
  if (dep("next") || paths.some((p) => /^next\.config\.(js|mjs|ts|cjs)$/.test(p))) {
    // A static export copies public/ into the files it uploads; a Next.js
    // server serves public/ files only at their exact name, never a
    // folder's index.html, and forwarding covers those anyway.
    return /\boutput\s*:\s*["'`]export["'`]/.test(nextConfig ?? "") ? "public/" : null;
  }
  const serverApp = names.some(
    (n) => /^@tanstack\/(react-|solid-)?start$/.test(n) || n.startsWith("@remix-run/") || n === "@react-router/dev" || n === "@angular/core" || n === "@11ty/eleventy" || n === "@builder.io/qwik-city" || n === "@solidjs/start" || n === "@analogjs/platform",
  );
  if (serverApp) return null;
  if (dep("astro") || dep("nuxt") || dep("vite") || dep("react-scripts") || dep("@vue/cli-service")) return "public/";
  if (dep("@sveltejs/kit") || dep("gatsby") || dep("@docusaurus/core")) return "static/";
  // Hugo: its own config file, or the generic one next to themes/layouts.
  if (paths.some((p) => /^hugo\.(toml|ya?ml|json)$/.test(p)) || (paths.some((p) => /^config\.(toml|ya?ml)$/.test(p)) && paths.some((p) => /^(themes|layouts)\//.test(p)))) return "static/";
  // Jekyll (GitHub Pages' own): an HTML file with no front matter is copied as it is.
  if (has("_config.yml") || has("_config.yaml")) return "";
  // A site of plain files: an index.html at the top and nothing that builds it.
  if (has("index.html") && typeof scripts.build !== "string") return "";
  return null;
}

/** The files this module writes inside the blog's folder, and only those. */
const OURS = /^(index\.html|sitemap\.xml|feed\.xml|[^/]+\/index\.html)$/;

/** A page the hosted blog rendered (hosted-blog.ts shell), wherever it is
 *  served from: our forwarding, or the site's own copy of these files. */
export function ourPage(html: string): boolean {
  return html.includes('<meta name="generator" content="DispatchSEO">');
}

/** Is the blog's folder (or its address) already somebody's? `oursIndex`:
 *  the folder's index.html is there and is one of our pages (read by the
 *  caller). Without that, ANY file in the folder is the owner's: a hand-made
 *  blog/index.html and blog/post/index.html have exactly our shape. */
export function staticPathTaken(paths: string[], dir: string, path: string, oursIndex = false): boolean {
  const folder = `${dir}${path}/`;
  const inside = paths.filter((p) => p.startsWith(folder));
  if (inside.length && (!oursIndex || inside.some((p) => !OURS.test(p.slice(folder.length))))) return true;
  // A file the host or the generator serves at that address.
  for (const ext of ["html", "md", "markdown"]) {
    if (paths.includes(`${dir}${path}.${ext}`) || paths.includes(`${path}.${ext}`)) return true;
  }
  if (dir !== "" && paths.some((p) => p.startsWith(`${path}/`))) return true;
  // A page the framework builds at that address (Astro, Gatsby, Nuxt,
  // SvelteKit routes; Hugo and Jekyll content sections).
  const route = new RegExp(`^(src/)?(pages|routes|app|content|_pages)/${path}(/|\\.|$)`);
  return paths.some((p) => route.test(p));
}

/** A slug that is safe as one folder name. */
function folderSafe(slug: string): boolean {
  return Boolean(slug) && !slug.includes("/") && !slug.includes("\\") && !slug.startsWith(".") && slug.length <= 200;
}

/** Every file of the blog, keyed by its path inside the blog's folder. */
export async function renderStaticBlog(project: Project): Promise<Map<string, string>> {
  // The pages print addresses with the trailing slash only when the row says
  // these are folder pages; a first sync runs before the row says so.
  const p: Project = staticPages(project) ? project : { ...project, hosted_rewrite_state: "opened:static" };
  const posts = (await listHostedPosts(p.id, 2_000)).filter((x) => folderSafe(x.slug));
  const files = new Map<string, string>();
  // One page holds the whole list: a static file has no ?page=. The total
  // passed keeps the pager (whose links would need a server) away.
  files.set("index.html", await renderHostedIndex(p, posts, { page: 1, total: Math.min(posts.length, INDEX_PAGE_SIZE) }));
  for (const post of posts) files.set(`${post.slug}/index.html`, await renderHostedArticle(p, post));
  files.set("sitemap.xml", renderHostedSitemap(p, posts));
  files.set("feed.xml", await renderHostedFeed(p, posts));
  return files;
}

/** Git's own id for a file's content, to tell which pages changed without
 *  reading any of them back. */
export function blobSha(content: string): string {
  const buf = Buffer.from(content, "utf8");
  return createHash("sha1").update(Buffer.concat([Buffer.from(`blob ${buf.length}\0`), buf])).digest("hex");
}

export type StaticSync =
  | { result: "same" }
  | { result: "opened" | "merged"; url: string }
  | { result: "skipped"; why: string };

/** The forwarding branch: a site has either a rule or these pages on it,
 *  never both, and mergeRewritePr only ever merges this branch. */
export const PAGES_BRANCH = "dispatchseo/hosted-blog";

/**
 * Bring the repo's copy of the blog up to date: one pull request with every
 * page that changed (and the folders of articles no longer published taken
 * out). `merge`: merge it here when the site is on Auto (every sync after
 * the first; the first goes through mergeRewritePr like any forwarding).
 */
export async function syncStaticBlog(project: Project, opts: { merge?: boolean } = {}): Promise<StaticSync> {
  const repo = project.github_repo;
  if (!repo || !project.hosted_key) return { result: "skipped", why: "no repository or hosted key" };
  const token = await tokenForRef(project);
  if (!token) return { result: "skipped", why: "no GitHub access" };
  const info = await githubApi(token, "GET", `/repos/${repo}`);
  // Access taken away or the repository gone: the owner's doing, and the
  // dashboard shows it. Not a job failure (no alert, no banner).
  if (info.status === 403 || info.status === 404) return { result: "skipped", why: `the repository can't be read (HTTP ${info.status})` };
  if (info.status !== 200) throw new Error(`could not read the repository (HTTP ${info.status})`);
  const baseBranch = String(info.json?.default_branch ?? "main");
  const ref = await githubApi(token, "GET", `/repos/${repo}/git/ref/${encodeURIComponent(`heads/${baseBranch}`)}`);
  const headSha = (ref.json?.object as { sha?: string } | undefined)?.sha;
  if (!headSha) throw new Error("could not read the default branch");
  const head = await githubApi(token, "GET", `/repos/${repo}/git/commits/${headSha}`);
  const baseTree = (head.json?.tree as { sha?: string } | undefined)?.sha;
  if (!baseTree) throw new Error("could not read the default branch's files");
  const treeRes = await githubApi(token, "GET", `/repos/${repo}/git/trees/${baseTree}?recursive=1`);
  if (treeRes.status !== 200 || treeRes.json?.truncated === true) return { result: "skipped", why: "the repository's file list was not read in full" };
  const blobs = new Map<string, string>();
  for (const e of (treeRes.json?.tree as { path?: string; type?: string; sha?: string }[] | undefined) ?? []) {
    if (e.type === "blob" && e.path && e.sha) blobs.set(e.path, e.sha);
  }
  const paths = [...blobs.keys()];
  const { siteAppRoot } = await import("@/lib/hosted-rewrite");
  const app = siteAppRoot(paths);
  if (app.ambiguous) return { result: "skipped", why: "several apps in the repository" };
  const prefix = app.root ? `${app.root}/` : "";
  const appPaths = prefix ? paths.filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length)) : paths;
  const read = async (rel: string): Promise<string | null> => {
    if (!blobs.has(`${prefix}${rel}`)) return null;
    const res = await githubApi(token, "GET", `/repos/${repo}/contents/${encodeURI(`${prefix}${rel}`)}?ref=${encodeURIComponent(baseBranch)}`);
    const c = res.json?.content;
    return typeof c === "string" ? Buffer.from(c.replace(/\n/g, ""), "base64").toString("utf8") : null;
  };
  const nextConfigPath = appPaths.find((p) => /^next\.config\.(js|mjs|ts|cjs)$/.test(p)) ?? null;
  const dir = staticSiteRoot(appPaths, await read("package.json"), nextConfigPath ? await read(nextConfigPath) : null);
  if (dir === null) return { result: "skipped", why: "no folder the host serves as it is" };
  const path = hostedPath(project);
  const root = `${prefix}${dir}${path}/`;
  const index = blobs.has(`${root}index.html`) ? await read(`${dir}${path}/index.html`) : null;
  if (index === null && blobs.has(`${root}index.html`)) return { result: "skipped", why: "the blog's index page could not be read" };
  if (staticPathTaken(appPaths, dir, path, index !== null && ourPage(index))) return { result: "skipped", why: `/${path} is already used in the repository` };

  const files = await renderStaticBlog(project);
  type Entry = { path: string; mode: "100644"; type: "blob"; content?: string; sha?: null };
  const entries: Entry[] = [];
  for (const [rel, content] of files) {
    if (blobs.get(`${root}${rel}`) !== blobSha(content)) entries.push({ path: `${root}${rel}`, mode: "100644", type: "blob", content });
  }
  // An article taken down (or unpublished) loses its folder: only a page
  // read back and found to be ours, never a file the owner put there.
  for (const p of paths) {
    if (!p.startsWith(root)) continue;
    const rel = p.slice(root.length);
    if (!/^[^/]+\/index\.html$/.test(rel) || files.has(rel)) continue;
    const old = await read(p.slice(prefix.length));
    if (old !== null && ourPage(old)) entries.push({ path: p, mode: "100644", type: "blob", sha: null });
  }
  if (!entries.length) return { result: "same" };

  const created = await githubApi(token, "POST", `/repos/${repo}/git/refs`, { ref: `refs/heads/${PAGES_BRANCH}`, sha: headSha });
  if (created.status === 422) {
    await githubApi(token, "PATCH", `/repos/${repo}/git/refs/${encodeURIComponent(`heads/${PAGES_BRANCH}`)}`, { sha: headSha, force: true });
  } else if (created.status !== 201) throw new Error(`could not create the branch (HTTP ${created.status})`);
  const tree = await githubApi(token, "POST", `/repos/${repo}/git/trees`, { base_tree: baseTree, tree: entries });
  if (!tree.json?.sha) throw new Error(`could not write the pages (HTTP ${tree.status})`);
  const articles = entries.filter((e) => /\/[^/]+\/index\.html$/.test(e.path)).length;
  const title = `Update your ${path === "blog" ? "blog" : `/${path}`} pages`;
  const commit = await githubApi(token, "POST", `/repos/${repo}/git/commits`, {
    message: `${title}\n\nThe pages of ${`/${path}`}, written by DispatchSEO: ${articles} article page${articles === 1 ? "" : "s"} changed, plus the list, sitemap and feed.`,
    tree: String(tree.json.sha),
    parents: [headSha],
  });
  if (!commit.json?.sha) throw new Error("could not commit the pages");
  const commitSha = String(commit.json.sha);
  await githubApi(token, "PATCH", `/repos/${repo}/git/refs/${encodeURIComponent(`heads/${PAGES_BRANCH}`)}`, { sha: commitSha, force: true });

  const body =
    `Your blog at \`/${path}\` is plain pages in this repository: one folder per article, plus the list of articles, a sitemap and a feed. ` +
    `This pull request adds or updates them. Nothing outside \`${dir}${path}/\` changes.`;
  let number: number | null = null;
  let url = "";
  const pr = await githubApi(token, "POST", `/repos/${repo}/pulls`, { title, head: PAGES_BRANCH, base: baseBranch, body });
  if (pr.status === 201 && pr.json) {
    number = Number(pr.json.number);
    url = String(pr.json.html_url ?? "");
  } else if (pr.status === 422) {
    const owner = repo.split("/")[0];
    const open = await githubApi(token, "GET", `/repos/${repo}/pulls?head=${encodeURIComponent(`${owner}:${PAGES_BRANCH}`)}&state=open`);
    const first = (open.json as unknown as { number?: number; html_url?: string }[] | null)?.[0];
    if (!first?.number) throw new Error("could not open the pull request");
    number = Number(first.number);
    url = String(first.html_url ?? "");
  } else throw new Error(`could not open the pull request (HTTP ${pr.status})`);

  if (!opts.merge || !project.auto_merge) return { result: "opened", url };
  // GitHub needs a moment to work out whether a new pull request can merge.
  let merged = await githubApi(token, "PUT", `/repos/${repo}/pulls/${number}/merge`, { merge_method: "squash", sha: commitSha });
  if (merged.status === 405 && /squash/i.test(String(merged.json?.message ?? ""))) {
    merged = await githubApi(token, "PUT", `/repos/${repo}/pulls/${number}/merge`, { merge_method: "merge", sha: commitSha });
  }
  if (merged.status === 405) {
    await new Promise((r) => setTimeout(r, 4_000));
    merged = await githubApi(token, "PUT", `/repos/${repo}/pulls/${number}/merge`, { merge_method: "squash", sha: commitSha });
  }
  // Left open (branch protection, a conflict): the owner's repo rules, not
  // a failure of ours. The next sync (a publish, the daily pass) tries again.
  if (merged.status !== 200) {
    console.warn(`[blog-pages] ${repo}: pull request left open: ${String(merged.json?.message ?? `HTTP ${merged.status}`)}`);
    return { result: "opened", url };
  }
  return { result: "merged", url };
}

/** Queue a sync after something on the blog changed (a publish, an edit, a
 *  removal). A no-op for a site whose blog is not folder pages. */
export async function queueStaticBlogSync(project: Pick<Project, "id" | "hosted_rewrite_state">, why: string): Promise<void> {
  if (!staticPages(project)) return;
  await enqueue({ projectId: project.id, kind: "blog-pages", payload: { why }, idempotencyKey: `blog-pages:${project.id}` });
}

/** Every five minutes for an hour after a merge: is the newest article's
 *  page up on the site yet (the host builds after the merge)? */
const LIVE_EVERY_MS = 5 * 60_000;
const LIVE_TRIES = 12;

/** The job: sync, then once more if the blog changed while it ran (a
 *  publish whose own queueing found this job already running). A merge
 *  starts the watch for the page going live (`liveCheck` jobs). */
export async function runStaticBlogJob(job: Job): Promise<void> {
  if (typeof job.payload.liveCheck === "number") return checkPagesLive(job.project_id, job.payload.liveCheck);
  for (let pass = 0; pass < 2; pass++) {
    const project = await getProjectById(job.project_id);
    if (!project || publishTarget(project) !== "hosted" || !staticPages(project)) return;
    const r = await syncStaticBlog(project, { merge: true });
    if (r.result === "skipped") {
      console.warn(`[blog-pages] ${project.slug}: ${r.why}`);
      // On the row, where /owner and the dashboard read it (the kind stays,
      // so the daily sync keeps trying and a later merge clears it).
      await db().from("projects").update({ hosted_rewrite_state: `merge-failed:static: ${r.why}`.slice(0, 200) }).eq("id", project.id);
      return;
    }
    // Up to date, and the site has never been seen serving an article page:
    // the pages were merged some other way (the owner's own merge, the
    // launch's). The first-article email waits on that check alone.
    if (r.result === "same") {
      if (!(await firstEmailSent(project.id))) await queueLiveCheck(project.id);
      return;
    }
    if (r.result !== "merged") return;
    // A first pull request merged here rather than by mergeRewritePr (the
    // launch's watch ended first): the row says so now, or it would wait
    // at "opened" for good.
    const state = project.hosted_rewrite_state ?? "";
    if (state.startsWith("opened:") || state.startsWith("merge-failed:")) {
      await db().from("projects").update({ hosted_rewrite_state: "merged:static" }).eq("id", project.id).eq("hosted_rewrite_state", state);
    }
    await queueLiveCheck(project.id);
  }
}

export async function queueLiveCheck(projectId: string): Promise<void> {
  await enqueue({ projectId, kind: "blog-pages", payload: { liveCheck: 0 }, runAfter: new Date(Date.now() + LIVE_EVERY_MS), idempotencyKey: `blog-pages-live:${projectId}:0` }).catch(() => undefined);
}

/** The "first article is live" email of a folder-page site went out
 *  (recorded in app_events by checkPagesLive). For these sites that check is
 *  its one sender, so a second merge or a daily sync never sends it again. */
async function firstEmailSent(projectId: string): Promise<boolean> {
  const { data, error } = await db().from("app_events").select("id").eq("event", "first_article_emailed").eq("props->>project_id", projectId).limit(1);
  // Unsure: say sent. A missing email is better than a second one.
  return Boolean(error) || Boolean(data?.length);
}

/** The newest article's own page, not the index: the index is live from
 *  the launch on, long before this article's page is built. Live = the site
 *  is stamped live, and the owner's "first article is live" email goes out
 *  (first-article-email.ts sends it for the site's first article only). */
async function checkPagesLive(projectId: string, n: number): Promise<void> {
  const project = await getProjectById(projectId);
  if (!project || !staticPages(project)) return;
  const { data } = await db()
    .from("article_drafts")
    .select("id, title, slug, published_url")
    .eq("project_id", projectId)
    .eq("status", "published")
    .order("published_at", { ascending: true });
  const rows = (data ?? []) as { id: string; title: string | null; slug: string; published_url: string | null }[];
  const newest = rows[rows.length - 1];
  if (!newest) return;
  const res = await fetchProjectUrl(hostedArticleUrl(project, newest.slug), project.domain, { timeoutMs: 6_000, userAgent: "DispatchSEO-Check/1.0" }).catch(() => null);
  const live = res?.status === 200 && ourPage(await res.text().catch(() => ""));
  if (live) {
    if (!project.hosted_rewrite_live_at) await db().from("projects").update({ hosted_rewrite_live_at: new Date().toISOString() }).eq("id", projectId).is("hosted_rewrite_live_at", null);
    if (await firstEmailSent(projectId)) return;
    const first = rows[0];
    const sent = await notifyFirstArticleLive(project, { draftId: first.id, url: first.published_url ?? hostedArticleUrl(project, first.slug), title: first.title });
    if (sent === "sent" && project.owner_user_id) await captureServer(project.owner_user_id, "first_article_emailed", { project_id: projectId, draft_id: first.id }).catch(() => undefined);
    return;
  }
  if (n + 1 >= LIVE_TRIES) return;
  await enqueue({ projectId, kind: "blog-pages", payload: { liveCheck: n + 1 }, runAfter: new Date(Date.now() + LIVE_EVERY_MS), idempotencyKey: `blog-pages-live:${projectId}:${n + 1}` });
}

/** A site that just became folder pages: its articles' addresses gain the
 *  trailing slash the pages are served at, on the draft and its page row,
 *  so the dashboard, the sitemap and Search Console name one address. Only
 *  where the slash is the whole difference. */
export async function moveToFolderAddresses(project: Project): Promise<void> {
  const p = { ...project, hosted_rewrite_state: "merged:static" };
  const { data } = await db().from("article_drafts").select("id, slug, published_url").eq("project_id", project.id).in("status", ["published", "removing"]);
  for (const r of (data ?? []) as { id: string; slug: string; published_url: string | null }[]) {
    const next = hostedArticleUrl(p, r.slug);
    if (!r.published_url || r.published_url === next || `${r.published_url}/` !== next) continue;
    await db().from("article_drafts").update({ published_url: next }).eq("id", r.id);
    await db().from("pages").update({ url: next }).eq("project_id", project.id).eq("url", r.published_url);
  }
}

/**
 * The daily look at a launched hosted site (autopilot pass, run BEFORE the
 * weekly re-probe so a stamp a one-off blip just cleared is never read here
 * as "never worked"). Nothing here asks the owner anything:
 *   "manual"                  planned again: folder pages (or forwarding)
 *                             may be possible now
 *   folder pages              synced (catches a missed publish)
 *   Lovable, once live, now   the route file put back when it is gone from
 *   not                       the repo
 * A forwarding rule that is merged is never re-planned here: one failed
 * probe must not turn a working site into something else.
 */
export async function healHostedPublishing(project: Project): Promise<string | null> {
  if (publishTarget(project) !== "hosted" || !project.hosted_key || !project.github_repo || !project.setup_connected_at) return null;
  if (!project.github_installation_id) return null;
  const state = project.hosted_rewrite_state ?? "";
  if (staticPages(project)) {
    // Opened and waiting for the owner's merge: nothing for us to push.
    if (state.startsWith("opened") && !project.auto_merge) return null;
    await queueStaticBlogSync(project, "daily");
    return "synced";
  }
  const { openRewritePr, mergeRewritePr, startHostedLiveWatch, planRepoRewrite } = await import("@/lib/hosted-rewrite");
  // A Lovable site that answered once and does not any more (the weekly
  // re-probe cleared its stamp): when the route file is gone from the repo
  // (Lovable's AI rewrote the routes), it is opened again, and the row goes
  // back to "opened:lovable" so the dashboard asks for Publish once more.
  if (!project.hosted_rewrite_live_at && state === "live:lovable") {
    const planning = await planRepoRewrite(project, project.hosted_key);
    if (!planning || planning.plan.kind !== "lovable" || planning.files?.ownRoutes?.length) return null;
    const pr = await openRewritePr(project, { blogEmpty: true });
    if (!pr) return null;
    if (project.auto_merge) await mergeRewritePr({ ...project, hosted_rewrite_pr_url: pr.url, hosted_rewrite_state: `opened:${pr.kind}` }, pr.url).catch(() => undefined);
    await startHostedLiveWatch(project.id).catch(() => undefined);
    return "lovable route file restored";
  }
  if (project.hosted_rewrite_live_at) return null;
  if (state !== "manual" && project.hosted_rewrite_pr_url !== "manual") return null;
  const pr = await openRewritePr(project, { blogEmpty: true });
  if (!pr) return "still manual";
  if (project.auto_merge) await mergeRewritePr({ ...project, hosted_rewrite_pr_url: pr.url, hosted_rewrite_state: `${pr.merged ? "merged" : "opened"}:${pr.kind}` }, pr.url).catch(() => undefined);
  await startHostedLiveWatch(project.id).catch(() => undefined);
  return `re-planned: ${pr.kind}`;
}
