/**
 * Reading .wannabe/: the project's own files, and its includes, folders laid out like .wannabe/ that symlinks in
 * .wannabe/include/ point to. A context comes from one place; a file outside a context too, except secrets.yaml,
 * whose copies are added together. Includes do not nest: an included folder's own include/ and plugins/ are not read.
 */
import { existsSync, lstatSync, readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

/** A problem in the configuration's layout: a context or a file in two places, a secret declared twice. */
export class ConfigError extends Error {}

let fail: (message: string) => never = (message) => {
  throw new ConfigError(message);
};

/** How a layout problem ends the run; a plugin makes it exit 1 with the message. */
export function onConfigError(handler: (message: string) => never): void {
  fail = handler;
}

/** One place configuration is read from: the project's .wannabe/, or an included folder. */
export interface Source {
  /** "" for the project's own .wannabe/, include/<name> for an included folder. */
  label: string;
  /** The folder, symlinks resolved. */
  dir: string;
}

/** A link in include/ whose target is not a folder. */
export interface BrokenLink {
  label: string;
  target: string;
}

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** The places configuration is read from, the project's first, and the links in include/ that lead nowhere. */
export function sources(wannabeDir: string): { sources: Source[]; broken: BrokenLink[] } {
  const found: Source[] = [{ label: "", dir: wannabeDir }];
  const broken: BrokenLink[] = [];
  const include = join(wannabeDir, "include");
  if (isDir(include)) {
    for (const entry of readdirSync(include).sort()) {
      if (entry.startsWith(".")) continue;
      const path = join(include, entry);
      if (isDir(path)) found.push({ label: `include/${entry}`, dir: realpathSync(path) });
      else if (lstatSync(path).isSymbolicLink()) broken.push({ label: `include/${entry}`, target: readlinkSync(path) });
    }
  }
  return { sources: found, broken };
}

/** How a source's file is named in messages. */
export function where(source: Source, rel: string): string {
  return source.label ? `${source.label} (${join(source.dir, rel)})` : `.wannabe/${rel}`;
}

const NOT_CONTEXTS = new Set(["plugins", "include"]);

/** Every context, and the places holding files for it. A project folder holding only .state/ holds none. */
function contextPlaces(wannabeDir: string): Map<string, Source[]> {
  const places = new Map<string, Source[]>();
  const bare = new Set<string>();
  for (const source of sources(wannabeDir).sources) {
    for (const entry of readdirSync(source.dir)) {
      if (entry.startsWith(".") || NOT_CONTEXTS.has(entry) || !isDir(join(source.dir, entry))) continue;
      const files = readdirSync(join(source.dir, entry)).filter((name) => !name.startsWith("."));
      if (files.length === 0 && !source.label) bare.add(entry);
      else if (files.length) places.set(entry, [...(places.get(entry) ?? []), source]);
    }
  }
  // A context folder with nothing in it yet is still the project's context, as it always was.
  for (const context of bare) if (!places.has(context)) places.set(context, [{ label: "", dir: wannabeDir }]);
  return places;
}

/** The contexts, sorted, each with the label of the include it comes from ("" for the project). */
export function contextList(wannabeDir: string): { name: string; label: string }[] {
  return [...contextPlaces(wannabeDir)]
    .map(([name, places]) => ({ name, label: places.map((place) => place.label).filter(Boolean).join(", ") }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function contextNames(wannabeDir: string): string[] {
  return contextList(wannabeDir).map((context) => context.name);
}

/** Where a context's files are; stops when they are in two places. */
export function contextSource(wannabeDir: string, context: string): Source | undefined {
  const places = contextPlaces(wannabeDir).get(context);
  if (!places) return undefined;
  if (places.length > 1) {
    fail(`context '${context}' has files in two places: ${places.map((place) => where(place, context)).join(" and ")}; keep them in one`);
  }
  return places[0];
}

/** The file holding .wannabe/<file>.yaml, and the place it is in; undefined when there is none. */
export function configFile(wannabeDir: string, file: string): { path: string; source: Source } | undefined {
  const slash = file.indexOf("/");
  if (slash > 0) {
    const source = contextSource(wannabeDir, file.slice(0, slash));
    const path = source && join(source.dir, `${file}.yaml`);
    return source && path && existsSync(path) ? { path, source } : undefined;
  }
  const places = sources(wannabeDir).sources.filter((source) => existsSync(join(source.dir, `${file}.yaml`)));
  if (places.length > 1) {
    fail(`${file}.yaml is in two places: ${places.map((place) => where(place, `${file}.yaml`)).join(" and ")}; keep it in one`);
  }
  return places[0] && { path: join(places[0].dir, `${file}.yaml`), source: places[0] };
}

export function hasConfig(wannabeDir: string, file: string): boolean {
  return configFile(wannabeDir, file) !== undefined;
}

async function parse(path: string): Promise<unknown> {
  return Bun.YAML.parse(await Bun.file(path).text());
}

/** Every secrets.yaml added together: metadata from the first that has it, the project's first; spec merged. */
async function secretsDocument(wannabeDir: string): Promise<unknown> {
  let metadata: unknown;
  let spec: Record<string, unknown> | undefined;
  const declaredIn = new Map<string, Source>();
  for (const source of sources(wannabeDir).sources) {
    const path = join(source.dir, "secrets.yaml");
    if (!existsSync(path)) continue;
    const document = (await parse(path)) as Record<string, unknown> | null;
    metadata ??= document?.metadata;
    const own = document?.spec;
    if (own === null || typeof own !== "object") continue;
    spec ??= {};
    for (const [name, value] of Object.entries(own)) {
      const earlier = declaredIn.get(name);
      if (earlier) {
        fail(`secret '${name}' is declared in two places: ${where(earlier, "secrets.yaml")} and ${where(source, "secrets.yaml")}; keep it in one`);
      }
      declaredIn.set(name, source);
      spec[name] = value;
    }
  }
  if (metadata === undefined && spec === undefined) return undefined;
  return { metadata, spec };
}

/** A value from .wannabe/<file>.yaml, following a dotted path; undefined when the file or the value is missing. */
export async function readValue(wannabeDir: string, file: string, path: string): Promise<unknown> {
  let document: unknown;
  if (file === "secrets") document = await secretsDocument(wannabeDir);
  else {
    const found = configFile(wannabeDir, file);
    if (!found) return undefined;
    document = await parse(found.path);
  }
  let node: unknown = document;
  for (const key of path.split(".")) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node ?? undefined;
}

/**
 * What relative paths in .wannabe/<file>.yaml are relative to: the project's root for its own files, the root of
 * the git checkout holding an included folder for that folder's.
 */
export function configBase(wannabeDir: string, file: string): string {
  const found = configFile(wannabeDir, file);
  if (!found?.source.label) return dirname(wannabeDir);
  const result = Bun.spawnSync(["git", "-C", found.source.dir, "rev-parse", "--show-toplevel"], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) fail(`${found.source.label} (${found.source.dir}) is not in a git checkout, so its relative paths have no root`);
  return result.stdout.toString().trim();
}

/** How a value prints: a list one item per line, a mapping as JSON, anything else as text. */
export function formatValue(value: unknown): string {
  if (Array.isArray(value)) return value.map(String).join("\n");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}
