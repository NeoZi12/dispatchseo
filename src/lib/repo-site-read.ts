import "server-only";
import { githubReader } from "@/lib/blog-store";
import { repoMismatchOf, siteRoot, sitePath } from "@/lib/site-root";
import type { Project } from "@/lib/projects";
import type { RepoDigestOptions, RepoSource } from "@/lib/repo-digest";

// The door from a project to its repository's files, for the times the site
// itself will not let us in (repo-digest.ts says why). Server-only because
// the reader holds the installation token; the digest logic it feeds is pure.

/** The connected repo may stand in for the site: one is connected and the
 *  repo/site check has not found it to be some other project's (or empty).
 *  An unchecked repo counts - the check only ever flags a clear miss. */
export function repoCanStandInForSite(project: Pick<Project, "github_repo"> & { repo_site_check?: unknown }): boolean {
  return Boolean(project.github_repo) && !repoMismatchOf(project);
}

/** The repo's default branch as a RepoSource, with the options that place its
 *  files at the site's own addresses. Null when no repo can stand in, or
 *  GitHub will not give us the tree (no installation token, empty repo). */
export async function repoSiteSource(
  project: Project,
  maxPages?: number,
): Promise<{ src: RepoSource; opts: RepoDigestOptions } | null> {
  if (!repoCanStandInForSite(project)) return null;
  const reader = await githubReader(project).catch(() => null);
  if (!reader || !reader.files.length) return null;
  return {
    src: { files: reader.files.map((f) => ({ path: f.path, size: f.size })), read: (p) => reader.read(p) },
    opts: { root: siteRoot(project), domain: project.domain, sitePath: sitePath(project), maxPages },
  };
}
