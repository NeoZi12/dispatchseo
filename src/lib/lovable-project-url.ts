import { tokenForRef } from "@/lib/github";
import { githubApi } from "@/lib/repo-publish";
import type { Project } from "@/lib/projects";

// The owner's own project in Lovable, for the "press Publish" asks. Lovable
// writes its README with a link to the project (lovable.dev/projects/<id>),
// and nothing else in the repo names it (.lovable/project.json holds only a
// template id). Without it "Open Lovable" landed on Lovable's home and the
// owner had to find the project themselves (live test, 2026-12-09).
//
// Read through the GitHub API, so it is cached per repo: the first-article
// card polls. A miss (no README, an owner who rewrote it, GitHub down) is
// null and the caller falls back to Lovable's project list.

const LOVABLE_PROJECTS = "https://lovable.dev/projects";
const TTL_MS = 6 * 3_600_000;
const cache = new Map<string, { url: string | null; at: number }>();

export async function lovableProjectUrl(project: Pick<Project, "id" | "slug" | "github_repo" | "github_installation_id">): Promise<string | null> {
  const repo = project.github_repo;
  if (!repo) return null;
  const hit = cache.get(repo);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.url;
  let url: string | null = null;
  try {
    const token = await tokenForRef(project);
    if (token) {
      const res = await githubApi(token, "GET", `/repos/${repo}/readme`);
      const content = res.json?.content;
      if (res.status === 200 && typeof content === "string") {
        const text = Buffer.from(content.replace(/\n/g, ""), "base64").toString("utf8");
        const m = text.match(/https:\/\/lovable\.dev\/projects\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
        if (m) url = `${LOVABLE_PROJECTS}/${m[1].toLowerCase()}`;
      }
    }
  } catch {
    url = null;
  }
  cache.set(repo, { url, at: Date.now() });
  return url;
}

/** Where an "Open Lovable" link goes: the project when known, else the list. */
export function lovableHref(url: string | null | undefined): string {
  return url ?? LOVABLE_PROJECTS;
}
