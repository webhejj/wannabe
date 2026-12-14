import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { git, scratch, wannabe, write } from "./helpers.ts";

const COMPOSE = "services:\n  app:\n    image: registry.example.com/app:1\n";
const DEPLOYMENT = "kind: Deployment\nspec:\n  dir: stacks/app\n  files: [compose.yml]\n  service: app\n  remoteDir: /srv/app\n  readiness: http://x\n";

/** A fake rsync logging its arguments, one call per line. */
const FAKE_RSYNC = `#!/bin/sh\necho "$@" >> "$FAKE_RSYNC_LOG"\n`;

/** An app that answers on /ready. */
const FAKE_APP = `
const [port] = process.argv.slice(2);
console.log("INFO started");
Bun.serve({ port: Number(port), fetch: () => new Response("UP") });
`;

function freePort(): number {
  const server = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = server.port!;
  server.stop(true);
  return port;
}

setDefaultTimeout(30_000);

const running: string[] = [];
afterEach(() => {
  for (const project of running.splice(0)) wannabe(project, ["app", "stopped", "--to", "dev"]);
});

/**
 * An application beside an infra repository with an upstream. The infra repository keeps the app's test context in
 * stacks/app/.wannabe/, beside its compose file; the app links to it from .wannabe/include/infra and keeps local.
 */
function setup(included: Record<string, string> = {}, own: Record<string, string> = {}) {
  const root = scratch();
  const seed = join(root, "seed");
  write(seed, {
    "stacks/app/compose.yml": COMPOSE,
    "stacks/app/.wannabe/test/context.yaml": "kind: Context\nspec:\n  endpoints:\n    host: deploy@test-host\n",
    "stacks/app/.wannabe/test/deployment.yaml": DEPLOYMENT,
    ...Object.fromEntries(Object.entries(included).map(([path, content]) => [`stacks/app/.wannabe/${path}`, content])),
  });
  git(seed, "init", "-q", "-b", "main");
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "seed");
  git(root, "clone", "-q", "--bare", seed, "origin.git");
  git(root, "clone", "-q", join(root, "origin.git"), "infra");

  const project = join(root, "app");
  write(project, { ".wannabe/local/context.yaml": "kind: Context\nspec:\n  endpoints:\n    app: http://localhost:1\n", ...own });
  write(project, { ".wannabe/include/.keep": "" });
  symlinkSync("../../../infra/stacks/app/.wannabe", join(project, ".wannabe/include/infra"));

  const bin = join(root, "bin");
  write(bin, { rsync: FAKE_RSYNC });
  const log = join(root, "rsync.log");
  const env = { PATH: `${bin}:${process.env.PATH}`, FAKE_RSYNC_LOG: log };
  return { root, project, infra: join(root, "infra"), env, log };
}

describe("includes", () => {
  test("helped lists an included folder's contexts with where they come from", () => {
    const { project } = setup();
    const out = wannabe(project, ["helped"]).stdout;
    expect(out).toContain("Contexts: local test (include/infra)");
  });

  test("an included folder's files read as the project's own", () => {
    const { project } = setup();
    const run = wannabe(project, ["self", "get", "test/deployment", "spec.remoteDir"]);
    expect(run.stdout.trim()).toBe("/srv/app");
  });

  test("a relative spec.dir resolves from the infra repository's root", () => {
    const { project, infra } = setup();
    expect(wannabe(project, ["deployment", "pinned", "--to", "test", "--tag", "2"]).code).toBe(0);
    expect(readFileSync(join(infra, "stacks/app/compose.yml"), "utf8")).toContain("app:2");
  });

  test("synced copies the stack without its .wannabe/", () => {
    const { project, infra, env, log } = setup();
    const run = wannabe(project, ["deployment", "synced", "--to", "test"], "wannabe", env);
    expect(run.code).toBe(0);
    const line = readFileSync(log, "utf8").trim();
    expect(line).toContain("--exclude=.wannabe/");
    expect(line).toContain(`${join(realpathSync(infra), "stacks/app")}/ deploy@test-host:/srv/app/`);
  });

  test("a context with files in the project and an included folder stops, naming both", () => {
    const { project } = setup({}, { ".wannabe/test/context.yaml": "kind: Context\nspec: {}\n" });
    const run = wannabe(project, ["deployment", "pinned", "--to", "test", "--tag", "2"]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("context 'test' has files in two places");
    expect(run.stderr).toContain("include/infra");
  });

  test("a context folder holding only .state/ is not a second place", () => {
    const { project } = setup({}, { ".wannabe/test/.state/.gitignore": "*\n" });
    expect(wannabe(project, ["self", "get", "test/deployment", "spec.remoteDir"]).stdout.trim()).toBe("/srv/app");
  });

  test("a file outside a context in two places stops, naming both", () => {
    const docker = "kind: DockerImage\nspec:\n  image: app\n  dockerfile: Dockerfile\n";
    const { project } = setup({ "docker.yaml": docker }, { ".wannabe/docker.yaml": docker });
    const run = wannabe(project, ["self", "get", "docker", "spec.image"]);
    expect(run.code).not.toBe(0);
    expect(run.stderr).toContain("docker.yaml is in two places");
  });

  test("secrets.yaml copies are added together; metadata.name is the project's", () => {
    const { project } = setup(
      { "secrets.yaml": "kind: Secrets\nmetadata:\n  name: infra\nspec:\n  test-token: {}\n" },
      { ".wannabe/secrets.yaml": "kind: Secrets\nmetadata:\n  name: my-app\nspec:\n  oidc: {}\n" },
    );
    const run = wannabe(project, ["secret", "checked"], "wannabe", { WANNABE_SECRET_OIDC: "x", WANNABE_SECRET_TEST_TOKEN: "y" });
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("oidc\t");
    expect(run.stdout).toContain("test-token\t");
    expect(wannabe(project, ["self", "get", "secrets", "metadata.name"]).stdout.trim()).toBe("my-app");
  });

  test("a secret declared twice is an error", () => {
    const { project } = setup(
      { "secrets.yaml": "kind: Secrets\nspec:\n  oidc: {}\n" },
      { ".wannabe/secrets.yaml": "kind: Secrets\nspec:\n  oidc: {}\n" },
    );
    const run = wannabe(project, ["secret", "checked"]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("secret 'oidc' is declared in two places");
  });

  test("a broken link stops only what needs it, and says so", () => {
    const { project } = setup();
    symlinkSync("../../../nowhere/.wannabe", join(project, ".wannabe/include/gone"));
    const help = wannabe(project, ["helped"]).stdout;
    expect(help).toContain("include/gone");
    expect(help).toContain("nowhere/.wannabe");
    expect(wannabe(project, ["self", "get", "local/context", "spec.endpoints.app"]).stdout.trim()).toBe("http://localhost:1");
    const missing = wannabe(project, ["deployment", "synced", "--to", "prod"]);
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain("include/gone");
  });

  test("includes do not nest", () => {
    const { project, root } = setup();
    write(root, { "deep/.wannabe/deep/context.yaml": "kind: Context\nspec: {}\n" });
    symlinkSync(join(root, "deep/.wannabe"), join(root, "infra/stacks/app/.wannabe/include"));
    expect(wannabe(project, ["helped"]).stdout).not.toContain("deep");
    expect(wannabe(project, ["deployment", "synced", "--to", "deep"]).code).toBe(2);
  });

  test("an app run from an included folder keeps its state in the project", () => {
    const port = freePort();
    const { project, infra } = setup({
      "dev/context.yaml": "kind: Context\nspec: {}\n",
      "dev/app.yaml":
        `kind: Application\nspec:\n  command: [${JSON.stringify(process.execPath)}, fake.ts, "${port}"]\n` +
        `  readiness: http://localhost:${port}/ready\n  startTimeoutSeconds: 20\n`,
    });
    write(project, { "fake.ts": FAKE_APP });
    running.push(project);
    const run = wannabe(project, ["app", "running", "--to", "dev"]);
    expect(run.code).toBe(0);
    expect(existsSync(join(project, ".wannabe/dev/.state/app.pid"))).toBe(true);
    expect(existsSync(join(infra, "stacks/app/.wannabe/dev/.state"))).toBe(false);
  });
});

describe("synced without includes", () => {
  test("never copies a .wannabe/ in the deployment's directory", () => {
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
      ".wannabe/test/context.yaml": "kind: Context\nspec:\n  endpoints:\n    host: deploy@h\n",
      ".wannabe/test/deployment.yaml": DEPLOYMENT.replace("dir: stacks/app", "dir: ../infra/test/app"),
    });
    write(root, { "bin/rsync": FAKE_RSYNC });
    const log = join(root, "rsync.log");
    expect(wannabe(project, ["deployment", "synced", "--to", "test"], "wannabe", { PATH: `${root}/bin:${process.env.PATH}`, FAKE_RSYNC_LOG: log }).code).toBe(0);
    expect(readFileSync(log, "utf8")).toContain("--exclude=.wannabe/");
  });
});
