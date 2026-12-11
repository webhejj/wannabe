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
import { capture, die, get, getOptional, projectDir, say, wannabeDir } from "./plugin.ts";

export interface Built {
  /** The image with its tag, e.g. registry.example.com/app:20260101_120000. */
  image: string;
  /** Whether the registry has it; false for an image only in this computer's Docker. */
  pushed: boolean;
  /** The commit it was built from. */
  revision?: string;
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
    return { ...built, image: String(built.image), pushed: built.pushed === true };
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

/** The commit the project is at; exits 1 when it has none. */
export function headRevision(): string {
  const revision = capture(["git", "rev-parse", "HEAD"]).stdout.trim();
  if (!revision) die(1, `${projectDir} has no commit to label the image with`);
  return revision;
}

/**
 * Refuses uncommitted changes, since the image records the commit it was built from; with `ignore`
 * (--ignore-uncommitted) builds anyway, for changes that do not go into the image.
 */
export function requireCommitted(ignore: boolean): void {
  const uncommitted = capture(["git", "status", "--porcelain", "--untracked-files=no"]).stdout.trim();
  if (!uncommitted) return;
  say(uncommitted);
  if (!ignore) die(1, "uncommitted changes; commit them, or check they do not go into the image and pass --ignore-uncommitted");
  say("Building anyway (--ignore-uncommitted): the image's commit does not fully describe it");
}

/** How docker.yaml builds the image: Jib through Gradle tasks, or a Dockerfile with docker buildx. */
export async function builder(): Promise<{ kind: "jib" } | { kind: "dockerfile"; dockerfile: string }> {
  const jib = (await readValue(wannabeDir, "docker", "spec.pushTasks")) ?? (await readValue(wannabeDir, "docker", "spec.buildTasks"));
  const dockerfile = await getOptional("docker", "spec.dockerfile");
  if (jib !== undefined && dockerfile) die(1, "spec.pushTasks/buildTasks or spec.dockerfile in .wannabe/docker.yaml, not both");
  if (jib === undefined && !dockerfile) die(1, "no spec.pushTasks, spec.buildTasks or spec.dockerfile in .wannabe/docker.yaml");
  return dockerfile ? { kind: "dockerfile", dockerfile } : { kind: "jib" };
}

/**
 * The docker buildx build of the Dockerfile, as docker.yaml says, with a tag picked for it: the time of the
 * build, YYYYMMDD_HHMMSS. `output` is --load, into this computer's Docker, or --push, to the registry.
 */
export async function dockerfileBuild(dockerfile: string, revision: string, output: "--load" | "--push") {
  const image = await get("docker", "spec.image");
  if (/:[^:/]*$/.test(image)) die(1, `spec.image is ${image}; give it without a tag, wannabe picks the tag`);
  if (!existsSync(join(projectDir, dockerfile))) die(1, `no ${dockerfile} in ${projectDir}`);
  const context = (await getOptional("docker", "spec.context")) ?? ".";
  const platform = await getOptional("docker", "spec.platform");
  const buildArgs = await readValue(wannabeDir, "docker", "spec.buildArgs");
  if (buildArgs !== undefined && (typeof buildArgs !== "object" || Array.isArray(buildArgs))) {
    die(1, "spec.buildArgs in .wannabe/docker.yaml must be a mapping of name to value");
  }

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const tag = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const reference = `${image}:${tag}`;

  const command = ["docker", "buildx", "build", "--file", dockerfile, "--tag", reference];
  command.push("--label", `org.opencontainers.image.revision=${revision}`, "--label", `org.opencontainers.image.created=${now.toISOString()}`);
  if (platform) command.push("--platform", platform);
  for (const [name, value] of Object.entries((buildArgs ?? {}) as Record<string, unknown>)) command.push("--build-arg", `${name}=${value}`);
  command.push(output, context);
  return { command, reference, platform };
}
