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

  test("released builds, pushes the local build, and pins it, skipping app built without .wannabe/build.yaml", () => {
    const { project, infra, env, log } = setup();
    const released = wannabe(project, ["released", "--to", "test"], "wannabe", env);
    expect(released.code).toBe(0);
    expect(released.stderr).toContain("skipped: wannabe app built");
    expect(released.stderr).not.toContain("gradle built");
    const tag = released.stdout.trim().split("\n").at(-1)!;
    const lines = readFileSync(log, "utf8").trim().split("\n");
    expect(lines[0]).toEndWith("--load .");
    expect(lines).toContain(`push registry.example.com/app:${tag}`);
    expect(lines.some((line) => line.includes("--push"))).toBe(false);
    expect(readFileSync(join(infra, "test/app/compose.yml"), "utf8")).toContain(`app:${tag}`);
    expect(JSON.parse(readFileSync(join(project, ".wannabe/.state/image.json"), "utf8")).pushed).toBe(true);
  });
});

describe("docker built", () => {
  test("loads the image into Docker and records it as not pushed, with its commit and platform", () => {
    const { project, env, log } = setup(
      "kind: DockerImage\nspec:\n  dockerfile: docker/Dockerfile\n  image: registry.example.com/app\n  platform: linux/amd64\n",
    );
    const built = wannabe(project, ["docker", "built"], "wannabe", env);
    expect(built.code).toBe(0);
    const tag = built.stdout.trim();
    const [build, inspect] = readFileSync(log, "utf8").trim().split("\n");
    expect(build).toEndWith("--platform linux/amd64 --load .");
    expect(inspect).toBe(`image inspect registry.example.com/app:${tag}`);
    expect(JSON.parse(readFileSync(join(project, ".wannabe/.state/image.json"), "utf8"))).toEqual({
      image: `registry.example.com/app:${tag}`,
      pushed: false,
      revision: git(project, "rev-parse", "HEAD"),
      dirty: false,
      platform: "linux/amd64",
    });
  });

  test("a Jib project with only spec.pushTasks has no local build: answers 3", () => {
    const { project, env } = setup("kind: DockerImage\nspec:\n  pushTasks: [jib]\n");
    const built = wannabe(project, ["docker", "built"], "wannabe", env);
    expect(built.code).toBe(3);
  });

  test("docker pushed builds again when the local build is of another commit", () => {
    const { project, env, log } = setup();
    expect(wannabe(project, ["docker", "built"], "wannabe", env).code).toBe(0);
    write(project, { "docker/Dockerfile": "FROM scratch\nLABEL x=y\n" });
    git(project, "commit", "-q", "-am", "change");
    const pushed = wannabe(project, ["docker", "pushed"], "wannabe", env);
    expect(pushed.code).toBe(0);
    expect(pushed.stderr).toContain("is not of the current commit");
    expect(readFileSync(log, "utf8").trim().split("\n").at(-2)).toEndWith("--push .");
  });
});

describe("the last build", () => {
  test("wannabe's record wins over Jib's, which stands in when there is no record", () => {
    const { project, infra, env } = setup();
    write(project, { "build/jib-image.json": JSON.stringify({ image: "registry.example.com/app:jib", imagePushed: true }) });
    expect(wannabe(project, ["deployment", "pinned", "--to", "test"], "wannabe", env).code).toBe(0);
    expect(readFileSync(join(infra, "test/app/compose.yml"), "utf8")).toContain("app:jib");

    write(project, { ".wannabe/.state/image.json": JSON.stringify({ image: "registry.example.com/app:ours", pushed: true }) });
    expect(wannabe(project, ["deployment", "pinned", "--to", "test"], "wannabe", env).code).toBe(0);
    expect(readFileSync(join(infra, "test/app/compose.yml"), "utf8")).toContain("app:ours");
  });

  test("pinned refuses a build the registry lacks, unless the image is never pushed", () => {
    const { project, infra, env } = setup();
    write(project, { ".wannabe/.state/image.json": JSON.stringify({ image: "registry.example.com/app:local", pushed: false }) });
    const refused = wannabe(project, ["deployment", "pinned", "--to", "test"], "wannabe", env);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("is not in the registry yet");

    const docker = readFileSync(join(project, ".wannabe/docker.yaml"), "utf8");
    write(project, { ".wannabe/docker.yaml": docker + "  push: false\n" });
    expect(wannabe(project, ["deployment", "pinned", "--to", "test"], "wannabe", env).code).toBe(0);
    expect(readFileSync(join(infra, "test/app/compose.yml"), "utf8")).toContain("app:local");
  });
});

describe("the registry", () => {
  test("docker pushed refuses an image whose registry is not the one spec.registry signs in to", () => {
    const { project, env, log } = setup(
      "kind: DockerImage\nspec:\n  dockerfile: docker/Dockerfile\n  image: ghcr.io/me/app\n" +
        "  registry:\n    host: registry.example.com\n    usernameSecret: u\n    passwordSecret: p\n",
    );
    const pushed = wannabe(project, ["docker", "pushed"], "wannabe", env);
    expect(pushed.code).toBe(1);
    expect(pushed.stderr).toContain("ghcr.io/me/app goes to ghcr.io, but spec.registry.host in .wannabe/docker.yaml signs in to registry.example.com");
    expect(existsSync(log)).toBe(false);
  });
});

describe("an image that is never pushed (spec.push: false)", () => {
  function noRegistry() {
    const s = setup("kind: DockerImage\nspec:\n  dockerfile: docker/Dockerfile\n  image: my-app\n  push: false\n");
    write(s.infra, { "test/app/compose.yml": "services:\n  app:\n    image: my-app:1\n" });
    git(s.infra, "commit", "-q", "-am", "my-app");
    git(s.infra, "push", "-q");
    write(s.project, { ".wannabe/test/context.yaml": "kind: Context\nspec:\n  endpoints:\n    host: deploy@test-host\n" });
    git(s.project, "commit", "-q", "-am", "host");
    return s;
  }

  test("docker pushed answers 3", () => {
    const { project, env } = noRegistry();
    const pushed = wannabe(project, ["docker", "pushed"], "wannabe", env);
    expect(pushed.code).toBe(3);
    expect(pushed.stderr).toContain("spec.push is false");
  });

  test("released builds and pins, and pushes nothing", () => {
    const { project, infra, env, log } = noRegistry();
    const released = wannabe(project, ["released", "--to", "test"], "wannabe", env);
    expect(released.code).toBe(0);
    expect(released.stderr).toContain("skipped: wannabe docker pushed");
    const tag = released.stdout.trim().split("\n").at(-1)!;
    expect(readFileSync(log, "utf8")).not.toContain("push");
    expect(readFileSync(join(infra, "test/app/compose.yml"), "utf8")).toContain(`my-app:${tag}`);
  });

  test("pulled copies the pinned image over ssh", () => {
    const { project, env } = noRegistry();
    const pulled = wannabe(project, ["deployment", "pulled", "--to", "test", "--dry-run"], "wannabe", env);
    expect(pulled.code).toBe(0);
    expect(pulled.stderr).toContain("docker save 'my-app:1' | gzip | ssh 'deploy@test-host' 'gunzip | docker load'");
  });

  test("pulled for an image in a registry still runs docker compose pull", () => {
    const { project, env } = noRegistry();
    const docker = readFileSync(join(project, ".wannabe/docker.yaml"), "utf8");
    write(project, { ".wannabe/docker.yaml": docker.replace("push: false", "push: true") });
    const pulled = wannabe(project, ["deployment", "pulled", "--to", "test", "--dry-run"], "wannabe", env);
    expect(pulled.stderr).toContain("docker compose pull 'app'");
  });

  test("refuses a spec.push that is not true or false", () => {
    const { project, env } = noRegistry();
    const docker = readFileSync(join(project, ".wannabe/docker.yaml"), "utf8");
    write(project, { ".wannabe/docker.yaml": docker.replace("push: false", "push: never") });
    const pushed = wannabe(project, ["docker", "pushed"], "wannabe", env);
    expect(pushed.code).toBe(1);
    expect(pushed.stderr).toContain("true or false");
  });
});
