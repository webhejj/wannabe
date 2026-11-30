import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { git, scratch, wannabe, write } from "./helpers.ts";

const COMPOSE = "services:\n  app:\n    image: registry.example.com/app:1\n";

/** A docker command that logs its arguments; `imagetools inspect` fails when FAKE_DOCKER_UNPUSHED is set. */
const DOCKER = `#!/bin/sh
echo "$@" >> "$FAKE_DOCKER_LOG"
if [ "$2" = imagetools ] && [ -n "$FAKE_DOCKER_UNPUSHED" ]; then echo "not found" >&2; exit 1; fi
exit 0
`;

/** A committed project building from a Dockerfile, beside an infra repository with an upstream. */
function setup(docker = "kind: DockerImage\nspec:\n  dockerfile: docker/Dockerfile\n  image: registry.example.com/app\n") {
  const root = scratch();
  const seed = join(root, "seed");
  write(seed, { "test/app/compose.yml": COMPOSE });
  git(seed, "init", "-q", "-b", "main");
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "seed");
  git(root, "clone", "-q", "--bare", seed, "origin.git");
  git(root, "clone", "-q", join(root, "origin.git"), "infra");

  const project = join(root, "app");
  write(project, {
    "docker/Dockerfile": "FROM scratch\n",
    ".wannabe/docker.yaml": docker,
    ".wannabe/test/context.yaml": "kind: Context\nspec:\n  endpoints: {}\n",
    ".wannabe/test/deployment.yaml":
      "kind: Deployment\nspec:\n  dir: ../infra/test/app\n  files: [compose.yml]\n  service: app\n  remoteDir: /x\n  readiness: http://x\n",
  });
  git(project, "init", "-q", "-b", "main");
  git(project, "add", ".");
  git(project, "commit", "-q", "-m", "app");

  const bin = join(root, "bin");
  write(bin, { docker: DOCKER });
  const log = join(root, "docker.log");
  const env = { PATH: `${bin}:${process.env.PATH}`, FAKE_DOCKER_LOG: log };
  return { project, infra: join(root, "infra"), env, log };
}

describe("docker pushed from a Dockerfile", () => {
  test("builds and pushes with a timestamp tag, and pinned pins it", () => {
    const { project, infra, env, log } = setup(
      "kind: DockerImage\nspec:\n  dockerfile: docker/Dockerfile\n  image: registry.example.com/app\n" +
        "  platform: linux/amd64\n  buildArgs:\n    INSTALL_AZURE: \"true\"\n",
    );
    const pushed = wannabe(project, ["docker", "pushed"], "wannabe", env);
    expect(pushed.code).toBe(0);
    const tag = pushed.stdout.trim();
    expect(tag).toMatch(/^\d{8}_\d{6}$/);

    const [build, inspect] = readFileSync(log, "utf8").trim().split("\n");
    const revision = git(project, "rev-parse", "HEAD");
    expect(build).toStartWith(`buildx build --file docker/Dockerfile --tag registry.example.com/app:${tag}`);
    expect(build).toContain(`--label org.opencontainers.image.revision=${revision}`);
    expect(build).toContain("--platform linux/amd64 --build-arg INSTALL_AZURE=true --push .");
    expect(inspect).toBe(`buildx imagetools inspect registry.example.com/app:${tag}`);

    expect(wannabe(project, ["deployment", "pinned", "--to", "test"], "wannabe", env).code).toBe(0);
    expect(readFileSync(join(infra, "test/app/compose.yml"), "utf8")).toContain(`app:${tag}`);
  });

  test("fails, and records nothing, when the registry does not have the image", () => {
    const { project, env } = setup();
    const pushed = wannabe(project, ["docker", "pushed"], "wannabe", { ...env, FAKE_DOCKER_UNPUSHED: "1" });
    expect(pushed.code).toBe(1);
    expect(pushed.stderr).toContain("the build did not push registry.example.com/app:");
    expect(existsSync(join(project, ".wannabe/.state/image.json"))).toBe(false);
  });

  test("a dry run builds nothing and records nothing", () => {
    const { project, env, log } = setup();
    const dry = wannabe(project, ["docker", "pushed", "--dry-run"], "wannabe", env);
    expect(dry.code).toBe(0);
    expect(dry.stderr).toContain("dry run: docker buildx build --file docker/Dockerfile");
    expect(existsSync(log)).toBe(false);
    expect(existsSync(join(project, ".wannabe/.state/image.json"))).toBe(false);
  });

  test("refuses a tagged spec.image, and both build kinds at once", () => {
    const tagged = setup("kind: DockerImage\nspec:\n  dockerfile: docker/Dockerfile\n  image: registry.example.com/app:latest\n");
    const refused = wannabe(tagged.project, ["docker", "pushed"], "wannabe", tagged.env);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("give it without a tag");

    const both = setup("kind: DockerImage\nspec:\n  dockerfile: docker/Dockerfile\n  image: registry.example.com/app\n  pushTasks: [jib]\n");
    const run = wannabe(both.project, ["docker", "pushed"], "wannabe", both.env);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("not both");
  });

  test("released skips gradle built without .wannabe/gradle.yaml", () => {
    const { project, infra, env } = setup();
    const released = wannabe(project, ["released", "--to", "test"], "wannabe", env);
    expect(released.code).toBe(0);
    expect(released.stderr).toContain("skipping gradle built");
    expect(readFileSync(join(infra, "test/app/compose.yml"), "utf8")).toContain(`app:${released.stdout.trim()}`);
  });

  test("the newer of the Jib and the Dockerfile record is the last build", () => {
    const { project, infra, env } = setup();
    write(project, { ".wannabe/.state/image.json": JSON.stringify({ image: "registry.example.com/app:old", imagePushed: true }) });
    Bun.sleepSync(20);
    write(project, { "build/jib-image.json": JSON.stringify({ image: "registry.example.com/app:new", imagePushed: true }) });
    expect(wannabe(project, ["deployment", "pinned", "--to", "test"], "wannabe", env).code).toBe(0);
    expect(readFileSync(join(infra, "test/app/compose.yml"), "utf8")).toContain("app:new");
  });
});
