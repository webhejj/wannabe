import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { children, contexts, describe, descend, DOCS, type Env, isDirectory, locate, pluginHeader, TOPICS } from "./project.ts";
import { selfUsage } from "./self.ts";
import { contextList, sources } from "./config.ts";

const pad = (text: string, width: number) => text.padEnd(width);

/** A group's commands with their usage lines, as printed when a call is incomplete. */
export function listing(env: Env, rel: string): string {
  const lines = [rel ? `Commands in ${rel.replaceAll("/", " ")}:` : "Commands:"];
  if (!rel) {
    lines.push(`  ${pad("helped", 12)} (built-in) [<group> [<command>]] — what the commands do, and how wannabe works`);
    lines.push(`  ${pad("self", 12)} (built-in) installed, uninstalled, updated, completion, get, version`);
  }
  for (const child of children(env, rel)) {
    lines.push(`  ${pad(child, 12)} ${describe(locate(env, rel ? `${rel}/${child}` : child)!)}`);
  }
  return lines.join("\n");
}

/** Every command under a group, indented by depth. */
function tree(env: Env, rel: string, indent: string): string[] {
  const lines: string[] = [];
  for (const child of children(env, rel)) {
    const childRel = rel ? `${rel}/${child}` : child;
    const path = locate(env, childRel)!;
    if (isDirectory(path)) {
      lines.push(`${indent}${child}`);
      lines.push(...tree(env, childRel, `${indent}  `));
    } else {
      lines.push(`${indent}${pad(child, 12)} ${describe(path)}`);
    }
  }
  return lines;
}

/** A Markdown file's text, trimmed; empty when there is none. */
const markdown = (path: string | undefined): string => (path && existsSync(path) ? readFileSync(path, "utf8").trim() : "");

/** The README.md of a group in every root that has one: wannabe's own first, then the project's. */
function groupReadmes(env: Env, rel: string): string[] {
  return [...env.roots].reverse().map((root) => markdown(join(root, rel, "README.md"))).filter(Boolean);
}

/** Every docs file a plugin brings, in plugin order; a command's or shortcut's .md only where it is not shadowed. */
function docsFiles(env: Env): { path: string; shown: string }[] {
  const seen = new Set<string>();
  const found: { path: string; shown: string }[] = [];
  for (const root of env.roots) {
    const base = root === join(env.home, "plugins") ? env.home : (env.project ?? root);
    const walk = (dir: string) => {
      for (const name of readdirSync(dir).sort()) {
        const path = join(dir, name);
        if (name.startsWith(".")) continue;
        if (statSync(path).isDirectory()) walk(path);
        else if (name.endsWith(".md")) {
          const rel = relative(root, path);
          if (name !== "README.md" && seen.has(rel)) continue;
          seen.add(rel);
          found.push({ path, shown: relative(base, path) });
        }
      }
    };
    if (isDirectory(root)) walk(root);
  }
  return found;
}

/** The "## For agents" section of a Markdown text, without its heading; empty when there is none. */
export function forAgents(text: string): string {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => /^## For agents\s*$/.test(line));
  if (start < 0) return "";
  const end = lines.findIndex((line, i) => i > start && /^#{1,2} /.test(line));
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n").trim();
}

/** wannabe helped agents: wannabe's own notes, then every For agents section in reach, in plugin order. */
function agents(env: Env): string {
  const parts = [markdown(join(DOCS, "agents.md"))];
  for (const { path, shown } of docsFiles(env)) {
    const section = forAgents(readFileSync(path, "utf8"));
    if (section) parts.push(`── ${shown}\n\n${section}`);
  }
  return parts.join("\n\n");
}

/** wannabe helped [<topic> | <group>... [<command>]]: returns the text, or throws with an exit code. */
export function helped(env: Env, args: string[]): string {
  if (args[0] === "self") return selfUsage();
  if (args.length === 1 && TOPICS.includes(args[0])) return args[0] === "agents" ? agents(env) : markdown(join(DOCS, `${args[0]}.md`));
  const { rel, consumed } = descend(env, args);
  const words = rel ? rel.split("/") : [];
  if (args.length > consumed) {
    const command = args[consumed];
    const path = locate(env, rel ? `${rel}/${command}` : command);
    if (!path || isDirectory(path)) {
      throw new HelpError(`${env.name}: no command '${command}' in ${rel ? rel.replaceAll("/", " ") : "the top level"}; wannabe helped lists them`);
    }
    const full = [...words, command].join(" ");
    const header = pluginHeader(path).map((line) => line.replace(/^wannabe:\s*/, `Usage: wannabe ${full} `));
    const origin = path.startsWith(env.home + "/") ? `Built into wannabe: ${path}` : `From this project: ${path}`;
    const more = markdown(locate(env, rel ? `${rel}/${command}.md` : `${command}.md`));
    return [...header, "", origin, ...(more ? ["", more] : [])].join("\n");
  }
  if (rel) return [`wannabe ${words.join(" ")} — commands:`, ...tree(env, rel, "  "), ...groupReadmes(env, rel).flatMap((text) => ["", text])].join("\n");

  const project = env.project
    ? [
        `Project: ${env.project}`,
        `Contexts: ${contextList(env.wannabeDir!).map((c) => (c.label ? `${c.name} (${c.label})` : c.name)).join(" ")}`,
        ...sources(env.wannabeDir!).broken.map((link) => `Broken include: ${link.label} points to ${link.target}, which is not a folder`),
      ]
    : ["No project here: commands run inside a directory holding .wannabe/, or below one."];
  return [
    "wannabe — say what you want to be true of an environment, one small step at a time.",
    "",
    "  wannabe <group> <command> --to <context>    e.g. wannabe deployment synced --to test",
    "  wannatry <group> <command> ...              the same, as a dry run",
    "  wannado <group> <command> ...               another name, when an action reads better",
    "",
    ...project,
    "",
    "Commands:",
    ...tree(env, "", "  "),
    "",
    "Built-ins:",
    "  helped [<group> [<command>]]   this, or one group or command in detail, with its docs",
    `  helped <topic>                 one of wannabe's docs: ${TOPICS.join(", ")}`,
    "  self                           installed, uninstalled, updated, completion, get, version",
    "",
    "A failed shortcut stops at the step that failed and names it: fix the cause, then run the steps from there.",
    "Exit codes: 0 success, 1 failure, 2 wrong call, 3 not possible in this context.",
  ].join("\n");
}

export class HelpError extends Error {}
