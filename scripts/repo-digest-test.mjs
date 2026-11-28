// Tests the repo-read site digest (src/lib/repo-digest.ts): the fallback the
// crawl job uses when a site turns our reader away but its GitHub repository
// is connected. Covers the file-path-to-address mapping, picking the site's
// folder, framework route files, a static-HTML repo, a Next.js repo, a
// Vite/Lovable app, and the homepage text the site profile is written from.
//
//   node --experimental-strip-types scripts/repo-digest-test.mjs
//
// No env, no network, no database: the repo is an in-memory map. repo-digest
// imports site-crawl.ts for its extractor, and that module's imports use the
// "@/" alias and no file extension (the bundler resolves both), so a small
// resolve hook does the same here.
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
registerHooks({
  resolve(spec, ctx, next) {
    let s = spec;
    if (s.startsWith("@/")) s = pathToFileURL(SRC + s.slice(2)).href;
    if ((s.startsWith("file:") || s.startsWith("./") || s.startsWith("../")) && !/\.[cm]?[jt]sx?$/.test(s) && ctx.parentURL) {
      const url = new URL(s + ".ts", ctx.parentURL);
      if (existsSync(fileURLToPath(url))) return next(url.href, ctx);
    }
    return next(s, ctx);
  },
});
const {
  buildRepoDigest,
  contentUrlFor,
  htmlPathToUrls,
  parseFrontmatter,
  parseRouterRoutes,
  pickHtmlFolder,
  repoHomeText,
  routeUrlFor,
  REPO_MAX_FILE_BYTES,
} = await import("../src/lib/repo-digest.ts");

let failed = 0;
let passed = 0;
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
    console.log(`  ok   ${label}`);
  } else {
    failed++;
    console.log(`  FAIL ${label}\n       expected ${e}\n       got      ${a}`);
  }
}
const ok = (cond, label) => eq(Boolean(cond), true, label);

/** An in-memory repo: { path: text }. Sizes are the text length unless the
 *  value is { size } (a file too big to read). */
function repo(map) {
  const reads = [];
  return {
    reads,
    files: Object.entries(map).map(([path, v]) => ({ path, size: typeof v === "string" ? v.length : v.size })),
    async read(path) {
      reads.push(path);
      const v = map[path];
      return typeof v === "string" ? v : null;
    },
  };
}
const OPTS = { root: "https://example.com", domain: "example.com", maxPages: 150 };

console.log("file path -> address");
eq(htmlPathToUrls("index.html"), ["/"], "index.html -> /");
eq(htmlPathToUrls("x/index.html"), ["/x/"], "x/index.html -> /x/");
eq(htmlPathToUrls("x.html"), ["/x.html", "/x"], "x.html -> /x.html and /x");
eq(htmlPathToUrls("a/b/c.htm"), ["/a/b/c.htm", "/a/b/c"], "nested .htm");
eq(htmlPathToUrls("a/myindex.html"), ["/a/myindex.html", "/a/myindex"], "a name ending in index is not an index");

console.log("the site's folder");
eq(pickHtmlFolder(["index.html", "docs/index.html"]), "", "root index wins");
eq(pickHtmlFolder(["docs/index.html", "src/demo/index.html"]), "docs/", "docs/ before a deeper folder");
eq(pickHtmlFolder(["index.html", "tanstack-fetch/index.html"], "/tanstack-fetch"), "tanstack-fetch/", "the site path's folder in a user-pages repo");
eq(pickHtmlFolder(["index.html"], "/tanstack-fetch"), "", "a project-site repo is its own folder");
eq(pickHtmlFolder(["apps/web/index.html", "apps/web/about.html"]), "apps/web/", "monorepo: the shallowest index");
eq(pickHtmlFolder([]), null, "no HTML at all");

console.log("route files -> address");
eq(routeUrlFor("app/page.tsx"), { url: "/", app: "" }, "Next app router home");
eq(routeUrlFor("src/app/(marketing)/pricing/page.tsx"), { url: "/pricing", app: "" }, "route group dropped");
eq(routeUrlFor("apps/web/app/about/page.mdx"), { url: "/about", app: "apps/web/" }, "monorepo app folder");
eq(routeUrlFor("app/blog/[slug]/page.tsx"), null, "dynamic segment is not a page");
eq(routeUrlFor("app/api/hook/route.ts"), null, "API route is not a page");
eq(routeUrlFor("app/layout.tsx"), null, "layout is not a page");
eq(routeUrlFor("pages/index.tsx"), { url: "/", app: "" }, "pages router index");
eq(routeUrlFor("pages/_app.tsx"), null, "_app is not a page");
eq(routeUrlFor("src/pages/blog/index.astro"), { url: "/blog", app: "" }, "Astro folder index");
eq(routeUrlFor("src/pages/Index.tsx"), null, "PascalCase component in a Vite app's pages/");
eq(routeUrlFor("src/pages/about.tsx", { componentPages: false }), null, "router app: pages/ are components");
eq(routeUrlFor("src/routes/contact/+page.svelte"), { url: "/contact", app: "" }, "SvelteKit");
eq(routeUrlFor("app/routes/_index.tsx"), { url: "/", app: "" }, "Remix index");
eq(routeUrlFor("app/routes/about.tsx"), { url: "/about", app: "" }, "Remix flat route");
eq(routeUrlFor("app/routes/blog.$slug.tsx"), null, "Remix dynamic route");
eq(contentUrlFor("content/blog/hello.md"), "/blog/hello", "content collection guess");
eq(contentUrlFor("_posts/2024-01-02-first-post.md"), "/first-post", "Jekyll post guess");
eq(contentUrlFor("README.md"), null, "README is not content");
eq(contentUrlFor("docs/SPEC.md"), null, "docs notes are not content");

console.log("router + frontmatter parsing");
eq(
  parseRouterRoutes(`<Routes>
    <Route path="/" element={<Index />} />
    <Route path="/about" element={<About />} />
    <Route path="/services/:id" element={<Service />} />
    {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
    <Route path="*" element={<NotFound />} />
  </Routes>`),
  [{ url: "/", component: "Index" }, { url: "/about", component: "About" }],
  "Lovable App.tsx: concrete routes only",
);
eq(parseRouterRoutes(`createBrowserRouter([{ path: "/contact", element: <Contact /> }])`), [{ url: "/contact", component: "Contact" }], "object routes");
eq(
  parseFrontmatter("---\ntitle: \"Hello\"\ntags: [a, b]\ncategories:\n  - Garden\n  - Care\n---\nBody").fm,
  { title: "Hello", tags: ["a", "b"], categories: ["Garden", "Care"] },
  "frontmatter: scalar, inline list, block list",
);

console.log("static-HTML repo");
const page = (title, h1, body, extra = "") =>
  `<!doctype html><html lang="en"><head><title>${title}</title><meta name="description" content="${title} description"></head><body><nav><a href="/">Home</a><a href="/services">Services</a><a href="/about/">About</a></nav><h1>${h1}</h1><h2>Why us</h2><p>${body}</p>${extra}</body></html>`;
const staticRepo = repo({
  "index.html": page("Asgard Garden Care", "Garden care in Asgard", "We mow lawns, prune hedges and plant borders for homes across the valley."),
  "about/index.html": page("About us", "About Asgard Garden Care", "A family team since 2009."),
  "services.html": page("Services", "Our services", "Lawn care, hedge trimming, planting."),
  "404.html": page("Not found", "Not found", "Nothing here."),
  "google0123456789abcdef.html": "google-site-verification: google0123456789abcdef.html",
  "node_modules/pkg/index.html": page("Package docs", "Package", "Not the site."),
  "_includes/header.html": "<header>partial</header>",
  "assets/big.html": { size: REPO_MAX_FILE_BYTES + 1 },
  "README.md": "# Asgard Garden Care\n\nThe website for Asgard Garden Care, a garden maintenance company.",
});
const s = await buildRepoDigest(staticRepo, OPTS);
ok(s, "a digest is built");
eq(s.pages.map((p) => p.url).sort(), ["https://example.com/", "https://example.com/about", "https://example.com/services.html"], "three pages, skipped files left out");
eq(s.pages.find((p) => p.url === "https://example.com/").title, "Asgard Garden Care", "homepage title through extractPage");
eq(s.pages.every((p) => p.exact), true, "static addresses are exact (link candidates)");
eq(s.digest.source, "repo", "digest marked source: repo");
eq(s.digest.totalPages, 3, "digest totalPages");
ok(s.digest.sampleTitles.includes("Services"), "sample titles carry page titles");
const servicesInbound = s.digest.mostLinkedPages.find((m) => m.url === "https://example.com/services.html");
eq(servicesInbound?.inboundLinks, 3, "a link to /services counts for services.html (alias)");
eq(servicesInbound?.title, "Services", "most-linked page carries its title");
ok(s.digest.readme?.startsWith("Asgard Garden Care The website"), "README excerpt in the digest");
ok(!staticRepo.reads.includes("assets/big.html") && !staticRepo.reads.some((r) => r.startsWith("node_modules/")), "oversized and dependency files are never read");
eq(s.notes.length, 1, "one plain note for the owner");

const capped = await buildRepoDigest(staticRepo, { ...OPTS, maxPages: 2 });
eq(capped.pages.length, 2, "page cap respected");
ok(capped.notes.some((n) => n.includes("we read the first 2")), "the cap is said, not silent");

console.log("framework repo (Next.js, no HTML)");
const nextRepo = repo({
  "package.json": `{"dependencies":{"next":"16.0.0"}}`,
  "app/layout.tsx": `export default function Layout({ children }) { return <html><body>{children}</body></html>; }`,
  "app/page.tsx": `export const metadata = { title: "Bloom Studio", description: "Florist in Leeds" };
export default function Home() {
  return (<main><h1>Fresh flowers, delivered</h1><h2>Weddings</h2><p>We arrange bouquets for weddings and events across Leeds.</p><Link href="/about">About</Link></main>);
}`,
  "app/about/page.tsx": `export const metadata = { title: "About Bloom Studio" };
export default function About() { return <section><h1>Our story</h1><p>Started in a garage in 2015.</p></section>; }`,
  "app/blog/[slug]/page.tsx": `export default function Post() { return <article />; }`,
  "app/api/contact/route.ts": `export async function POST() {}`,
  "content/blog/peonies.mdx": `---\ntitle: How to care for peonies\ndescription: Keep them fresh for a week\ndate: 2026-05-01\ncategories: [Flower care]\n---\nimport X from "./x"\n\n# How to care for peonies\n\n## Trim the stems\n\nCut at an angle every two days.`,
  "TODO.md": "# Things to fix\n\n- the footer",
  "README.md": "# Bloom Studio\n\n![badge](x.svg)\n\nThe Next.js site for Bloom Studio, an independent florist in Leeds.",
});
const n = await buildRepoDigest(nextRepo, OPTS);
ok(n, "a digest is built from route files");
eq(n.pages.map((p) => p.url).sort(), ["https://example.com/", "https://example.com/about", "https://example.com/blog/peonies"], "routes + content; dynamic, API and notes left out");
eq(n.pages.find((p) => p.url === "https://example.com/").title, "Bloom Studio", "title from Next metadata");
eq(n.pages.find((p) => p.url === "https://example.com/").metaDescription, "Florist in Leeds", "description from Next metadata");
ok(n.pages.find((p) => p.url === "https://example.com/").bodyText.includes("bouquets for weddings"), "body text from the JSX copy");
const post = n.pages.find((p) => p.url === "https://example.com/blog/peonies");
eq([post.title, post.exact, post.categories, post.headings.map((h) => h.text)], ["How to care for peonies", false, ["Flower care"], ["Trim the stems"]], "markdown: frontmatter title, guessed address, categories, headings");
eq(n.digest.categories, ["Flower care"], "digest categories from frontmatter");
ok(n.digest.readme?.includes("independent florist in Leeds") && !n.digest.readme.includes("badge"), "README excerpt without badges");
eq(n.digest.source, "repo", "framework digest marked source: repo");
eq(n.stats, { html: 0, routes: 2, content: 1, folder: "" }, "stats by kind");

console.log("Vite / Lovable app (index.html shell + React Router)");
const viteRepo = repo({
  "index.html": `<!doctype html><html lang="en"><head><title>Asgard Garden Care</title><meta name="description" content="Garden maintenance in the valley"></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>`,
  "src/main.tsx": `import App from "./App.tsx"; createRoot(document.getElementById("root")!).render(<App />);`,
  "src/App.tsx": `import Index from "./pages/Index";
import About from "@/pages/About";
import NotFound from "./pages/NotFound";
const App = () => (<BrowserRouter><Routes>
  <Route path="/" element={<Index />} />
  <Route path="/about" element={<About />} />
  <Route path="*" element={<NotFound />} />
</Routes></BrowserRouter>);
export default App;`,
  "src/pages/Index.tsx": `const Index = () => { return (<div><Hero /><h1 className="text-4xl">Beautiful gardens, all year round</h1><p className="mt-4">We look after lawns, hedges and flower beds for homes in the valley.</p><Link to="/about">Meet the team</Link></div>); }; export default Index;`,
  "src/pages/About.tsx": `export default function About() { return <div><h1>Meet the team</h1><p>Three gardeners, one van.</p></div>; }`,
  "src/pages/NotFound.tsx": `export default function NotFound() { return <h1>404</h1>; }`,
  "src/components/Hero.tsx": `export const Hero = () => <section>hero</section>;`,
  "README.md": "# Welcome to your Lovable project\n\nAsgard Garden Care website.",
});
const v = await buildRepoDigest(viteRepo, OPTS);
eq(v.pages.map((p) => p.url).sort(), ["https://example.com/", "https://example.com/about"], "router routes, not components or the catch-all");
const vHome = v.pages.find((p) => p.url === "https://example.com/");
eq([vHome.title, vHome.h1], ["Asgard Garden Care", "Beautiful gardens, all year round"], "home: title from index.html, h1 from the route component");
ok(vHome.wordCount > 10 && vHome.bodyText.includes("flower beds"), "home: the shell's empty body filled from Index.tsx");
eq(v.pages.find((p) => p.url === "https://example.com/about").title, "Meet the team", "About resolved through the @/ alias, titled by its h1");
eq(v.pages.every((p) => p.exact), true, "router addresses are exact");

const home = await repoHomeText(viteRepo, OPTS);
ok(home.includes("Title: Asgard Garden Care") && home.includes("Meta description: Garden maintenance in the valley"), "home text: index.html title and description");
ok(home.includes("flower beds for homes in the valley"), "home text: the home route's copy");
ok(home.includes("README: Welcome to your Lovable project"), "home text: the README");
ok((await repoHomeText(nextRepo, OPTS)).includes("bouquets for weddings"), "home text for a Next.js repo comes from app/page.tsx");

console.log("nothing to read");
eq(await buildRepoDigest(repo({}), OPTS), null, "empty repo -> null (the crawl's own failure stands)");
eq(await buildRepoDigest(repo({ "src/index.ts": "export const x = 1;", "README.md": "# a library" }), OPTS), null, "a library repo -> null");
eq(await repoHomeText(repo({}), OPTS), "", "no home text from an empty repo");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
