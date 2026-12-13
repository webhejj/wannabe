import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const BIN = join(import.meta.dir, "..", "bin");

/** A scratch directory, with files written into it from a map of relative path to content. */
export function scratch(files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "wannabe-test-"));
  write(root, files);
  return root;
}

export function write(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
    if (content.startsWith("#!")) chmodSync(full, 0o755);
  }
}

export interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs one of the three commands from a directory, with a clean wannabe environment plus any `extra` variables. */
export function wannabe(cwd: string, args: string[], name = "wannabe", extra: Record<string, string> = {}, stdin = ""): Run {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("WANNABE_")) delete env[key];
  Object.assign(env, extra);
  const result = Bun.spawnSync([join(BIN, name), ...args], { cwd, env, stdin: Buffer.from(stdin), stdout: "pipe", stderr: "pipe" });
  return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

/** Runs git, failing the test on an error. */
export function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.toString().trim();
}

export const plugin = (usage: string, body: string) => `#!/bin/sh\n# wannabe: ${usage}\n#\n# Details.\n${body}\n`;

/**
 * A docker command that logs its arguments. `imagetools inspect` fails when FAKE_DOCKER_UNPUSHED is set, and
 * `image inspect` when FAKE_DOCKER_MISSING is.
 */
export const FAKE_DOCKER = `#!/bin/sh
echo "$@" >> "$FAKE_DOCKER_LOG"
if [ "$2" = imagetools ] && [ -n "$FAKE_DOCKER_UNPUSHED" ]; then echo "not found" >&2; exit 1; fi
if [ "$1" = image ] && [ "$2" = inspect ] && [ -n "$FAKE_DOCKER_MISSING" ]; then echo "no such image" >&2; exit 1; fi
exit 0
`;

const RELEASE_COMPOSE = "services:\n  app:\n    image: registry.example.com/app:1\n";

/**
 * A committed project with `files` (docker.yaml building docker/Dockerfile by default), beside an infra repository
 * with an upstream, and a fake docker on the PATH logging to `log`. dist/ and *.ignored are ignored by git.
 */
export function releaseProject(files: Record<string, string> = {}) {
  const root = scratch();
  const seed = join(root, "seed");
  write(seed, { "test/app/compose.yml": RELEASE_COMPOSE });
  git(seed, "init", "-q", "-b", "main");
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "seed");
  git(root, "clone", "-q", "--bare", seed, "origin.git");
  git(root, "clone", "-q", join(root, "origin.git"), "infra");

  const project = join(root, "app");
  write(project, {
    ".gitignore": "dist/\n*.ignored\n",
    "docker/Dockerfile": "FROM scratch\n",
    "src/main.txt": "v1\n",
    ".wannabe/docker.yaml": "kind: DockerImage\nspec:\n  dockerfile: docker/Dockerfile\n  image: registry.example.com/app\n",
    ".wannabe/test/context.yaml": "kind: Context\nspec:\n  endpoints: {}\n",
    ".wannabe/test/deployment.yaml":
      "kind: Deployment\nspec:\n  dir: ../infra/test/app\n  files: [compose.yml]\n  service: app\n  remoteDir: /x\n  readiness: http://x\n",
    ...files,
  });
  git(project, "init", "-q", "-b", "main");
  git(project, "add", ".");
  git(project, "commit", "-q", "-m", "app");

  const bin = join(root, "bin");
  write(bin, { docker: FAKE_DOCKER });
  const log = join(root, "docker.log");
  const env = { PATH: `${bin}:${process.env.PATH}`, FAKE_DOCKER_LOG: log };
  return { root, project, infra: join(root, "infra"), env, log };
}

/** The lines a fake docker logged, empty when it never ran. */
export const logged = (log: string): string[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);

/** A JSON file of the project's .wannabe/.state/. */
export const state = (project: string, name: string) => JSON.parse(readFileSync(join(project, ".wannabe/.state", name), "utf8"));

/** Writes a JSON file into the project's .wannabe/.state/, ignored by git as wannabe's own records are. */
export function writeState(project: string, name: string, value: unknown): void {
  write(project, { ".wannabe/.state/.gitignore": "*\n", [`.wannabe/.state/${name}`]: JSON.stringify(value) });
}
