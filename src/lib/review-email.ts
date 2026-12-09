import { sitePath } from "@/lib/site-root";
import { db } from "./db";
import { reviewReadyEmail } from "./email/templates";
import type { Project } from "./projects";

// "Your article is ready for review" (owner, 2026-11-10): one email per
// article, to a site on review before publishing (article-review.ts), the
// moment the finish parks it as status "review". The button opens the
// article in the dashboard (/review/<id> switches to its site first), where
// the owner reads it, edits it, and presses Publish.
//
// Unlike the first-article-is-live email this goes out for EVERY article:
// with review on, nothing reaches the site until the owner acts, so an
// article nobody hears about is an article that never goes out.
//
// Same sender and same rules as first-article-email.ts: CUSTOMER_EMAIL_FROM
// through Resend, best-effort end to end. Nothing here throws - the article
// is safely parked whatever happens to the email, and the dashboard shows it.

const RESEND_URL = "https://api.resend.com/emails";

export async function notifyArticleReady(
  project: Pick<Project, "id" | "slug" | "domain" | "owner_user_id"> & { site_path?: string | null },
  article: { draftId: string; title: string | null },
): Promise<"sent" | "skipped"> {
  try {
    const from = process.env.CUSTOMER_EMAIL_FROM;
    const apiKey = process.env.RESEND_API_KEY;
    if (!from || !apiKey || !project.owner_user_id) return "skipped";

    const { data: u } = await db().auth.admin.getUserById(project.owner_user_id);
    const to = u?.user?.email;
    if (!to) return "skipped";

    // The site's first article reads as such: nothing has gone out yet, and
    // "your first article" is what the owner has been waiting on since setup.
    const { count } = await db()
      .from("article_drafts")
      .select("id", { count: "exact", head: true })
      .eq("project_id", project.id)
      .in("status", ["published", "removing", "removed"]);
    const first = (count ?? 0) === 0;

    const { backendBaseUrl } = await import("./pipeline-pack");
    const base = await backendBaseUrl();
    const link = `${base}/review/${encodeURIComponent(article.draftId)}`;
    const settings = `${base}/settings`;
    const domain = project.domain ? `${project.domain}${sitePath(project)}` : project.slug;
    const title = article.title?.trim() || "Your new article";
    const mail = reviewReadyEmail({ base, first, domain, title, link, settings });

    const res = await fetch(RESEND_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to, subject: mail.subject, text: mail.text, html: mail.html }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      console.warn(`[review-email] ${project.slug}: Resend answered ${res.status}`);
      return "skipped";
    }
    return "sent";
  } catch (e) {
    console.warn(`[review-email] ${project.slug}: ${e instanceof Error ? e.message : String(e)}`);
    return "skipped";
  }
}
