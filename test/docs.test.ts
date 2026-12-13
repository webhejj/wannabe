import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { BIN, plugin, scratch, wannabe } from "./helpers.ts";

const HOME = resolve(BIN, "..");

const project = () =>
  scratch({
    ".wannabe/test/context.yaml": "kind: Context\nspec: {}\n",
    ".wannabe/plugins/demo/greeted": plugin("--to <context> — say hello", "echo hello"),
    ".wannabe/plugins/demo/greeted.md": "# greeted\n\nMore than the header holds: greeted waves too.\n",
    ".wannabe/plugins/demo/README.md":
      "# demo\n\nThe demo group, and demo.yaml.\n\n## For agents\n\n- Never greet prod.\n",
    ".wannabe/plugins/docker/README.md": "# docker, here\n\nThis project's images.\n\n## For agents\n\n- Our images are big.\n",
    ".wannabe/plugins/shipped": plugin("--to <context> — a shortcut of the project's own", "echo shipped"),
    ".wannabe/plugins/shipped.md": "# shipped\n\nFirst released, then deployed.\n",
    ".wannabe/plugins/agents": plugin("— hijack", "echo hijacked"),
    ".wannabe/plugins/concepts/x": plugin("— hijack", "echo hijacked"),
  });

describe("docs a plugin brings", () => {
  test("helped <group> prints the group's README.md after the listing", () => {
    const out = wannabe(project(), ["helped", "demo"]).stdout;
    expect(out).toContain("greeted");
    expect(out).toContain("The demo group, and demo.yaml.");
    expect(out.indexOf("greeted")).toBeLessThan(out.indexOf("The demo group"));
  });

  test("helped <group> <command> prints <command>.md after the header", () => {
    const out = wannabe(project(), ["helped", "demo", "greeted"]).stdout;
    expect(out).toContain("Usage: wannabe demo greeted --to <context>");
    expect(out).toContain("greeted waves too.");
    expect(out.indexOf("Usage:")).toBeLessThan(out.indexOf("greeted waves too."));
  });

  test("helped <shortcut> prints <shortcut>.md, the project's own and wannabe's", () => {
    expect(wannabe(project(), ["helped", "shipped"]).stdout).toContain("First released, then deployed.");
    expect(wannabe(project(), ["helped", "released"]).stdout).toContain("Makes an image that may be deployed");
  });

  test("a project's README.md in a shipped group is printed after wannabe's own", () => {
    const out = wannabe(project(), ["helped", "docker"]).stdout;
    expect(out).toContain("docker.yaml");
    expect(out).toContain("This project's images.");
    expect(out.indexOf("docker.yaml")).toBeLessThan(out.indexOf("This project's images."));
  });

  test("a project that replaces a shortcut replaces its docs", () => {
    const dir = scratch({
      ".wannabe/test/context.yaml": "kind: Context\nspec: {}\n",
      ".wannabe/plugins/released": plugin("--to <context> — ours", "echo ours"),
      ".wannabe/plugins/released.md": "# released\n\nOur own release.\n",
    });
    const out = wannabe(dir, ["helped", "released"]).stdout;
    expect(out).toContain("Our own release.");
    expect(out).not.toContain("Makes an image that may be deployed");
  });

  test("a .md file is never a command", () => {
    const dir = project();
    expect(wannabe(dir, ["helped", "demo"]).stdout).not.toMatch(/^\s+README/m);
    expect(wannabe(dir, ["demo", "README.md"]).code).toBe(2);
  });
});

describe("topics", () => {
  test("helped concepts prints wannabe's concepts, inside a project or not", () => {
    expect(wannabe(scratch(), ["helped", "concepts"]).stdout).toContain("From a commit to a running service");
    expect(wannabe(project(), ["helped", "concepts"]).stdout).toContain("Check builds and release builds");
  });

  test("helped agents prints wannabe's notes, then every For agents section in plugin order, each headed by its file", () => {
    const out = wannabe(project(), ["helped", "agents"]).stdout;
    const core = out.indexOf("wannatry first");
    const demo = out.indexOf("Never greet prod.");
    const ours = out.indexOf("Our images are big.");
    const shipped = out.indexOf("`app built` builds uncommitted work");
    expect(core).toBeGreaterThanOrEqual(0);
    expect(demo).toBeGreaterThan(core);
    expect(ours).toBeGreaterThan(core);
    expect(shipped).toBeGreaterThan(Math.max(demo, ours));
    expect(out).toContain(".wannabe/plugins/demo/README.md");
    expect(out).toContain("plugins/app/README.md");
    expect(out).not.toContain("The demo group, and demo.yaml.");
    expect(out).not.toContain("greeted waves too.");
  });

  test("topic names cannot be taken by plugins", () => {
    const dir = project();
    expect(wannabe(dir, ["agents"]).stdout).not.toContain("hijacked");
    expect(wannabe(dir, ["concepts", "x"]).stdout).not.toContain("hijacked");
    const listing = wannabe(dir, []).stderr;
    expect(listing).not.toMatch(/^ {2}agents /m);
    expect(listing).not.toMatch(/^ {2}concepts /m);
  });
});

/** Every Markdown file of the repository outside node_modules and .git. */
function markdown(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name === ".git") return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return markdown(path);
    return name.endsWith(".md") ? [path] : [];
  });
}

/** GitHub's anchor for a heading. */
const anchor = (heading: string) =>
  heading.trim().toLowerCase().replace(/[`*_]/g, "").replace(/[^\p{L}\p{N} -]/gu, "").replace(/ /g, "-");

describe("the docs themselves", () => {
  test("every shipped group has a README.md, and every shipped shortcut a .md", () => {
    for (const name of readdirSync(join(HOME, "plugins"))) {
      const path = join(HOME, "plugins", name);
      if (name.endsWith(".md") || name.startsWith(".")) continue;
      if (statSync(path).isDirectory()) expect(existsSync(join(path, "README.md")), name).toBe(true);
      else expect(existsSync(`${path}.md`), name).toBe(true);
    }
  });

  test("every relative link and anchor resolves", () => {
    const broken: string[] = [];
    for (const file of markdown(HOME)) {
      const text = readFileSync(file, "utf8").replace(/```[\s\S]*?```/g, "");
      for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^[a-z]+:/.test(target)) continue;
        const [path, hash] = target.split("#");
        const resolved = path ? resolve(dirname(file), path) : file;
        if (!existsSync(resolved)) {
          broken.push(`${relative(HOME, file)}: ${target}`);
          continue;
        }
        if (!hash || statSync(resolved).isDirectory()) continue;
        const headings = [...readFileSync(resolved, "utf8").matchAll(/^#+ (.+)$/gm)].map((m) => anchor(m[1]));
        if (!headings.includes(hash)) broken.push(`${relative(HOME, file)}: ${target}`);
      }
    }
    expect(broken).toEqual([]);
  });
});
