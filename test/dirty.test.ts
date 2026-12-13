import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { git, logged, releaseProject, state, wannabe, write, writeState } from "./helpers.ts";

/** A project with a registry, and one whose image is copied over ssh to a host. */
const withRegistry = () => releaseProject();
const withHost = () => {
  const s = releaseProject({
    ".wannabe/docker.yaml": "kind: DockerImage\nspec:\n  dockerfile: docker/Dockerfile\n  image: my-app\n  push: false\n",
    ".wannabe/test/context.yaml": "kind: Context\nspec:\n  endpoints:\n    host: deploy@test-host\n",
  });
  return s;
};
const compose = (infra: string) => readFileSync(join(infra, "test/app/compose.yml"), "utf8");
const setPinned = (infra: string, image: string) => {
  write(infra, { "test/app/compose.yml": `services:\n  app:\n    image: ${image}\n` });
  git(infra, "commit", "-q", "-am", "pin");
  git(infra, "push", "-q");
};

describe("docker built: a check build", () => {
  test("a clean tree builds a clean image: no -dirty, the commit as its label", () => {
    const { project, env, log } = withRegistry();
    const built = wannabe(project, ["docker", "built"], "wannabe", env);
    expect(built.code).toBe(0);
    expect(built.stdout.trim()).toMatch(/^\d{8}_\d{6}$/);
    const revision = git(project, "rev-parse", "HEAD");
    expect(logged(log)[0]).toContain(`--label org.opencontainers.image.revision=${revision} `);
    expect(state(project, "image.json")).toMatchObject({ pushed: false, revision, dirty: false });
  });

  test("a modified tracked file builds a dirty image: -dirty tag, commit-dirty label, dirty record", () => {
    const { project, env, log } = withRegistry();
    write(project, { "src/main.txt": "v2\n" });
    const built = wannabe(project, ["docker", "built"], "wannabe", env);
    expect(built.code).toBe(0);
    const tag = built.stdout.trim();
    expect(tag).toMatch(/^\d{8}_\d{6}-dirty$/);
    const revision = git(project, "rev-parse", "HEAD");
    expect(logged(log)[0]).toContain(`--tag registry.example.com/app:${tag} `);
    expect(logged(log)[0]).toContain(`--label org.opencontainers.image.revision=${revision}-dirty `);
    expect(state(project, "image.json")).toMatchObject({ image: `registry.example.com/app:${tag}`, dirty: true });
  });

  test("a new file git does not ignore makes it dirty; an ignored one does not", () => {
    const ignored = withRegistry();
    write(ignored.project, { "notes.ignored": "x\n" });
    expect(wannabe(ignored.project, ["docker", "built"], "wannabe", ignored.env).stdout.trim()).not.toEndWith("-dirty");

    const untracked = withRegistry();
    write(untracked.project, { "src/new.txt": "x\n" });
    expect(wannabe(untracked.project, ["docker", "built"], "wannabe", untracked.env).stdout.trim()).toEndWith("-dirty");
  });

  test("--ignore-uncommitted is gone", () => {
    const { project, env } = withRegistry();
    expect(wannabe(project, ["docker", "built", "--ignore-uncommitted"], "wannabe", env).code).toBe(2);
  });
});

describe("a dirty build never leaves this computer", () => {
  test("docker pushed refuses a dirty build, and pushes nothing", () => {
    const { project, env, log } = withRegistry();
    write(project, { "src/main.txt": "v2\n" });
    expect(wannabe(project, ["docker", "built"], "wannabe", env).code).toBe(0);
    git(project, "checkout", "--", "src/main.txt");
    const pushed = wannabe(project, ["docker", "pushed"], "wannabe", env);
    expect(pushed.code).toBe(1);
    expect(pushed.stderr).toContain("dirty");
    expect(logged(log).some((line) => line.startsWith("push "))).toBe(false);
  });

  test("docker pushed refuses a dirty tree when it would build and push in one step", () => {
    const { project, env, log } = withRegistry();
    write(project, { "src/main.txt": "v2\n" });
    const pushed = wannabe(project, ["docker", "pushed"], "wannabe", env);
    expect(pushed.code).toBe(1);
    expect(pushed.stderr).toContain("dirty");
    expect(logged(log)).toEqual([]);
  });

  test("deployment pinned refuses a dirty build", () => {
    const { project, infra, env } = withHost();
    write(project, { "src/main.txt": "v2\n" });
    expect(wannabe(project, ["docker", "built"], "wannabe", env).code).toBe(0);
    const pinned = wannabe(project, ["deployment", "pinned", "--to", "test"], "wannabe", env);
    expect(pinned.code).toBe(1);
    expect(pinned.stderr).toContain("dirty");
    expect(compose(infra)).toContain("registry.example.com/app:1");
  });

  test("deployment pulled refuses an image whose tag ends in -dirty", () => {
    const { project, infra, env } = withHost();
    setPinned(infra, "my-app:20261212_101035-dirty");
    const pulled = wannabe(project, ["deployment", "pulled", "--to", "test", "--dry-run"], "wannabe", env);
    expect(pulled.code).toBe(1);
    expect(pulled.stderr).toContain("dirty");
  });

  test("deployment pulled refuses an image the record marks dirty", () => {
    const { project, infra, env } = withHost();
    setPinned(infra, "my-app:20261212_101035");
    writeState(project, "image.json", { image: "my-app:20261212_101035", pushed: false, dirty: true });
    const pulled = wannabe(project, ["deployment", "pulled", "--to", "test", "--dry-run"], "wannabe", env);
    expect(pulled.code).toBe(1);
    expect(pulled.stderr).toContain("dirty");
  });
});

describe("released: a release build", () => {
  test("refuses a dirty tree before its first step", () => {
    const { project, infra, env, log } = withRegistry();
    write(project, { "src/new.txt": "x\n" });
    const released = wannabe(project, ["released", "--to", "test"], "wannabe", env);
    expect(released.code).toBe(1);
    expect(released.stderr).toContain("src/new.txt");
    expect(released.stderr).not.toContain("── wannabe app built");
    expect(logged(log)).toEqual([]);
    expect(compose(infra)).toContain("registry.example.com/app:1");
  });

  test("a clean tree: app built, docker built, docker pushed, deployment pinned, and no gradle built", () => {
    const { project, env } = releaseProject({ ".wannabe/build.yaml": "kind: Build\nspec:\n  built:\n    - [true]\n" });
    const released = wannabe(project, ["released", "--to", "test"], "wannabe", env);
    expect(released.code).toBe(0);
    const steps = released.stderr.split("\n").filter((line) => line.startsWith("── wannabe"));
    expect(steps).toEqual([
      "── wannabe app built",
      "── wannabe docker built",
      "── wannabe docker pushed",
      "── wannabe deployment pinned --to test",
    ]);
    expect(state(project, "image.json")).toMatchObject({ pushed: true, dirty: false });
  });

  test("a tree that changes during the release stops it before the image leaves", () => {
    const { project, infra, env, log } = releaseProject({
      ".wannabe/build.yaml": "kind: Build\nspec:\n  built:\n    - [sh, -c, 'echo changed >> src/main.txt']\n",
    });
    const released = wannabe(project, ["released", "--to", "test"], "wannabe", env);
    expect(released.code).toBe(1);
    expect(released.stderr).toContain("dirty");
    expect(logged(log).some((line) => line.startsWith("push "))).toBe(false);
    expect(compose(infra)).toContain("registry.example.com/app:1");
  });

  test("--ignore-uncommitted is gone", () => {
    const { project, env } = withRegistry();
    expect(wannabe(project, ["released", "--to", "test", "--ignore-uncommitted"], "wannabe", env).code).toBe(2);
  });

  test("a dry run builds nothing, and pinned says it would pin the build docker built makes", () => {
    const { project, env, log } = withRegistry();
    writeState(project, "image.json", { image: "registry.example.com/app:old", pushed: true, dirty: false });
    const dry = wannabe(project, ["released", "--to", "test", "--dry-run"], "wannabe", env);
    expect(dry.code).toBe(0);
    expect(logged(log)).toEqual([]);
    expect(dry.stderr).toContain("the image docker built makes");
    expect(dry.stderr).not.toContain("app:old");
  });
});
