/**
 * The app's build before its image: the commands .wannabe/build.yaml lists for app built, tested, unit-tested and
 * cleaned, and the record of the last app built, which a Dockerfile build checks.
 *
 * The record is .wannabe/.state/build.json, ignored by git, beside the image's.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { readValue } from "../src/config.ts";
import { die, projectDir, run, say, wannabeDir } from "./plugin.ts";
import { dirtyBetween, tree } from "./tree.ts";

export interface AppBuild {
  /** The commit built. */
  revision: string;
  /** Whether the tree held changes git does not have, or changed, during the build. */
  dirty: boolean;
  /** SHA-256 of each of spec.outputs, by path. */
  outputs: Record<string, string>;
}

const stateDir = () => join(wannabeDir, ".state");
const record = () => join(stateDir(), "build.json");

/** A list of commands from build.yaml or docker.yaml, each a list of arguments; undefined when left out. */
export function commandList(value: unknown, where: string): string[][] | undefined {
  if (value === undefined) return undefined;
  const wrong = () => die(1, `${where} must be a list of commands, each a list of arguments: [[pnpm, test]]`);
  if (!Array.isArray(value) || value.length === 0) wrong();
  return (value as unknown[]).map((command) => {
    if (!Array.isArray(command) || command.length === 0 || command.some((word) => word === null || typeof word === "object")) wrong();
    return (command as unknown[]).map(String);
  });
}

/** The commands build.yaml lists for one of the app commands; undefined without them. */
export async function buildCommands(command: string): Promise<string[][] | undefined> {
  return commandList(await readValue(wannabeDir, "build", `spec.${command}`), `spec.${command} in .wannabe/build.yaml`);
}

/** spec.outputs in build.yaml: paths relative to the project. */
async function outputs(): Promise<string[]> {
  const value = await readValue(wannabeDir, "build", "spec.outputs");
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((path) => typeof path !== "string")) die(1, "spec.outputs in .wannabe/build.yaml must be a list of paths");
  return value as string[];
}

/** SHA-256 of a file, or of a directory's files by path and content. */
function hash(path: string): string {
  const digest = createHash("sha256");
  if (!statSync(path).isDirectory()) return digest.update(readFileSync(path)).digest("hex");
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : [join(dir, name)]));
  for (const file of files(path).sort()) digest.update(relative(path, file)).update("\0").update(readFileSync(file)).update("\0");
  return digest.digest("hex");
}

/** Runs commands in order in the project directory, stopping at the first that fails. */
async function runAll(commands: string[][]): Promise<void> {
  for (const command of commands) {
    say(`── ${command.join(" ")}`);
    await run(command);
  }
}

/** app tested, unit-tested, cleaned: runs what build.yaml lists, recording nothing; answers 3 without it. */
export async function appCommand(command: string): Promise<void> {
  const commands = await buildCommands(command);
  if (!commands) die(3, `no spec.${command} in .wannabe/build.yaml`);
  await runAll(commands);
}

/** app built: runs spec.built, checks spec.outputs, and records the build. */
export async function appBuilt(dryRun: boolean): Promise<void> {
  const commands = await buildCommands("built");
  if (!commands) die(3, "no spec.built in .wannabe/build.yaml: nothing to build before the image");
  const paths = await outputs();
  const before = tree();
  if (before.changes) say(`A check build: the tree has changes git does not have, so the build is dirty:\n${before.changes}`);
  await runAll(commands);
  if (dryRun) {
    say("dry run: would record the build");
    return;
  }
  for (const path of paths) if (!existsSync(join(projectDir, path))) die(1, `spec.outputs: ${path} is missing after spec.built`);
  const after = tree();
  const dirty = dirtyBetween(before, after);
  if (!before.changes && dirty) say("The tree changed during the build, so the build is dirty");
  const built: AppBuild = { revision: before.revision, dirty, outputs: Object.fromEntries(paths.map((path) => [path, hash(join(projectDir, path))])) };
  mkdirSync(stateDir(), { recursive: true });
  writeFileSync(join(stateDir(), ".gitignore"), "*\n");
  writeFileSync(record(), JSON.stringify(built, null, 2) + "\n");
  say(`Built ${before.revision.slice(0, 12)}${dirty ? ", dirty" : ""}`);
}

/**
 * Before a Dockerfile build of `revision`: when build.yaml has spec.built, refuses unless app built ran on that
 * commit and its outputs are as it left them. Returns whether that build was dirty.
 */
export async function requireAppBuilt(revision: string): Promise<boolean> {
  if (!(await buildCommands("built"))) return false;
  const refuse = (why: string) => {
    if (process.env.WANNABE_DRY_RUN === "1") {
      say(`dry run: would refuse unless app built runs first (${why})`);
      return false;
    }
    die(1, `${why}; run wannabe app built first, so the image has this commit's build`);
  };
  if (!existsSync(record())) return refuse("app built has not run");
  const built = JSON.parse(readFileSync(record(), "utf8")) as Partial<AppBuild>;
  if (built.revision !== revision) return refuse(`app built last ran on ${String(built.revision).slice(0, 12)}, not on ${revision.slice(0, 12)}`);
  for (const [path, sum] of Object.entries(built.outputs ?? {})) {
    const full = join(projectDir, path);
    if (!existsSync(full) || hash(full) !== sum) return refuse(`${path} changed since app built`);
  }
  return built.dirty === true;
}
