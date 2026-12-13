import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { git, logged, releaseProject, scratch, state, wannabe, write } from "./helpers.ts";

/** build.yaml whose built commands log to steps.log and write dist/out.txt from the tree. */
const BUILD = `kind: Build
spec:
  built:
    - [sh, -c, 'echo built >> steps.ignored']
    - [sh, -c, 'mkdir -p dist && cat src/main.txt > dist/out.txt']
  tested:
    - [sh, -c, 'echo tested >> steps.ignored']
  unit-tested:
    - [sh, -c, 'echo unit-tested >> steps.ignored']
  cleaned:
    - [rm, -rf, dist]
  outputs: [dist/out.txt]
`;

const project = (build = BUILD, files: Record<string, string> = {}) => releaseProject({ ".wannabe/build.yaml": build, ...files });
const steps = (dir: string) => (existsSync(join(dir, "steps.ignored")) ? readFileSync(join(dir, "steps.ignored"), "utf8") : "");
const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

describe("app built", () => {
  test("answers 3 without .wannabe/build.yaml, or without spec.built in it", () => {
    const none = scratch({ ".wannabe/docker.yaml": "kind: DockerImage\nspec: {}\n" });
    expect(wannabe(none, ["app", "built"]).code).toBe(3);
    const { project: dir, env } = project("kind: Build\nspec:\n  tested:\n    - [true]\n");
    expect(wannabe(dir, ["app", "built"], "wannabe", env).code).toBe(3);
  });

  test("runs spec.built in order and records the commit, a clean tree and the outputs' hashes", () => {
    const { project: dir, env } = project();
    const built = wannabe(dir, ["app", "built"], "wannabe", env);
    expect(built.code).toBe(0);
    expect(steps(dir)).toBe("built\n");
    expect(state(dir, "build.json")).toMatchObject({
      revision: git(dir, "rev-parse", "HEAD"),
      dirty: false,
      outputs: { "dist/out.txt": sha256(join(dir, "dist/out.txt")) },
    });
  });

  test("stops at the first failing command, saying its exit code, and records nothing", () => {
    const { project: dir, env } = project("kind: Build\nspec:\n  built:\n    - [sh, -c, 'exit 7']\n    - [sh, -c, 'echo two >> steps.ignored']\n");
    const built = wannabe(dir, ["app", "built"], "wannabe", env);
    expect(built.code).toBe(1);
    expect(built.stderr).toContain("exit 7");
    expect(steps(dir)).toBe("");
    expect(existsSync(join(dir, ".wannabe/.state/build.json"))).toBe(false);
  });

  test("fails, recording nothing, when an output is missing after the commands", () => {
    const { project: dir, env } = project("kind: Build\nspec:\n  built:\n    - [true]\n  outputs: [dist/out.txt]\n");
    const built = wannabe(dir, ["app", "built"], "wannabe", env);
    expect(built.code).toBe(1);
    expect(built.stderr).toContain("dist/out.txt");
    expect(existsSync(join(dir, ".wannabe/.state/build.json"))).toBe(false);
  });

  test("refuses commands that are not lists of arguments", () => {
    const { project: dir, env } = project("kind: Build\nspec:\n  built:\n    - pnpm test\n");
    const built = wannabe(dir, ["app", "built"], "wannabe", env);
    expect(built.code).toBe(1);
    expect(built.stderr).toContain("each a list of arguments");
  });

  test("takes no context, and no --ignore-uncommitted", () => {
    const { project: dir, env } = project();
    expect(wannabe(dir, ["app", "built", "--ignore-uncommitted"], "wannabe", env).code).toBe(2);
  });
});

describe("a check build: app built on a dirty tree", () => {
  test("a modified tracked file builds, and is recorded dirty", () => {
    const { project: dir, env } = project();
    write(dir, { "src/main.txt": "v2\n" });
    expect(wannabe(dir, ["app", "built"], "wannabe", env).code).toBe(0);
    expect(readFileSync(join(dir, "dist/out.txt"), "utf8")).toBe("v2\n");
    expect(state(dir, "build.json").dirty).toBe(true);
  });

  test("a new file git does not ignore makes it dirty; an ignored one does not", () => {
    const { project: dir, env } = project();
    write(dir, { "notes.ignored": "x\n" });
    expect(wannabe(dir, ["app", "built"], "wannabe", env).code).toBe(0);
    expect(state(dir, "build.json").dirty).toBe(false);
    write(dir, { "src/new.txt": "x\n" });
    expect(wannabe(dir, ["app", "built"], "wannabe", env).code).toBe(0);
    expect(state(dir, "build.json").dirty).toBe(true);
  });

  test("a tree that changes during the build makes it dirty", () => {
    const { project: dir, env } = project("kind: Build\nspec:\n  built:\n    - [sh, -c, 'echo changed >> src/main.txt']\n");
    expect(wannabe(dir, ["app", "built"], "wannabe", env).code).toBe(0);
    expect(state(dir, "build.json").dirty).toBe(true);
  });
});

describe("app tested, unit-tested, cleaned", () => {
  test("run their lists, record nothing, and answer 3 when build.yaml leaves them out", () => {
    const { project: dir, env } = project();
    expect(wannabe(dir, ["app", "tested"], "wannabe", env).code).toBe(0);
    expect(wannabe(dir, ["app", "unit-tested"], "wannabe", env).code).toBe(0);
    expect(steps(dir)).toBe("tested\nunit-tested\n");
    expect(existsSync(join(dir, ".wannabe/.state/build.json"))).toBe(false);

    write(dir, { "dist/out.txt": "x" });
    expect(wannabe(dir, ["app", "cleaned"], "wannabe", env).code).toBe(0);
    expect(existsSync(join(dir, "dist"))).toBe(false);

    const bare = project("kind: Build\nspec:\n  built:\n    - [true]\n");
    expect(wannabe(bare.project, ["app", "tested"], "wannabe", bare.env).code).toBe(3);
    expect(wannabe(bare.project, ["app", "cleaned"], "wannabe", bare.env).code).toBe(3);
  });

  test("run on a dirty tree too: they build nothing that leaves this computer", () => {
    const { project: dir, env } = project();
    write(dir, { "src/main.txt": "v2\n" });
    expect(wannabe(dir, ["app", "tested"], "wannabe", env).code).toBe(0);
  });
});

describe("a Dockerfile build after app built", () => {
  test("refuses when app built has not run", () => {
    const { project: dir, env, log } = project();
    const built = wannabe(dir, ["docker", "built"], "wannabe", env);
    expect(built.code).toBe(1);
    expect(built.stderr).toContain("app built");
    expect(logged(log)).toEqual([]);
  });

  test("refuses a build of another commit, in docker built and docker pushed", () => {
    const { project: dir, env } = project();
    expect(wannabe(dir, ["app", "built"], "wannabe", env).code).toBe(0);
    write(dir, { "README.md": "x\n" });
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "more");
    expect(wannabe(dir, ["docker", "built"], "wannabe", env).stderr).toContain("app built last ran on");
    expect(wannabe(dir, ["docker", "pushed"], "wannabe", env).stderr).toContain("app built last ran on");
  });

  test("refuses an output changed since app built", () => {
    const { project: dir, env, log } = project();
    expect(wannabe(dir, ["app", "built"], "wannabe", env).code).toBe(0);
    write(dir, { "dist/out.txt": "made by hand\n" });
    const built = wannabe(dir, ["docker", "built"], "wannabe", env);
    expect(built.code).toBe(1);
    expect(built.stderr).toContain("dist/out.txt");
    expect(logged(log)).toEqual([]);
  });

  test("builds after app built of the current commit", () => {
    const { project: dir, env } = project();
    expect(wannabe(dir, ["app", "built"], "wannabe", env).code).toBe(0);
    const built = wannabe(dir, ["docker", "built"], "wannabe", env);
    expect(built.code).toBe(0);
    expect(built.stdout.trim()).toMatch(/^\d{8}_\d{6}$/);
  });

  test("an image built from a dirty app build is dirty, even once the tree is clean again", () => {
    const { project: dir, env } = project();
    write(dir, { "src/main.txt": "v2\n" });
    expect(wannabe(dir, ["app", "built"], "wannabe", env).code).toBe(0);
    git(dir, "checkout", "--", "src/main.txt");
    const built = wannabe(dir, ["docker", "built"], "wannabe", env);
    expect(built.code).toBe(0);
    expect(built.stdout.trim()).toEndWith("-dirty");
    expect(state(dir, "image.json").dirty).toBe(true);
  });

  test("build.yaml without spec.built asks nothing of a Dockerfile build", () => {
    const { project: dir, env } = project("kind: Build\nspec:\n  tested:\n    - [true]\n");
    expect(wannabe(dir, ["docker", "built"], "wannabe", env).code).toBe(0);
  });
});
