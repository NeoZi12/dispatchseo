import { firstArticleHtml, firstImpressionsHtml, monthlySummaryHtml, pauseWarningHtml, reviewReadyEmail } from "@/lib/email/templates";

// Dev-only design review of the customer emails, with fixtures: renders the
// exact HTML the senders hand Resend, and sends nothing. Same contract as
// /onboarding/stage-preview: it 404s in a production build, and the proxy
// only opens the path outside production (src/proxy.ts).
//
//   /email-preview                        the list
//   /email-preview?email=first-article    "Your first article is live"
//   /email-preview?email=first-article-no-cover
//   /email-preview?email=pause            the free plan's pause warning
//   /email-preview?email=review           "ready for your review" (paid, review mode)
//   /email-preview?email=first-impressions "Google is showing your article"
//   /email-preview?email=monthly          the monthly summary
//   /email-preview?email=monthly-no-google  ...for a site without Search Console
//
// Images load from this dev server (the request's own origin), so the
// preview shows the art from public/email/ as it is on disk right now.

export const dynamic = "force-dynamic";

const FIXTURE = {
  domain: "northwindcoffee.com",
  title: "How to dial in espresso at home without a scale",
  url: "https://northwindcoffee.com/blog/dial-in-espresso-without-a-scale",
};

function render(name: string, base: string): string | null {
  switch (name) {
    case "first-article":
    case "first-article-no-cover":
      return firstArticleHtml({
        base,
        domain: FIXTURE.domain,
        title: FIXTURE.title,
        url: FIXTURE.url,
        dashboard: `${base}/dashboard`,
        // A cover from the landing's own blog stands in for
        // /api/cover/<id> (16:9 either way; webp here, PNG/JPEG in a real email).
        coverUrl: name === "first-article" ? `${base}/blog/covers/content-marketing-for-saas.webp` : null,
      });
    case "pause":
      return pauseWarningHtml({ base, domain: FIXTURE.domain, pauseOn: "December 3", loginUrl: `${base}/login` });
    case "review":
      return reviewReadyEmail({ base, domain: FIXTURE.domain, title: FIXTURE.title, link: `${base}/review/x`, settings: `${base}/settings`, first: false }).html;
    case "first-impressions":
      return firstImpressionsHtml({ base, domain: FIXTURE.domain, title: FIXTURE.title, url: FIXTURE.url, impressions: 37, dashboard: `${base}/dashboard` });
    case "monthly":
    case "monthly-no-google":
      return monthlySummaryHtml({
        base,
        domain: FIXTURE.domain,
        month: "November",
        articles: [
          { title: FIXTURE.title, url: FIXTURE.url },
          { title: "Light roast vs dark roast: which one has more caffeine?", url: "https://northwindcoffee.com/blog/light-vs-dark-roast-caffeine" },
        ],
        published: 2,
        google: name === "monthly" ? { impressions: 412, clicks: 9 } : null,
        dashboard: `${base}/dashboard`,
      });
    default:
      return null;
  }
}

const NAMES = ["first-article", "first-article-no-cover", "pause", "review", "first-impressions", "monthly", "monthly-no-google"];

export function GET(req: Request): Response {
  if (process.env.NODE_ENV === "production") return new Response("Not found", { status: 404 });
  const url = new URL(req.url);
  const name = url.searchParams.get("email");
  if (!name) {
    const links = NAMES.map((n) => `<li><a href="?email=${n}">${n}</a></li>`).join("");
    return new Response(`<!doctype html><title>Email previews</title><ul style="font:16px system-ui;line-height:2">${links}</ul>`, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
  const html = render(name, url.origin);
  if (!html) return new Response("No such email", { status: 404 });
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}
