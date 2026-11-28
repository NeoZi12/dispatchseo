import { buildDigest, extractPage, type CrawledPage, type SiteDigest } from "./site-crawl";

// The site digest, read from the site's GitHub repository instead of the site.
//
// WHY. asgardencare.com (2026-11) sits behind Cloudflare settings that answer
// 403 to our production servers' addresses and 200 to everyone else. The
// crawl failed five times, no digest meant no site profile, the scheduler
// called the site "walled", and an owner who had finished setup would never
// get an article. We never pretend to be a browser to get past a wall (the
// standing rule), but a site whose repository is connected has already given
// us its pages: the product publishes into that repo. So the crawl job reads
// them there (job-handlers/crawl.ts) and the profile is written from them.
//
// THE SAME SHAPE. Every page goes through site-crawl.ts's own extractPage and
// buildDigest, so nothing downstream (the profile, research, the customer's AI
// reading get_site_digest) can tell a repo digest from a crawled one except
// by the `source: "repo"` it carries.
//
// THREE KINDS OF SITE, merged by address:
//   static HTML  - every *.html under the site's folder is a page at a known URL
//   file routes  - Next.js (app/ and pages/), Astro, SvelteKit, Remix, Nuxt,
//                  plus React Router's <Route path> in a Vite app (Lovable)
//   content      - markdown/MDX with frontmatter; its address is a guess
// Only the first two are certain addresses, so only they become internal-link
// candidates (`exact`): a guessed URL in an article is a link that 404s.
//
// Pure: no database, no network. The caller hands in the file list and a
// reader (blog-store.ts githubReader in production, an in-memory map in
// scripts/repo-digest-test.mjs).

export type RepoFile = { path: string; size: number };
export type RepoSource = { files: RepoFile[]; read(path: string): Promise<string | null> };

export type RepoDigestOptions = {
  /** The site's own root URL, siteRoot(project): origin plus the folder it is
   *  served from ("https://owner.github.io/tanstack-fetch"). */
  root: string;
  /** The project's domain, for which links count as internal. */
  domain: string;
  /** sitePath(project): "/tanstack-fetch" or "". A user-pages repo holding
   *  the project site in that folder is read from the folder. */
  sitePath?: string;
  /** The crawl's own page cap (the job payload's maxPages). */
  maxPages?: number;
};

export type RepoPage = CrawledPage & { exact: boolean };

export type RepoDigest = {
  pages: RepoPage[];
  digest: SiteDigest;
  notes: string[];
  stats: { html: number; routes: number; content: number; folder: string };
};

/** Files larger than this are not a page anyone hand-wrote: a bundle, a
 *  generated report, a data dump. Mirrors the crawl's MAX_BODY_BYTES. */
export const REPO_MAX_FILE_BYTES = 400_000;
const DEFAULT_MAX_PAGES = 150;
const READ_CONCURRENCY = 6;
const README_CHARS = 600;

// Folders that are never the site: dependencies, build caches, tests, CI,
// and the underscore folders static generators keep partials and layouts in
// (_includes, _layouts; _posts is content and is matched before this).
const SKIP_DIR = /(^|\/)(node_modules|vendor|bower_components|coverage|\.next|\.nuxt|\.svelte-kit|\.astro|\.git|\.github|\.vercel|\.turbo|\.cache|tests?|__tests__|e2e|cypress|playwright|fixtures|examples?|storybook-static|\.storybook)\//i;
const UNDERSCORE_DIR = /(^|\/)_(?!posts\/)[^/]+\//;
// Real files in a static site that are not pages: error pages, and the
// verification files Google, Bing and Yandex ask an owner to upload.
const NOT_A_PAGE = /(^|\/)(404|500|google[0-9a-f]+|yandex_[0-9a-f]+|BingSiteAuth)\.html?$/i;
const README = /^readme(\.(md|mdx|markdown|txt))?$/i;
const NOT_CONTENT = /(^|\/)(readme|changelog|license|licence|contributing|code_of_conduct|security|claude|agents)\.(md|mdx)$/i;

const isHtml = (p: string) => /\.html?$/i.test(p);
const depth = (p: string) => p.split("/").length - 1;
const byDepthThenName = (a: string, b: string) => depth(a) - depth(b) || a.localeCompare(b);

function usable(f: RepoFile): boolean {
  return f.size <= REPO_MAX_FILE_BYTES && !SKIP_DIR.test(f.path) && !UNDERSCORE_DIR.test(f.path);
}

// --------------------------------------------------------------------------
// Static HTML: file path -> address
// --------------------------------------------------------------------------

/** The addresses a static host serves an HTML file at, relative to the
 *  site's root: index.html -> "/", x/index.html -> "/x/", x.html -> "/x.html"
 *  and "/x" (GitHub Pages, Netlify, Vercel and Cloudflare all serve both).
 *  The first is the canonical one. */
export function htmlPathToUrls(rel: string): string[] {
  const p = rel.replace(/^\/+/, "");
  const index = /(^|\/)index\.html?$/i.exec(p);
  if (index) return [`/${p.slice(0, index.index + index[1].length)}`];
  return [`/${p}`, `/${p.replace(/\.html?$/i, "")}`];
}

/** The repo folder the HTML site is served from ("" or "docs/"): the folder
 *  named by the site's path when the repo has it (a user-pages repo holding
 *  a project site), else the usual publish folders in the order hosts use
 *  them, else the shallowest folder with an index.html. Null when the repo
 *  has no HTML at all. */
export function pickHtmlFolder(htmlPaths: string[], sitePath = ""): string | null {
  if (!htmlPaths.length) return null;
  const indexDirs = new Set(
    htmlPaths.filter((p) => /(^|\/)index\.html?$/i.test(p)).map((p) => p.replace(/index\.html?$/i, "")),
  );
  const own = sitePath.replace(/^\/+|\/+$/g, "");
  if (own && indexDirs.has(`${own}/`)) return `${own}/`;
  for (const dir of ["", "docs/", "public/", "site/", "www/", "dist/", "build/", "out/"]) {
    if (indexDirs.has(dir)) return dir;
  }
  const shallowest = [...indexDirs].sort(byDepthThenName)[0];
  return shallowest ?? "";
}

// --------------------------------------------------------------------------
// Framework file routes: file path -> address
// --------------------------------------------------------------------------

export type RouteMatch = { url: string; app: string };

/** The address a framework serves a route file at, and the app folder it
 *  belongs to ("" or "apps/web/"). Null for anything that is not a concrete
 *  page: dynamic segments ([slug], $id), API routes, layouts, private files.
 *  `componentPages` false skips src/pages in a React Router app, where those
 *  files are components the router names, not routes. */
export function routeUrlFor(path: string, opts: { componentPages?: boolean } = {}): RouteMatch | null {
  const clean = (segs: string[]): string | null => {
    const out: string[] = [];
    for (const s of segs) {
      if (!s) continue;
      if (/^\(.*\)$/.test(s)) continue; // route groups: (marketing)
      if (/^[[@_$]/.test(s) || s.includes("$") || s.includes("[")) return null; // dynamic, parallel, private
      if (/^api$/i.test(s)) return null;
      out.push(s);
    }
    return `/${out.join("/")}`;
  };

  // Next.js app router: app/about/page.tsx -> /about
  let m = /^((?:[^/]+\/)*?)(?:src\/)?app\/((?:[^/]+\/)*)page\.(?:tsx|jsx|ts|js|mdx|md)$/.exec(path);
  if (m) {
    const url = clean(m[2].split("/"));
    return url ? { url, app: m[1] } : null;
  }
  // SvelteKit: src/routes/about/+page.svelte -> /about
  m = /^((?:[^/]+\/)*?)src\/routes\/((?:[^/]+\/)*)\+page\.(?:svelte|md|svx)$/.exec(path);
  if (m) {
    const url = clean(m[2].split("/"));
    return url ? { url, app: m[1] } : null;
  }
  // Remix / React Router v7 flat routes: app/routes/about.tsx -> /about,
  // app/routes/_index.tsx -> /, blog.$slug.tsx is dynamic.
  m = /^((?:[^/]+\/)*?)app\/routes\/([^/]+?)(?:\/route)?\.(?:tsx|jsx|ts|js|mdx|md)$/.exec(path);
  if (m) {
    if (m[2] === "_index") return { url: "/", app: m[1] };
    const segs = m[2].replace(/\._index$/, "").split(".").map((s) => s.replace(/_$/, ""));
    if (segs.some((s) => s.startsWith("_") || s.startsWith("$"))) return null;
    const url = clean(segs);
    return url ? { url, app: m[1] } : null;
  }
  // Next.js pages router, Astro, Gatsby, Nuxt: pages/about.tsx -> /about,
  // pages/blog/index.astro -> /blog. _app, _document and friends are not pages.
  // (.html is the static-HTML pass's, not a route.)
  m = /^((?:[^/]+\/)*?)(?:src\/)?pages\/((?:[^/]+\/)*)([^/]+)\.(tsx|jsx|ts|js|astro|md|mdx|vue|svelte)$/.exec(path);
  if (m) {
    const name = m[3];
    const script = /^(tsx|jsx|ts|js)$/.test(m[4]);
    if (opts.componentPages === false && script) return null;
    // A PascalCase script in pages/ is a component (Index.tsx, NotFound.tsx in
    // a Vite app whose router we did not find), not a route by convention.
    if (script && /^[A-Z]/.test(name)) return null;
    if (name.startsWith("_") || /\.(test|spec|stories)$/.test(name) || /^(404|500|not-?found)$/i.test(name)) return null;
    const url = clean([...m[2].split("/"), name.toLowerCase() === "index" ? "" : name]);
    return url ? { url, app: m[1] } : null;
  }
  return null;
}

/** Where a markdown file probably shows up: content/blog/x.md -> /blog/x,
 *  _posts/2024-01-02-x.md -> /x, about.md at the root -> /about. A guess -
 *  never an internal-link target. Null for files that are not content. */
export function contentUrlFor(path: string): string | null {
  if (!/\.(md|mdx|markdown)$/i.test(path) || NOT_CONTENT.test(path)) return null;
  const strip = (s: string) => s.replace(/\.(md|mdx|markdown)$/i, "").replace(/(^|\/)(index|_index)$/i, "");
  let m = /(?:^|\/)(?:src\/)?content\/(.+)$/.exec(path);
  if (m) return `/${strip(m[1])}`.replace(/\/+$/, "") || "/";
  m = /(?:^|\/)_posts\/(?:\d{4}-\d{2}-\d{2}-)?([^/]+)$/.exec(path);
  if (m) return `/${strip(m[1])}`;
  m = /(?:^|\/)(posts|blog|articles)\/(.+)$/.exec(path);
  if (m) return `/${m[1]}/${strip(m[2])}`.replace(/\/+$/, "");
  // A root markdown page (Jekyll, Hugo's top level, a docs site).
  if (!path.includes("/")) return `/${strip(path)}`.replace(/\/+$/, "") || "/";
  return null;
}

// --------------------------------------------------------------------------
// React Router (Vite apps, Lovable): <Route path="/about" element={<About />} />
// --------------------------------------------------------------------------

export type RouterRoute = { url: string; component: string };

/** The concrete routes a router file declares, JSX or object style. A
 *  catch-all ("*") or a parameter (":id") is not a page. */
export function parseRouterRoutes(source: string): RouterRoute[] {
  const out: RouterRoute[] = [];
  const push = (path: string, component: string) => {
    if (!path || path.includes("*") || path.includes(":")) return;
    out.push({ url: path.startsWith("/") ? path : `/${path}`, component });
  };
  // Each <Route ...> up to the next one: its element={<X />} holds a ">"
  // of its own, so "up to the first >" would cut the attributes short.
  for (const tag of source.matchAll(/<Route\b([\s\S]{0,500}?)(?=<Route\b|<\/Route>|<\/Routes>|$)/g)) {
    const attrs = tag[1];
    const path = /\bpath=(?:["']([^"']*)["']|\{\s*["'`]([^"'`]*)["'`]\s*\})/.exec(attrs);
    const index = /\bindex\b(?!=)/.test(attrs);
    const el = /\belement=\{\s*<\s*([A-Z][\w.]*)/.exec(attrs) ?? /\bComponent=\{\s*([A-Z][\w.]*)/.exec(attrs);
    if (!el) continue;
    if (path) push(path[1] ?? path[2], el[1]);
    else if (index) push("/", el[1]);
  }
  for (const obj of source.matchAll(/\bpath:\s*["'`]([^"'`]*)["'`]\s*,\s*(?:element:\s*<\s*([A-Z][\w.]*)|Component:\s*([A-Z][\w.]*))/g)) {
    push(obj[1], obj[2] ?? obj[3]);
  }
  const seen = new Set<string>();
  return out.filter((r) => (seen.has(r.url) ? false : (seen.add(r.url), true)));
}

/** The file a router file imports a component from, resolved against the
 *  repo's file list: `import About from "./pages/About"`, a lazy import, or
 *  the "@/" alias Vite templates use for src/. */
export function resolveComponentFile(source: string, component: string, fromPath: string, paths: Set<string>): string | null {
  const esc = component.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const spec =
    new RegExp(`import\\s+${esc}\\s+from\\s+["']([^"']+)["']`).exec(source)?.[1] ??
    new RegExp(`import\\s*\\{[^}]*\\b${esc}\\b[^}]*\\}\\s*from\\s+["']([^"']+)["']`).exec(source)?.[1] ??
    new RegExp(`\\b${esc}\\s*=\\s*(?:React\\.)?lazy\\(\\s*\\(\\)\\s*=>\\s*import\\(\\s*["']([^"']+)["']`).exec(source)?.[1];
  if (!spec) return null;
  const dir = fromPath.includes("/") ? fromPath.slice(0, fromPath.lastIndexOf("/") + 1) : "";
  let base: string;
  if (spec.startsWith("@/")) base = `${fromPath.startsWith("src/") || !fromPath.includes("/src/") ? "src/" : fromPath.slice(0, fromPath.indexOf("/src/") + 5)}${spec.slice(2)}`;
  else if (spec.startsWith(".")) base = joinPath(dir, spec);
  else return null; // a package, not the site's own file
  for (const ext of ["", ".tsx", ".jsx", ".ts", ".js", "/index.tsx", "/index.jsx", "/index.ts", "/index.js"]) {
    if (paths.has(base + ext)) return base + ext;
  }
  return null;
}

function joinPath(dir: string, rel: string): string {
  const parts = dir.split("/").filter(Boolean);
  for (const seg of rel.split("/")) {
    if (seg === "." || !seg) continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

// --------------------------------------------------------------------------
// Source file -> page (through the crawl's own extractor)
// --------------------------------------------------------------------------

type Frontmatter = Record<string, string | string[]>;

/** A frontmatter block's flat keys: `key: value`, `key: [a, b]` and
 *  `key:` followed by `- item` lines. Enough for title, description, dates,
 *  categories and tags; anything nested is ignored rather than misread. */
export function parseFrontmatter(text: string): { fm: Frontmatter; body: string } {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { fm: {}, body: text };
  const fm: Frontmatter = {};
  let listKey: string | null = null;
  const unquote = (v: string) => v.trim().replace(/^(["'])([\s\S]*)\1$/, "$2").trim();
  for (const line of m[1].split(/\r?\n/)) {
    const item = /^\s+-\s+(.*)$/.exec(line) ?? (listKey ? /^-\s+(.*)$/.exec(line) : null);
    if (item && listKey) {
      const cur = fm[listKey];
      fm[listKey] = [...(Array.isArray(cur) ? cur : []), unquote(item[1])];
      continue;
    }
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const val = kv[2].trim();
    listKey = null;
    if (!val) {
      listKey = key;
      fm[key] = [];
    } else if (/^\[.*\]$/.test(val)) {
      fm[key] = val.slice(1, -1).split(",").map(unquote).filter(Boolean);
    } else {
      fm[key] = unquote(val);
    }
  }
  return { fm, body: text.slice(m[0].length) };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const many = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? v.split(",").map((s) => s.trim()) : []).filter(Boolean);

/** Rebuild the parts of a page the extractor reads as a small HTML
 *  document, then run extractPage on it: a page read from a source file has
 *  exactly the fields, cleaning and caps of a page read from the web. */
function pseudoHtml(p: { title?: string; description?: string; h1?: string; headings: { level: number; text: string }[]; body: string; links: string[]; published?: string; modified?: string; lang?: string }): string {
  return [
    `<html${p.lang ? ` lang="${esc(p.lang)}"` : ""}><head>`,
    p.title ? `<title>${esc(p.title)}</title>` : "",
    p.description ? `<meta name="description" content="${esc(p.description)}">` : "",
    p.published ? `<meta property="article:published_time" content="${esc(p.published)}">` : "",
    p.modified ? `<meta property="article:modified_time" content="${esc(p.modified)}">` : "",
    "</head><body>",
    p.h1 ? `<h1>${esc(p.h1)}</h1>` : "",
    ...p.headings.map((h) => `<h${h.level}>${esc(h.text)}</h${h.level}>`),
    `<p>${esc(p.body)}</p>`,
    ...p.links.map((l) => `<a href="${esc(l)}"></a>`),
    "</body></html>",
  ].join("\n");
}

/** A markdown or MDX file as a page: frontmatter for title, description,
 *  dates and categories; # headings; the prose with its syntax removed. */
export function markdownPage(url: string, text: string, domain: string): CrawledPage {
  const { fm, body } = parseFrontmatter(text);
  const prose = body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^\s*(import|export)\s.*$/gm, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\{[^{}]*\}/g, " ");
  const h1 = /^#\s+(.+)$/m.exec(prose)?.[1]?.trim();
  const headings = [...prose.matchAll(/^(#{2,3})\s+(.+)$/gm)].map((m) => ({ level: m[1].length, text: m[2].replace(/[*_`]/g, "").trim() }));
  const links = [...prose.matchAll(/\]\((\/[^)\s]*)\)/g)].map((m) => m[1]);
  const plain = prose
    .replace(/^#{1,6}\s+.*$/gm, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>|#~-]+/g, " ");
  const page = extractPage(
    url,
    pseudoHtml({
      title: one(fm.title) || h1,
      description: one(fm.description) || one(fm.summary) || one(fm.excerpt),
      h1,
      headings,
      body: plain,
      links,
      published: one(fm.date) || one(fm.pubdate) || one(fm.publishdate) || one(fm.published),
      modified: one(fm.updated) || one(fm.lastmod) || one(fm.modified) || one(fm.updateddate),
      lang: one(fm.lang) || one(fm.language),
    }),
    domain,
  );
  page.categories = [...new Set([...many(fm.categories), ...many(fm.category)])].slice(0, 10);
  return page;
}

/** A component or template (tsx, jsx, astro, vue, svelte) as a page: the
 *  title and description it sets (Next's metadata, <title>, a layout's
 *  title prop, document.title), its h1-h3, and the words between its tags -
 *  a Lovable page keeps its copy right there in the JSX. */
export function componentPage(url: string, source: string, domain: string): CrawledPage {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const str = (re: RegExp) => re.exec(code)?.[1]?.trim() || undefined;
  const metaAt = code.search(/\b(metadata|generateMetadata|head|useHead|useSeoMeta|Helmet|SEO|Seo)\b/);
  const metaCode = metaAt >= 0 ? code.slice(metaAt, metaAt + 3000) : "";
  const fromMeta = (re: RegExp) => (metaCode ? re.exec(metaCode)?.[1]?.trim() || undefined : undefined);
  const title =
    fromMeta(/\btitle:\s*["'`]([^"'`$]+)["'`]/) ??
    str(/<title[^>]*>([^<{]+)<\/title>/i) ??
    str(/document\.title\s*=\s*["'`]([^"'`$]+)["'`]/) ??
    str(/<[A-Z]\w*Layout\b[^>]*\btitle=["']([^"']+)["']/) ??
    str(/<(?:SEO|Seo|Meta|PageMeta)\b[^>]*\btitle=["']([^"']+)["']/);
  const description =
    fromMeta(/\bdescription:\s*["'`]([^"'`$]+)["'`]/) ??
    str(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']+)["']/i) ??
    str(/<[A-Z]\w*\b[^>]*\bdescription=["']([^"']+)["']/);
  const textOf = (inner: string) => inner.replace(/\{[^{}]*\}/g, " ").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  const h1 = [...code.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => textOf(m[1])).find(Boolean);
  const headings = [...code.matchAll(/<h([23])\b[^>]*>([\s\S]*?)<\/h\1>/gi)]
    .map((m) => ({ level: Number(m[1]), text: textOf(m[2]) }))
    .filter((h) => h.text);
  // Text nodes: what sits between a ">" and the next "<", minus expressions.
  // A run with no letter is markup noise (arrows, "=>"), not copy.
  const words = [...code.matchAll(/>([^<>]+)</g)]
    .map((m) => m[1].replace(/\{[^{}]*\}/g, " ").replace(/\s+/g, " ").trim())
    .filter((t) => /\p{L}{2}/u.test(t) && !/[;=]|=>|\(\)/.test(t));
  const links = [...code.matchAll(/\b(?:href|to)=\{?\s*["'`](\/[^"'`\s]*)["'`]/g)].map((m) => m[1]);
  return extractPage(url, pseudoHtml({ title: title ?? h1, description, h1, headings, body: words.join(" "), links }), domain);
}

// --------------------------------------------------------------------------
// The digest
// --------------------------------------------------------------------------

type Planned = { url: string; aliases: string[]; path: string; kind: "html" | "route" | "content"; exact: boolean; build: (text: string) => CrawledPage | null };

async function readAll<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) await worker(items[cursor++]);
    }),
  );
}

/** "https://host/folder" + "/x/" -> "https://host/folder/x", the form the
 *  crawler stores (no trailing slash but on the bare root) so internal links
 *  found on one page match the address of another. */
function absolute(root: string, urlPath: string): string {
  const base = root.replace(/\/+$/, "");
  if (urlPath === "/" || urlPath === "") return `${base}/`;
  return `${base}${urlPath.replace(/\/+$/, "")}`;
}

/** The router files of a React Router app: the ones that mention <Route or
 *  createBrowserRouter, found by name first (App.tsx, router.tsx, routes.tsx,
 *  main.tsx) so the common case costs one or two reads. */
function routerCandidates(paths: string[]): string[] {
  return paths
    .filter((p) => /(^|\/)src\/(App|app|main|router|routes|Router|Routes|routes\/index|router\/index)\.(tsx|jsx|ts|js)$/.test(p))
    .sort(byDepthThenName)
    .slice(0, 6);
}

/**
 * Read a site's pages from its repository and build the same digest a crawl
 * would. Null when the repository holds nothing that looks like the site's
 * pages (an empty repo, a library, a backend): the caller keeps the crawl's
 * own failure then, rather than storing a digest that knows nothing.
 */
export async function buildRepoDigest(src: RepoSource, opts: RepoDigestOptions): Promise<RepoDigest | null> {
  const maxPages = Math.max(1, Math.min(opts.maxPages ?? DEFAULT_MAX_PAGES, 1000));
  const domain = opts.domain.trim().toLowerCase().replace(/^www\./, "");
  const files = src.files.filter(usable);
  const paths = files.map((f) => f.path);
  const pathSet = new Set(paths);
  const plans: Planned[] = [];
  const claimed = new Set<string>();
  const plan = (p: Planned) => {
    const key = p.url;
    if (claimed.has(key)) return;
    claimed.add(key);
    plans.push(p);
  };

  // React Router first: it decides whether src/pages holds routes or
  // components, and its routes are certain addresses.
  const routerRoutes: { url: string; file: string }[] = [];
  for (const rp of routerCandidates(paths)) {
    const text = await src.read(rp).catch(() => null);
    if (!text || !/<Route\b|createBrowserRouter|createHashRouter|useRoutes/.test(text)) continue;
    for (const r of parseRouterRoutes(text)) {
      const file = resolveComponentFile(text, r.component, rp, pathSet);
      if (file) routerRoutes.push({ url: r.url, file });
    }
  }
  const isRouterApp = routerRoutes.length > 0;

  // 1. Static HTML under the site's folder.
  const htmlPaths = paths.filter((p) => isHtml(p) && !NOT_A_PAGE.test(p));
  const folder = pickHtmlFolder(htmlPaths, opts.sitePath) ?? "";
  const ownHtml = htmlPaths.filter((p) => p.startsWith(folder)).sort(byDepthThenName);
  for (const p of ownHtml) {
    const [canonical, ...aliases] = htmlPathToUrls(p.slice(folder.length));
    const url = absolute(opts.root, canonical);
    plan({ url, aliases: aliases.map((a) => absolute(opts.root, a)), path: p, kind: "html", exact: true, build: (t) => extractPage(url, t, domain) });
  }

  // 2. File routes, from the app folder that holds the most of them (one
  // site per repo; a monorepo's docs app is not the marketing site).
  const routeHits = paths
    .map((p) => ({ p, r: routeUrlFor(p, { componentPages: !isRouterApp }) }))
    .filter((x): x is { p: string; r: RouteMatch } => x.r !== null);
  const perApp = new Map<string, number>();
  for (const { r } of routeHits) perApp.set(r.app, (perApp.get(r.app) ?? 0) + 1);
  const app = [...perApp.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0]?.[0];
  const routes = [
    ...routerRoutes.map((r) => ({ p: r.file, url: r.url })),
    ...routeHits.filter((x) => x.r.app === app).map((x) => ({ p: x.p, url: x.r.url })),
  ].sort((a, b) => byDepthThenName(a.url, b.url));
  for (const { p, url: u } of routes) {
    const url = absolute(opts.root, u);
    const md = /\.(md|mdx|svx)$/i.test(p);
    plan({ url, aliases: [], path: p, kind: "route", exact: true, build: (t) => (md ? markdownPage(url, t, domain) : componentPage(url, t, domain)) });
  }

  // 3. Content files, at a guessed address.
  const content = paths.filter((p) => !routeUrlFor(p) && contentUrlFor(p)).sort(byDepthThenName);
  for (const p of content) {
    const url = absolute(opts.root, contentUrlFor(p)!);
    // A markdown file at the root is a page only when it says so with
    // frontmatter (Jekyll, Hugo); a Next.js repo's DEPLOY.md or TODO.md is
    // the team's notes, not the site.
    const rootFile = !p.includes("/");
    plan({ url, aliases: [], path: p, kind: "content", exact: false, build: (t) => (rootFile && !/^\uFEFF?---\r?\n/.test(t) ? null : markdownPage(url, t, domain)) });
  }

  // The page cap, the way the crawl spends it: certain pages before guesses.
  const order = { html: 0, route: 1, content: 2 } as const;
  const chosen = plans.sort((a, b) => order[a.kind] - order[b.kind]).slice(0, maxPages);

  const read = new Map<string, RepoPage>();
  await readAll(chosen, READ_CONCURRENCY, async (pl) => {
    const text = await src.read(pl.path).catch(() => null);
    const page = text ? pl.build(text) : null;
    if (page) read.set(pl.url, { ...page, url: pl.url, exact: pl.exact });
  });

  // A Vite or Lovable app's index.html is a shell (a title, a description,
  // an empty <div id="root">); its "/" route component holds the words. One
  // address, the best of both.
  const shell = ownHtml.find((p) => /^index\.html?$/i.test(p.slice(folder.length)));
  const home = absolute(opts.root, "/");
  const homeRoute = routes.find((r) => r.url === "/");
  if (shell && homeRoute && read.has(home)) {
    const text = await src.read(homeRoute.p).catch(() => null);
    if (text) {
      const fromSource = componentPage(home, text, domain);
      const cur = read.get(home)!;
      read.set(home, {
        ...cur,
        h1: cur.h1 ?? fromSource.h1,
        headings: cur.headings.length ? cur.headings : fromSource.headings,
        bodyText: cur.wordCount >= fromSource.wordCount ? cur.bodyText : fromSource.bodyText,
        wordCount: Math.max(cur.wordCount, fromSource.wordCount),
        internalLinks: [...new Set([...cur.internalLinks, ...fromSource.internalLinks])],
      });
    }
  }

  // x.html is also served at /x: a link to either is a link to the page.
  const aliasOf = new Map<string, string>();
  for (const pl of chosen) for (const a of pl.aliases) aliasOf.set(a, pl.url);
  const pages = chosen
    .map((pl) => read.get(pl.url))
    .filter((p): p is RepoPage => Boolean(p))
    .map((p) => ({ ...p, internalLinks: [...new Set(p.internalLinks.map((l) => aliasOf.get(l) ?? l))] }));

  if (!pages.length) return null;
  const readmeFile = paths.filter((p) => README.test(p.split("/").pop() ?? "")).sort(byDepthThenName)[0];
  const readme = readmeFile ? readmeExcerpt((await src.read(readmeFile).catch(() => null)) ?? "") : "";
  const digest: SiteDigest = { ...buildDigest(pages), source: "repo", ...(readme ? { readme } : {}) };
  digest.charLength = JSON.stringify(digest).length;

  const stats = {
    html: pages.filter((p) => chosen.find((c) => c.url === p.url)?.kind === "html").length,
    routes: pages.filter((p) => chosen.find((c) => c.url === p.url)?.kind === "route").length,
    content: pages.filter((p) => chosen.find((c) => c.url === p.url)?.kind === "content").length,
    folder,
  };
  const notes = [
    "We could not visit your site directly, so we read your pages from your GitHub repository instead.",
  ];
  if (plans.length > maxPages) notes.push(`Your repository holds ${plans.length} pages; we read the first ${maxPages}.`);
  return { pages, digest, notes, stats };
}

/** The opening of a README as plain prose: badges, images, code and markup
 *  are not a description of the site. */
export function readmeExcerpt(text: string, max = README_CHARS): string {
  const plain = parseFrontmatter(text)
    .body.replace(/```[\s\S]*?```/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_`>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.lastIndexOf(" ", max - 1);
  return `${plain.slice(0, cut > max * 0.6 ? cut : max)}…`;
}

/**
 * The homepage's words, from the repository, for the site profile
 * (autopilot/profile.ts) when the live homepage turns us away: the root
 * index.html's title and description, the home route's own copy (a Vite
 * index.html is an empty shell), and the README. Empty when the repo has
 * none of them.
 */
export async function repoHomeText(src: RepoSource, opts: RepoDigestOptions, cap = 6_000): Promise<string> {
  const files = src.files.filter(usable);
  const paths = files.map((f) => f.path);
  const pathSet = new Set(paths);
  const domain = opts.domain.trim().toLowerCase().replace(/^www\./, "");
  const home = absolute(opts.root, "/");
  const parts: string[] = [];
  const add = (p: CrawledPage) => {
    if (p.title) parts.push(`Title: ${p.title}`);
    if (p.metaDescription) parts.push(`Meta description: ${p.metaDescription}`);
    const text = [p.h1, ...p.headings.map((h) => h.text), p.bodyText].filter(Boolean).join("\n");
    if (text) parts.push(text);
  };

  const htmlPaths = paths.filter((p) => isHtml(p) && !NOT_A_PAGE.test(p));
  const folder = pickHtmlFolder(htmlPaths, opts.sitePath);
  const index = folder === null ? undefined : htmlPaths.find((p) => p.startsWith(folder) && /^index\.html?$/i.test(p.slice(folder.length)));
  if (index) {
    const html = await src.read(index).catch(() => null);
    if (html) add(extractPage(home, html, domain));
  }

  let homeFile: string | undefined;
  for (const rp of routerCandidates(paths)) {
    const text = await src.read(rp).catch(() => null);
    if (!text) continue;
    const r = parseRouterRoutes(text).find((x) => x.url === "/");
    const file = r ? resolveComponentFile(text, r.component, rp, pathSet) : null;
    if (file) {
      homeFile = file;
      break;
    }
  }
  homeFile ??= paths.filter((p) => routeUrlFor(p)?.url === "/").sort(byDepthThenName)[0];
  if (homeFile) {
    const text = await src.read(homeFile).catch(() => null);
    if (text) add(/\.(md|mdx|svx)$/i.test(homeFile) ? markdownPage(home, text, domain) : componentPage(home, text, domain));
  }

  const readmeFile = paths.filter((p) => README.test(p.split("/").pop() ?? "")).sort(byDepthThenName)[0];
  if (readmeFile) {
    const text = await src.read(readmeFile).catch(() => null);
    const ex = text ? readmeExcerpt(text, 2_000) : "";
    if (ex) parts.push(`README: ${ex}`);
  }
  return parts.join("\n").slice(0, cap);
}
