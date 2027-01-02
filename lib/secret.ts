/**
 * Secrets for plugins: named in .wannabe/secrets.yaml, never held in it. A secret is looked up, in this order, in
 *   1. the environment variable WANNABE_SECRET_<NAME> (name upper-cased, anything but letters and digits as _): CI
 *   2. the command the secret declares, whose output is the value
 *   3. the operating system's store (Keychain, libsecret, Credential Manager), through Bun.secrets, under the
 *      project's metadata.name in secrets.yaml, or its folder's name without one. A secret still under the
 *      folder's name is moved the first time it is read, except in a dry run.
 *
 * WANNABE_SECRET_STORE=<directory> swaps the operating system's store for plain files, for tests.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { contextNames, hasConfig, readValue } from "../src/config.ts";
import { die, projectDir, say, wannabeDir } from "./plugin.ts";

export type Source = "environment" | "command" | "store";

export interface Declared {
  name: string;
  description: string;
  command: string[] | undefined;
}

export const envName = (name: string) => `WANNABE_SECRET_${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;

/** Where secrets were kept before metadata.name: under the project folder's name. */
const folderService = () => `wannabe:${basename(projectDir)}`;

/** One project's secrets live under one service name, so two projects can use the same secret name. */
async function service(): Promise<string> {
  const name = await readValue(wannabeDir, "secrets", "metadata.name");
  return typeof name === "string" && name ? `wannabe:${name}` : folderService();
}

/** The secrets .wannabe/secrets.yaml declares. */
export async function declared(): Promise<Declared[]> {
  const spec = await readValue(wannabeDir, "secrets", "spec");
  if (spec === null || typeof spec !== "object") return [];
  return Object.entries(spec as Record<string, Record<string, unknown> | null>).map(([name, entry]) => ({
    name,
    description: String(entry?.description ?? ""),
    command: entry?.command === undefined ? undefined : [entry.command].flat().map(String),
  }));
}

/** Where a secret is declared, or undefined when it is not. */
export async function declaration(name: string): Promise<Declared | undefined> {
  return (await declared()).find((secret) => secret.name === name);
}

function fileStore(directory: string, service: string, name: string): string {
  return join(directory, `${service.replace(/[^A-Za-z0-9._-]/g, "_")}.${name}`);
}

async function storeGetIn(service: string, name: string): Promise<string | null> {
  const directory = process.env.WANNABE_SECRET_STORE;
  if (directory) {
    try {
      return readFileSync(fileStore(directory, service, name), "utf8");
    } catch {
      return null;
    }
  }
  return Bun.secrets.get({ service, name });
}

async function storeSetIn(service: string, name: string, value: string): Promise<void> {
  const directory = process.env.WANNABE_SECRET_STORE;
  if (directory) {
    mkdirSync(directory, { recursive: true });
    writeFileSync(fileStore(directory, service, name), value, { mode: 0o600 });
    return;
  }
  await Bun.secrets.set({ service, name, value });
}

async function storeDeleteIn(service: string, name: string): Promise<boolean> {
  const directory = process.env.WANNABE_SECRET_STORE;
  if (directory) {
    const file = fileStore(directory, service, name);
    const there = existsSync(file);
    rmSync(file, { force: true });
    return there;
  }
  return Bun.secrets.delete({ service, name });
}

/**
 * A stored secret: under the project's name, or still under its folder's name, from where it is moved, outside
 * a dry run. A failed move leaves it where it was, and the value is used all the same.
 */
async function storeGet(name: string): Promise<string | null> {
  const current = await service();
  const value = await storeGetIn(current, name);
  const old = folderService();
  if (value || old === current) return value;
  const left = await storeGetIn(old, name);
  if (!left || process.env.WANNABE_DRY_RUN === "1") return left;
  try {
    await storeSetIn(current, name, left);
    if ((await storeGetIn(current, name)) !== left) throw new Error("it did not read back");
    await storeDeleteIn(old, name);
    say(`moved '${name}' in the secret store from ${old} to ${current}`);
  } catch (error) {
    say(`could not move '${name}' in the secret store from ${old} to ${current}: ${(error as Error).message}`);
  }
  return left;
}

export async function storeSet(name: string, value: string): Promise<void> {
  await storeSetIn(await service(), name, value);
}

/** Removes a secret from the store, under the project's name and its folder's; whether anything was there. */
export async function storeDelete(name: string): Promise<boolean> {
  const current = await service();
  const deleted = await storeDeleteIn(current, name);
  const old = folderService();
  return old === current ? deleted : (await storeDeleteIn(old, name)) || deleted;
}

export interface Found {
  value: string;
  source: Source;
}

export interface Problem {
  /** What went wrong with the one source that was tried and failed, if any. */
  reason: string;
}

/**
 * Looks a secret up. Returns what was found and where; or, when nothing was, why not: a declared command that
 * failed or an operating system store that could not be reached, which is not the same as "nothing stored".
 */
export async function find(name: string): Promise<Found | Problem> {
  const fromEnvironment = process.env[envName(name)];
  if (fromEnvironment) return { value: fromEnvironment, source: "environment" };

  const command = (await declaration(name))?.command;
  if (command) {
    const result = Bun.spawnSync(command, { cwd: projectDir || process.cwd(), stdout: "pipe", stderr: "pipe", env: process.env });
    const value = result.stdout.toString().trim();
    if (result.exitCode !== 0) return { reason: `its command failed (exit ${result.exitCode}): ${command.join(" ")}` };
    if (!value) return { reason: `its command printed nothing: ${command.join(" ")}` };
    return { value, source: "command" };
  }

  try {
    const value = await storeGet(name);
    if (value) return { value, source: "store" };
    return { reason: "" };
  } catch (error) {
    return { reason: `the operating system's secret store could not be read: ${(error as Error).message}` };
  }
}

/** Why a secret was not found, and what to do about it. */
export async function missing(name: string, problem: Problem): Promise<string> {
  const declaredAs = await declaration(name);
  const parts = [`no secret '${name}'${problem.reason ? `: ${problem.reason}` : ""}`];
  if (declaredAs?.description) parts.push(declaredAs.description);
  parts.push(`store it with: wannabe secret stored ${name}   (in CI, set ${envName(name)})`);
  return parts.join("\n  ");
}

/** A secret's value for a plugin; exits 1, saying how to store it, when there is none. */
export async function getSecret(name: string): Promise<string> {
  const found = await find(name);
  if ("value" in found) return found.value;
  return die(1, await missing(name, found));
}

/** Where a found secret comes from, in words, for people. */
export const sourceText = (name: string, source: Source): string =>
  source === "environment" ? `from ${envName(name)}` : source === "command" ? "from its command" : "in the secret store";

/** One variable of spec.env in a context's app.yaml: a plain value, or a secret's name. */
export interface EnvEntry {
  variable: string;
  value?: string;
  secret?: string;
}

/** The spec.env of .wannabe/<context>/app.yaml; exits 1 on an entry that is neither a value nor { secret }. */
export async function envEntries(context: string): Promise<EnvEntry[]> {
  const env = await readValue(wannabeDir, `${context}/app`, "spec.env");
  if (env === undefined || env === null) return [];
  if (typeof env !== "object" || Array.isArray(env)) die(1, `spec.env in .wannabe/${context}/app.yaml must be a map of variables`);
  return Object.entries(env as Record<string, unknown>).map(([variable, entry]) => {
    if (["string", "number", "boolean"].includes(typeof entry)) return { variable, value: String(entry) };
    const secret = (entry as Record<string, unknown> | null)?.secret;
    if (typeof secret === "string" && Object.keys(entry as object).length === 1) return { variable, secret };
    return die(1, `spec.env.${variable} in .wannabe/${context}/app.yaml must be a string or { secret: <name> }`);
  });
}

/**
 * The variables spec.env gives the app, secrets filled in. Every secret is looked up first: one that is missing
 * or undeclared stops it, naming each, before anything starts. A dry run says where each value would come from,
 * runs no secret's command, and returns nothing.
 */
export async function secretEnv(context: string, dryRun: boolean): Promise<Record<string, string>> {
  const vars: Record<string, string> = {};
  const problems: string[] = [];
  for (const { variable, value, secret } of await envEntries(context)) {
    if (secret === undefined) {
      vars[variable] = value ?? "";
      if (dryRun) say(`${variable}\tset in app.yaml`);
      continue;
    }
    const declaredAs = await declaration(secret);
    if (!declaredAs) {
      problems.push(`${variable}: secret '${secret}' is not declared in .wannabe/secrets.yaml; add it under spec there`);
      continue;
    }
    if (dryRun && declaredAs.command && !process.env[envName(secret)]) {
      say(`${variable}\tsecret ${secret}, from its command, not run in a dry run`);
      continue;
    }
    const found = await find(secret);
    if ("value" in found) {
      vars[variable] = found.value;
      if (dryRun) say(`${variable}\tsecret ${secret}, ${sourceText(secret, found.source)}`);
    } else problems.push(`${variable}: ${await missing(secret, found)}`);
  }
  if (problems.length) die(1, problems.join("\n"));
  return vars;
}

/**
 * Who uses each secret: every context's spec.env in app.yaml and dump source in database.yaml, and docker.yaml's
 * registry sign-in.
 */
export async function secretUsers(): Promise<Map<string, string[]>> {
  const users = new Map<string, string[]>();
  const add = (secret: string, user: string) => users.set(secret, [...(users.get(secret) ?? []), user]);
  for (const context of contextNames(wannabeDir)) {
    if (hasConfig(wannabeDir, `${context}/app`)) {
      for (const { variable, secret } of await envEntries(context)) if (secret) add(secret, `${context}/app.yaml ${variable}`);
    }
    for (const field of ["s3.accessKeySecret", "s3.secretKeySecret", "azure.sasSecret"]) {
      const secret = await readValue(wannabeDir, `${context}/database`, `spec.dumps.from.${field}`);
      if (typeof secret === "string") add(secret, `${context}/database.yaml dumps`);
    }
  }
  for (const field of ["usernameSecret", "passwordSecret"]) {
    const secret = await readValue(wannabeDir, "docker", `spec.registry.${field}`);
    if (typeof secret === "string") add(secret, "docker.yaml registry");
  }
  return users;
}
