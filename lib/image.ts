/**
 * The last image `docker pushed` built, for `deployment pinned` to pin by default.
 *
 * A Jib build records it in build/jib-image.json. A Dockerfile build has no build directory of its own, so wannabe
 * records it in .wannabe/.state/image.json, in the same shape, ignored by git. When both exist the newer one is the
 * last build.
 */
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectDir, wannabeDir } from "./plugin.ts";

export interface Built {
  /** The image with its tag, e.g. registry.example.com/app:20260101_120000. */
  image: string;
  imagePushed: boolean;
}

const jibRecord = () => join(projectDir, "build", "jib-image.json");
const stateDir = () => join(wannabeDir, ".state");
const dockerfileRecord = () => join(stateDir(), "image.json");

/** The last build, from whichever record is newer; undefined when there is none. */
export async function lastBuild(): Promise<Built | undefined> {
  const records = [jibRecord(), dockerfileRecord()].filter((path) => existsSync(path));
  if (records.length === 0) return undefined;
  const newest = records.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  const record = await Bun.file(newest).json();
  return { image: String(record.image), imagePushed: record.imagePushed === true };
}

/** Records a Dockerfile build as the last build. */
export function recordBuild(built: Built): void {
  mkdirSync(stateDir(), { recursive: true });
  writeFileSync(join(stateDir(), ".gitignore"), "*\n");
  writeFileSync(dockerfileRecord(), JSON.stringify(built, null, 2) + "\n");
}

/** The tag of an image reference: what follows the last colon after the last slash. */
export const tagOf = (image: string): string => image.split(":").at(-1)!;

/** The image reference without its tag. */
export const withoutTag = (image: string): string => image.replace(/:[^:/]*$/, "");
