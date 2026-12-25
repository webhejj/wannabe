/**
 * The image builds of `docker built` and `docker pushed`, and the record of the last one, which `docker pushed`
 * pushes and `deployment pinned` pins.
 *
 * The record is .wannabe/.state/image.json, ignored by git, whichever way the image was built. A project last
 * built by an older wannabe has only Jib's own build/jib-image.json, which stands in for it.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readValue } from "../src/config.ts";
import { commandList } from "./build.ts";
import { die, get, getOptional, projectDir, say, wannabeDir } from "./plugin.ts";

export interface Built {
  /** The image with its tag, e.g. registry.example.com/app:20260101_120000. */
  image: string;
  /** Whether the registry has it; false for an image only in this computer's Docker. */
  pushed: boolean;
  /** The commit it was built from. */
  revision?: string;
  /** Whether it was built from a tree git does not fully describe: a check build, which never leaves this computer. */
  dirty?: boolean;
  /** The platform it was built for, when docker.yaml names one. */
  platform?: string;
}

const stateDir = () => join(wannabeDir, ".state");
const record = () => join(stateDir(), "image.json");
const jibRecord = () => join(projectDir, "build", "jib-image.json");

/** The last build; undefined when there is none. */
export async function lastBuild(): Promise<Built | undefined> {
  if (existsSync(record())) {
    const built = await Bun.file(record()).json();
    return { ...built, image: String(built.image), pushed: built.pushed === true, dirty: built.dirty === true };
  }
  if (existsSync(jibRecord())) {
    const jib = await Bun.file(jibRecord()).json();
    return { image: String(jib.image), pushed: jib.imagePushed === true };
  }
  return undefined;
}

/** Records the last build. */
export function recordBuild(built: Built): void {
  mkdirSync(stateDir(), { recursive: true });
  writeFileSync(join(stateDir(), ".gitignore"), "*\n");
  writeFileSync(record(), JSON.stringify(built, null, 2) + "\n");
}

/** The tag of an image reference: what follows the last colon after the last slash. */
export const tagOf = (image: string): string => image.split(":").at(-1)!;

/** The image reference without its tag. */
export const withoutTag = (image: string): string => image.replace(/:[^:/]*$/, "");

/**
 * Whether the image goes to a registry: spec.push in docker.yaml, true when left out. false is for hosts without a
 * registry: docker pushed has nothing to do, and deployment pulled copies the image over ssh instead.
 */
export async function pushes(): Promise<boolean> {
  const push = await readValue(wannabeDir, "docker", "spec.push");
  if (push !== undefined && typeof push !== "boolean") die(1, `spec.push in .wannabe/docker.yaml is ${push}; true or false`);
  return push !== false;
}

/**
 * The registry an image reference names, as Docker reads it: the part before the first slash when it looks like a
 * host (it has a dot or a port, or is localhost), Docker Hub otherwise.
 */
export function registryOf(image: string): string {
  const first = image.split("/")[0];
  const host = image.includes("/") && (first.includes(".") || first.includes(":") || first === "localhost") ? first : "docker.io";
  return ["index.docker.io", "registry-1.docker.io"].includes(host) ? "docker.io" : host;
}

/** Refuses to push an image to another registry than the one spec.registry.host signs in to. */
export async function requireRegistryOf(image: string): Promise<void> {
  const host = await getOptional("docker", "spec.registry.host");
  if (host && registryOf(image) !== registryOf(`${host}/x`)) {
    die(1, `${image} goes to ${registryOf(image)}, but spec.registry.host in .wannabe/docker.yaml signs in to ${host}`);
  }
}

/** How docker.yaml builds the image. */
export type Builder =
  | { kind: "dockerfile"; dockerfile: string }
  | { kind: "commands"; built?: string[][]; pushed?: string[][] }
  /** Deprecated: spec.pushTasks and spec.buildTasks, Gradle tasks writing build/jib-image.json. */
  | { kind: "jib"; pushTasks?: string[]; buildTasks?: string[] };

const tasks = (value: unknown) => (value === undefined ? undefined : Array.isArray(value) ? value.map(String) : [String(value)]);

/** How docker.yaml builds the image: a Dockerfile, commands, or (deprecated) Jib's Gradle tasks; exactly one. */
export async function builder(): Promise<Builder> {
  const value = (path: string) => readValue(wannabeDir, "docker", path);
  const dockerfile = await getOptional("docker", "spec.dockerfile");
  const built = commandList(await value("spec.built"), "spec.built in .wannabe/docker.yaml");
  const pushed = commandList(await value("spec.pushed"), "spec.pushed in .wannabe/docker.yaml");
  const pushTasks = tasks(await value("spec.pushTasks"));
  const buildTasks = tasks(await value("spec.buildTasks"));
  const kinds = [dockerfile, built || pushed, pushTasks || buildTasks].filter(Boolean).length;
  if (kinds > 1) die(1, "spec.dockerfile, spec.built/pushed or spec.pushTasks/buildTasks in .wannabe/docker.yaml, not both");
  if (kinds === 0) die(1, "no spec.dockerfile, spec.built or spec.pushed in .wannabe/docker.yaml");
  if (dockerfile) return { kind: "dockerfile", dockerfile };
  if (built || pushed) return { kind: "commands", built, pushed };
  return { kind: "jib", pushTasks, buildTasks };
}

/** Says what replaces a deprecated Jib field. */
export function deprecatedJib(field: "pushTasks" | "buildTasks"): void {
  const now = field === "pushTasks" ? "pushed" : "built";
  const task = field === "pushTasks" ? "jib" : "jibDockerBuild";
  say(
    `spec.${field} in .wannabe/docker.yaml is deprecated, and goes in the next version: name the image in spec.image, ` +
      `and the commands in spec.${now}, e.g. spec.${now}: [[./gradlew, ${task}, "-Djib.to.image={image}"]]`,
  );
}

/** spec.image: the image without a tag, which wannabe picks. */
export async function imageName(): Promise<string> {
  const image = await getOptional("docker", "spec.image");
  if (!image) die(1, "no spec.image in .wannabe/docker.yaml: the image wannabe names, without a tag");
  if (/:[^:/]*$/.test(image)) die(1, `spec.image is ${image}; give it without a tag, wannabe picks the tag`);
  return image;
}

/**
 * A tag for a build now: YYYYMMDD_HHMMSS, in UTC, with -dirty for a dirty one. Local time would repeat an hour when
 * daylight saving ends, and give a later build an earlier tag.
 */
export function newTag(dirty: boolean, now = new Date()): string {
  // 2026-01-31T09:05:07.123Z is 20260131_090507.
  const time = now.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "_");
  return dirty ? `${time}-dirty` : time;
}

/** Commands with {image} and {tag} filled in. */
export const filled = (commands: string[][], image: string, tag: string): string[][] =>
  commands.map((command) => command.map((word) => word.replaceAll("{image}", `${image}:${tag}`).replaceAll("{tag}", tag)));

/** The Gradle command of the project: its wrapper, or gradle. */
export const gradlew = (): string => (existsSync(join(projectDir, "gradlew")) ? "./gradlew" : "gradle");

/**
 * The docker buildx build of the Dockerfile as docker.yaml says, for `reference`, labelled with the commit, and
 * the commit followed by -dirty for a dirty build. `output` is --load, into this computer's Docker, or --push.
 */
export async function dockerfileBuild(dockerfile: string, reference: string, revision: string, dirty: boolean, output: "--load" | "--push") {
  if (!existsSync(join(projectDir, dockerfile))) die(1, `no ${dockerfile} in ${projectDir}`);
  const context = (await getOptional("docker", "spec.context")) ?? ".";
  const platform = await getOptional("docker", "spec.platform");
  const buildArgs = await readValue(wannabeDir, "docker", "spec.buildArgs");
  if (buildArgs !== undefined && (typeof buildArgs !== "object" || Array.isArray(buildArgs))) {
    die(1, "spec.buildArgs in .wannabe/docker.yaml must be a mapping of name to value");
  }
  const command = ["docker", "buildx", "build", "--file", dockerfile, "--tag", reference];
  command.push("--label", `org.opencontainers.image.revision=${revision}${dirty ? "-dirty" : ""}`);
  command.push("--label", `org.opencontainers.image.created=${new Date().toISOString()}`);
  if (platform) command.push("--platform", platform);
  for (const [name, value] of Object.entries((buildArgs ?? {}) as Record<string, unknown>)) command.push("--build-arg", `${name}=${value}`);
  command.push(output, context);
  return { command, platform };
}
