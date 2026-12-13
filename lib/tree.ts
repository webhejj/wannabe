/**
 * The working tree a build is made from: its commit, and the changes git does not have. A build is dirty when the
 * tree had changes before it or after it, or moved to another commit meanwhile: what went in is not the commit.
 */
import { capture, die, projectDir } from "./plugin.ts";

export interface Tree {
  /** The commit checked out. */
  revision: string;
  /** git status --porcelain: modified files, and new files git does not ignore; empty for a clean tree. */
  changes: string;
}

/**
 * The tree as it is now; exits 1 when the project has no commit, unless `optional`, for a deprecated Jib build,
 * which never needed one: then a project outside git is a clean tree of no commit.
 */
export function tree(optional = false): Tree {
  const revision = capture(["git", "rev-parse", "HEAD"]).stdout.trim();
  if (!revision && optional) return { revision: "", changes: "" };
  if (!revision) die(1, `${projectDir} has no commit to label the build with`);
  return { revision, changes: capture(["git", "status", "--porcelain", "--untracked-files=normal"]).stdout.trimEnd() };
}

/** Whether a build from `before` to `after` is dirty: changes on either side, or another commit after. */
export const dirtyBetween = (before: Tree, after: Tree): boolean =>
  before.changes !== "" || after.changes !== "" || before.revision !== after.revision;
