import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { newTag } from "../lib/image.ts";
import { git, logged, releaseProject, state, wannabe, write } from "./helpers.ts";

/** An image tool that logs its arguments to TOOL_LOG, as Jib or ko would take them. */
const TOOL = `#!/bin/sh
echo "$@" >> "$TOOL_LOG"
exit 0
`;

/** A project whose docker.yaml builds with commands, and a fake tool beside the fake docker. */
function commands(spec: string) {
  const s = releaseProject({ ".wannabe/docker.yaml": `kind: DockerImage\nspec:\n  image: registry.example.com/app\n${spec}` });
  write(join(s.root, "bin"), { tool: TOOL });
  const toolLog = join(s.root, "tool.log");
  return { ...s, env: { ...s.env, TOOL_LOG: toolLog }, toolLog };
}

const BUILT = "  built:\n    - [tool, build, --image, '{image}', --tag, '{tag}']\n";
const PUSHED = "  pushed:\n    - [tool, push, --image, '{image}']\n";

describe("the tag", () => {
  test("is the time in UTC, and keeps its order over the end of daylight saving", () => {
    expect(newTag(false, new Date("2026-01-31T09:05:07.123Z"))).toBe("20260131_090507");
    expect(newTag(true, new Date("2026-01-31T10:05:07+01:00"))).toBe("20260131_090507-dirty");
    // 02:30 twice in Budapest on 2026-10-25, an hour apart.
    const first = newTag(false, new Date("2026-10-25T02:30:00+02:00"));
    const second = newTag(false, new Date("2026-10-25T02:30:00+01:00"));
    expect(second > first).toBe(true);
  });
});

describe("an image built by commands", () => {
  test("docker built runs spec.built with wannabe's image and tag, checks Docker has it, and records it", () => {
    const { project, env, log, toolLog } = commands(BUILT + PUSHED);
    const built = wannabe(project, ["docker", "built"], "wannabe", env);
    expect(built.code).toBe(0);
    const tag = built.stdout.trim();
    expect(tag).toMatch(/^\d{8}_\d{6}$/);
    expect(logged(toolLog)).toEqual([`build --image registry.example.com/app:${tag} --tag ${tag}`]);
    expect(logged(log)).toContain(`image inspect registry.example.com/app:${tag}`);
    expect(state(project, "image.json")).toMatchObject({
      image: `registry.example.com/app:${tag}`,
      pushed: false,
      dirty: false,
      revision: git(project, "rev-parse", "HEAD"),
    });
  });

  test("fails, recording nothing, when Docker does not have the image afterwards", () => {
    const { project, env } = commands(BUILT);
    const built = wannabe(project, ["docker", "built"], "wannabe", { ...env, FAKE_DOCKER_MISSING: "1" });
    expect(built.code).toBe(1);
    expect(built.stderr).toContain("registry.example.com/app:");
    expect(existsSync(join(project, ".wannabe/.state/image.json"))).toBe(false);
  });

  test("a dirty tree gets a -dirty tag, which the commands are given", () => {
    const { project, env, toolLog } = commands(BUILT);
    write(project, { "src/main.txt": "v2\n" });
    const tag = wannabe(project, ["docker", "built"], "wannabe", env).stdout.trim();
    expect(tag).toEndWith("-dirty");
    expect(logged(toolLog)[0]).toContain(`--tag ${tag}`);
    expect(state(project, "image.json").dirty).toBe(true);
  });

  test("docker built answers 3 with only spec.pushed: the tool builds and pushes in one step", () => {
    const { project, env, toolLog } = commands(PUSHED);
    expect(wannabe(project, ["docker", "built"], "wannabe", env).code).toBe(3);
    expect(logged(toolLog)).toEqual([]);
  });

  test("docker pushed runs spec.pushed, checks the registry has the image, and records it pushed", () => {
    const { project, env, log, toolLog } = commands(PUSHED);
    const pushed = wannabe(project, ["docker", "pushed"], "wannabe", env);
    expect(pushed.code).toBe(0);
    const tag = pushed.stdout.trim();
    expect(logged(toolLog)).toEqual([`push --image registry.example.com/app:${tag}`]);
    expect(logged(log)).toContain(`buildx imagetools inspect registry.example.com/app:${tag}`);
    expect(state(project, "image.json")).toMatchObject({ image: `registry.example.com/app:${tag}`, pushed: true });
  });

  test("docker pushed fails, recording nothing, when the registry does not have the image", () => {
    const { project, env } = commands(PUSHED);
    const pushed = wannabe(project, ["docker", "pushed"], "wannabe", { ...env, FAKE_DOCKER_UNPUSHED: "1" });
    expect(pushed.code).toBe(1);
    expect(existsSync(join(project, ".wannabe/.state/image.json"))).toBe(false);
  });

  test("docker pushed pushes the local build of the current commit instead of running spec.pushed", () => {
    const { project, env, log, toolLog } = commands(BUILT + PUSHED);
    const tag = wannabe(project, ["docker", "built"], "wannabe", env).stdout.trim();
    expect(wannabe(project, ["docker", "pushed"], "wannabe", env).code).toBe(0);
    expect(logged(log)).toContain(`push registry.example.com/app:${tag}`);
    expect(logged(toolLog).some((line) => line.startsWith("push "))).toBe(false);
  });

  test("refuses spec.dockerfile with spec.built or spec.pushed, and commands without spec.image", () => {
    const both = releaseProject({
      ".wannabe/docker.yaml": `kind: DockerImage\nspec:\n  image: registry.example.com/app\n  dockerfile: docker/Dockerfile\n${PUSHED}`,
    });
    const run = wannabe(both.project, ["docker", "pushed"], "wannabe", both.env);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("not both");

    const unnamed = releaseProject({ ".wannabe/docker.yaml": `kind: DockerImage\nspec:\n${PUSHED}` });
    const refused = wannabe(unnamed.project, ["docker", "pushed"], "wannabe", unnamed.env);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("spec.image");
  });

  test("a push by commands, too, refuses an image of another registry than spec.registry signs in to", () => {
    const s = releaseProject({
      ".wannabe/docker.yaml":
        `kind: DockerImage\nspec:\n  image: ghcr.io/me/app\n${PUSHED}` +
        "  registry:\n    host: registry.example.com\n    usernameSecret: u\n    passwordSecret: p\n",
    });
    write(join(s.root, "bin"), { tool: TOOL });
    const toolLog = join(s.root, "tool.log");
    const pushed = wannabe(s.project, ["docker", "pushed"], "wannabe", { ...s.env, TOOL_LOG: toolLog });
    expect(pushed.code).toBe(1);
    expect(pushed.stderr).toContain("goes to ghcr.io");
    expect(logged(toolLog)).toEqual([]);
  });
});

/** A ./gradlew that logs its tasks and writes build/jib-image.json, as Jib does. */
const GRADLEW = `#!/bin/sh
echo "$@" >> gradlew.ignored
mkdir -p build
pushed=false; for t in "$@"; do [ "$t" = jib ] && pushed=true; done
echo "{\\"image\\": \\"registry.example.com/app:jib\\", \\"imagePushed\\": $pushed}" > build/jib-image.json
`;

describe("deprecated: spec.pushTasks and spec.buildTasks", () => {
  const jib = (spec: string) =>
    releaseProject({ ".gitignore": "dist/\n*.ignored\nbuild/\n", gradlew: GRADLEW, ".wannabe/docker.yaml": `kind: DockerImage\nspec:\n${spec}` });

  test("docker pushed still runs pushTasks and reads Jib's record, saying what replaces them", () => {
    const { project, env } = jib("  pushTasks: [jib]\n");
    const pushed = wannabe(project, ["docker", "pushed"], "wannabe", env);
    expect(pushed.code).toBe(0);
    expect(pushed.stderr).toContain("deprecated");
    expect(pushed.stderr).toContain("spec.pushed");
    expect(state(project, "image.json")).toMatchObject({ image: "registry.example.com/app:jib", pushed: true });
  });

  test("docker built still runs buildTasks, saying what replaces them", () => {
    const { project, env } = jib("  pushTasks: [jib]\n  buildTasks: [jibDockerBuild]\n");
    const built = wannabe(project, ["docker", "built"], "wannabe", env);
    expect(built.code).toBe(0);
    expect(built.stderr).toContain("deprecated");
    expect(built.stderr).toContain("spec.built");
    expect(readFileSync(join(project, "gradlew.ignored"), "utf8")).toBe("jibDockerBuild\n");
  });
});

describe("deprecated: the gradle group", () => {
  const gradle = (files: Record<string, string> = {}) =>
    releaseProject({
      ".gitignore": "dist/\n*.ignored\nbuild/\n",
      gradlew: "#!/bin/sh\necho \"$@\" >> gradlew.ignored\n",
      ".wannabe/gradle.yaml": "kind: GradleBuild\nspec:\n  tasks:\n    built: [bootJar]\n    tested: [test]\n",
      ...files,
    });

  test("gradle built and tested still run their tasks, saying build.yaml replaces them", () => {
    const { project, env } = gradle();
    const built = wannabe(project, ["gradle", "built"], "wannabe", env);
    expect(built.code).toBe(0);
    expect(built.stderr).toContain("deprecated");
    expect(built.stderr).toContain("build.yaml");
    expect(wannabe(project, ["gradle", "tested"], "wannabe", env).stderr).toContain("deprecated");
    expect(readFileSync(join(project, "gradlew.ignored"), "utf8")).toBe("bootJar\ntest\n");
  });

  test("released runs gradle built for a project with gradle.yaml and no build.yaml", () => {
    const { project, env } = gradle();
    const released = wannabe(project, ["released", "--to", "test"], "wannabe", env);
    expect(released.code).toBe(0);
    expect(released.stderr).toContain("── wannabe gradle built");
    expect(released.stderr).not.toContain("── wannabe app built");
  });

  test("released runs app built, not gradle built, once there is a build.yaml", () => {
    const { project, env } = gradle({ ".wannabe/build.yaml": "kind: Build\nspec:\n  built:\n    - [true]\n" });
    const released = wannabe(project, ["released", "--to", "test"], "wannabe", env);
    expect(released.code).toBe(0);
    expect(released.stderr).toContain("── wannabe app built");
    expect(released.stderr).not.toContain("gradle built");
  });
});
