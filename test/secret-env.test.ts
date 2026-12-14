import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, wannabe, write } from "./helpers.ts";

/** An app that writes the variables it was given to env.json, then answers on /ready. */
const FAKE = `
const [port] = process.argv.slice(2);
const pick = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("APP_")));
await Bun.write("env.json", JSON.stringify(pick));
console.log("INFO started");
Bun.serve({ port: Number(port), fetch: () => new Response("UP") });
`;

const SECRETS = `kind: Secrets
metadata:
  name: env-app
spec:
  oidc-client-secret:
    description: The OAuth client's secret
  session-key: {}
  from-command:
    command: [sh, -c, "echo value-from-command"]
`;

function freePort(): number {
  const server = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = server.port!;
  server.stop(true);
  return port;
}

// Starting an app takes seconds, and a reload that restarts nothing waits 10 of them.
setDefaultTimeout(30_000);

const projects: string[] = [];
afterEach(() => {
  for (const project of projects.splice(0)) wannabe(project, ["app", "stopped", "--to", "local"]);
});

/** A project whose local app gets `env`, with a private secret store holding `stored`. */
function setup(env: string, stored: Record<string, string> = {}, extra = "") {
  const port = freePort();
  const project = scratch({
    "fake.ts": FAKE,
    ".wannabe/secrets.yaml": SECRETS,
    ".wannabe/local/context.yaml": "kind: Context\nspec: {}\n",
    ".wannabe/local/app.yaml":
      `kind: Application\nspec:\n  command: [${JSON.stringify(process.execPath)}, fake.ts, "${port}"]\n` +
      `  readiness: http://localhost:${port}/ready\n  startTimeoutSeconds: 20\n${extra}  env:\n${env}`,
  });
  projects.push(project);
  const store = scratch(Object.fromEntries(Object.entries(stored).map(([name, value]) => [`wannabe_env-app.${name}`, value])));
  const run = (args: string[], more: Record<string, string> = {}) =>
    wannabe(project, args, "wannabe", { WANNABE_SECRET_STORE: store, ...more });
  const seen = () => (existsSync(join(project, "env.json")) ? JSON.parse(readFileSync(join(project, "env.json"), "utf8")) : undefined);
  return { project, store, run, seen };
}

const ENV = `    APP_OIDC: { secret: oidc-client-secret }
    APP_SESSION: { secret: session-key }
    APP_FROM_COMMAND: { secret: from-command }
    APP_MODE: development
`;

describe("spec.env in app.yaml", () => {
  test("app running gives the app its variables, secrets filled in from every source, and prints no value", () => {
    const { run, seen, project } = setup(ENV, { "oidc-client-secret": "value-from-store" });
    const result = run(["app", "running", "--to", "local"], { WANNABE_SECRET_SESSION_KEY: "value-from-environment" });
    expect(result.code).toBe(0);
    expect(seen()).toEqual({
      APP_OIDC: "value-from-store",
      APP_SESSION: "value-from-environment",
      APP_FROM_COMMAND: "value-from-command",
      APP_MODE: "development",
    });
    const log = readFileSync(join(project, ".wannabe/local/.state/app.log"), "utf8");
    for (const value of ["value-from-store", "value-from-environment", "value-from-command"]) {
      expect(result.stdout + result.stderr + log).not.toContain(value);
    }
  });

  test("a missing secret stops it before anything starts, naming the secret and the fix", () => {
    const { run, seen } = setup(ENV, {});
    const result = run(["app", "running", "--to", "local"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("oidc-client-secret");
    expect(result.stderr).toContain("wannabe secret stored oidc-client-secret");
    expect(seen()).toBeUndefined();
  });

  test("a secret secrets.yaml does not declare stops it too", () => {
    const { run, seen } = setup("    APP_X: { secret: not-declared }\n");
    const result = run(["app", "running", "--to", "local"], { WANNABE_SECRET_NOT_DECLARED: "x" });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("not-declared");
    expect(result.stderr).toContain("secrets.yaml");
    expect(seen()).toBeUndefined();
  });

  test("an entry that is neither a string nor { secret } is refused", () => {
    const { run } = setup("    APP_X: { value: 3 }\n");
    const result = run(["app", "running", "--to", "local"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("APP_X");
  });

  test("a dry run lists each variable and where its value would come from, never a value", () => {
    const { run, seen } = setup(ENV, { "oidc-client-secret": "value-from-store" });
    const result = run(["app", "running", "--to", "local", "--dry-run"], { WANNABE_SECRET_SESSION_KEY: "value-from-environment" });
    expect(result.code).toBe(0);
    const out = result.stdout + result.stderr;
    expect(out).toMatch(/APP_OIDC.*oidc-client-secret.*secret store/);
    expect(out).toMatch(/APP_SESSION.*session-key.*WANNABE_SECRET_SESSION_KEY/);
    expect(out).toMatch(/APP_FROM_COMMAND.*from-command.*command/);
    expect(out).toContain("APP_MODE");
    for (const value of ["value-from-store", "value-from-environment", "value-from-command"]) expect(out).not.toContain(value);
    expect(seen()).toBeUndefined();
  });

  test("a dry run with a missing secret says so, and fails", () => {
    const { run } = setup(ENV, {});
    const result = run(["app", "running", "--to", "local", "--dry-run"], { WANNABE_SECRET_SESSION_KEY: "x" });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("oidc-client-secret");
  });

  test("app reloaded, by stopping and starting, gives the app the current values", () => {
    const { run, seen, store } = setup(ENV, { "oidc-client-secret": "first", "session-key": "s" });
    expect(run(["app", "running", "--to", "local"]).code).toBe(0);
    expect(seen().APP_OIDC).toBe("first");
    writeFileSync(join(store, "wannabe_env-app.oidc-client-secret"), "second");
    expect(run(["app", "reloaded", "--to", "local"]).code).toBe(0);
    expect(seen().APP_OIDC).toBe("second");
  });

  test("the reloadCommand does not get the variables", () => {
    const reload = `  reloadCommand: [sh, -c, "env | grep -c '^APP_' > reload-env.txt; true"]\n`;
    const { run, project } = setup(ENV, { "oidc-client-secret": "o", "session-key": "s" }, reload);
    expect(run(["app", "running", "--to", "local"]).code).toBe(0);
    run(["app", "reloaded", "--to", "local"]);
    expect(readFileSync(join(project, "reload-env.txt"), "utf8").trim()).toBe("0");
  });
});

describe("secret checked names who uses each secret", () => {
  test("the spec.env entries of every context, and docker.yaml's registry sign-in", () => {
    const { run, project } = setup(ENV, { "oidc-client-secret": "o", "session-key": "s" });
    write(project, {
      ".wannabe/test/context.yaml": "kind: Context\nspec: {}\n",
      ".wannabe/test/app.yaml": "kind: Application\nspec:\n  command: [x]\n  readiness: http://x\n  env:\n    APP_OTHER: { secret: session-key }\n",
      ".wannabe/docker.yaml":
        "kind: DockerImage\nspec:\n  image: r.example.com/app\n  dockerfile: Dockerfile\n  registry:\n    host: r.example.com\n    usernameSecret: from-command\n    passwordSecret: session-key\n",
    });
    const result = run(["secret", "checked"]);
    expect(result.code).toBe(0);
    const line = (name: string) => result.stdout.split("\n").find((l) => l.startsWith(`${name}\t`)) ?? "";
    expect(line("oidc-client-secret")).toContain("local/app.yaml APP_OIDC");
    expect(line("session-key")).toContain("local/app.yaml APP_SESSION");
    expect(line("session-key")).toContain("test/app.yaml APP_OTHER");
    expect(line("session-key")).toContain("docker.yaml registry");
    expect(line("from-command")).toContain("docker.yaml registry");
  });

  test("an env entry naming an undeclared secret is reported, and fails the check", () => {
    const { run } = setup("    APP_X: { secret: not-declared }\n");
    const result = run(["secret", "checked"], { WANNABE_SECRET_SESSION_KEY: "s", WANNABE_SECRET_OIDC_CLIENT_SECRET: "o" });
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).toMatch(/not-declared.*not declared|APP_X.*not-declared/);
  });
});
