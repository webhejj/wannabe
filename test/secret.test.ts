import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { git, scratch, wannabe } from "./helpers.ts";

const SECRETS = `kind: Secrets
spec:
  acr-token:
    description: Registry token, from the Azure portal
  from-command:
    command: [sh, -c, "echo fetched"]
  broken-command:
    command: [sh, -c, "exit 3"]
`;

/** A project with declared secrets and a private store, so nothing touches the real one. */
function setup() {
  const project = scratch({ ".wannabe/secrets.yaml": SECRETS, ".wannabe/test/context.yaml": "kind: Context\nspec: {}\n" });
  const store = scratch();
  const run = (args: string[], extra: Record<string, string> = {}, stdin = "") =>
    wannabe(project, args, "wannabe", { WANNABE_SECRET_STORE: store, ...extra }, stdin);
  return { project, store, run };
}

describe("secret stored / checked / forgotten", () => {
  test("a piped value is stored, found, and never printed", () => {
    const { run } = setup();
    const stored = run(["secret", "stored", "acr-token"], {}, "s3cret-value\n");
    expect(stored.code).toBe(0);
    expect(stored.stderr).toContain("stored 'acr-token'");

    const checked = run(["secret", "checked"]);
    expect(checked.stdout).toContain("acr-token\tin the secret store");
    expect(checked.stdout + checked.stderr).not.toContain("s3cret-value");
  });

  test("storing again replaces the value; forgetting removes it, and forgetting twice is fine", () => {
    const { run } = setup();
    run(["secret", "stored", "acr-token"], {}, "one");
    run(["secret", "stored", "acr-token"], {}, "two");
    expect(run(["secret", "forgotten", "acr-token"]).stderr).toContain("forgot 'acr-token'");
    expect(run(["secret", "forgotten", "acr-token"]).code).toBe(0);
    expect(run(["secret", "checked"]).stdout).toContain("acr-token\tMISSING");
  });

  test("an empty value stores nothing", () => {
    const { run } = setup();
    const empty = run(["secret", "stored", "acr-token"], {}, "\n");
    expect(empty.code).toBe(1);
    expect(empty.stderr).toContain("nothing stored");
  });

  test("checked reports where each secret comes from, and exits 1 for a missing one", () => {
    const { run } = setup();
    const checked = run(["secret", "checked"], { WANNABE_SECRET_ACR_TOKEN: "from-ci" });
    expect(checked.code).toBe(1);
    expect(checked.stdout).toContain("acr-token\tfrom WANNABE_SECRET_ACR_TOKEN");
    expect(checked.stdout).toContain("from-command\tfrom its command");
    expect(checked.stdout).toContain("broken-command\tMISSING: its command failed (exit 3)");
    expect(checked.stdout).not.toContain("from-ci");
  });

  test("the environment wins over the store, and the store says so", () => {
    const { run } = setup();
    const stored = run(["secret", "stored", "acr-token"], { WANNABE_SECRET_ACR_TOKEN: "ci" }, "local");
    expect(stored.stderr).toContain("WANNABE_SECRET_ACR_TOKEN takes precedence");
  });

  test("a project with no declared secrets is not possible for checked", () => {
    const project = scratch({ ".wannabe/test/context.yaml": "kind: Context\nspec: {}\n" });
    expect(wannabe(project, ["secret", "checked"]).code).toBe(3);
  });

  test("a dry run stores nothing", () => {
    const { run } = setup();
    expect(run(["secret", "stored", "acr-token", "--dry-run"], {}, "x").stderr).toContain("dry run");
    expect(run(["secret", "checked"]).stdout).toContain("acr-token\tMISSING");
  });
});

describe("docker pushed with spec.registry", () => {
  const DOCKER = `kind: DockerImage
spec:
  pushTasks: [jib]
  registry:
    host: registry.example.com
    usernameSecret: reg-user
    passwordSecret: reg-pass
`;
  // A stand-in for gradlew: keeps what Jib would read, and reports the image as pushed.
  const GRADLEW = `#!/bin/sh
cp "$DOCKER_CONFIG/config.json" "$PWD/seen.json"
echo "$DOCKER_CONFIG" > "$PWD/seen.dir"
mkdir -p build
echo '{"image":"registry.example.com/app:7","imagePushed":true}' > build/jib-image.json
`;
  const project = () => scratch({ ".wannabe/docker.yaml": DOCKER, gradlew: GRADLEW });

  test("signs in from a scratch Docker config, keeps the user's own, and removes it afterwards", () => {
    const dir = project();
    const own = scratch({
      "config.json": JSON.stringify({ credsStore: "other", credHelpers: { "registry.example.com": "stale", "x.io": "keep" } }),
    });
    const run = wannabe(dir, ["docker", "pushed"], "wannabe", {
      DOCKER_CONFIG: own,
      WANNABE_SECRET_REG_USER: "alice",
      WANNABE_SECRET_REG_PASS: "pw",
    });
    expect(run.code).toBe(0);
    expect(run.stdout.trim()).toBe("7");

    const seen = JSON.parse(readFileSync(join(dir, "seen.json"), "utf8"));
    expect(Buffer.from(seen.auths["registry.example.com"].auth, "base64").toString()).toBe("alice:pw");
    expect(seen.credsStore).toBe("other");
    expect(seen.credHelpers).toEqual({ "x.io": "keep" });
    expect(existsSync(readFileSync(join(dir, "seen.dir"), "utf8").trim())).toBe(false);
    expect(run.stderr).not.toContain("pw");
  });

  test("for a Dockerfile build, leaves out the credsStore and links the docker command's own directories", () => {
    const dir = scratch({
      ".wannabe/docker.yaml": DOCKER.replace("pushTasks: [jib]", "dockerfile: Dockerfile\n  image: registry.example.com/app"),
      Dockerfile: "FROM scratch\n",
      ".gitignore": "seen.*\n",
    });
    git(dir, "init", "-q");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "app");
    // A stand-in for docker: keeps what the docker command would read.
    const bin = scratch({
      docker: `#!/bin/sh\ncp "$DOCKER_CONFIG/config.json" "${dir}/seen.json"\nls "$DOCKER_CONFIG" > "${dir}/seen.ls"\n`,
    });
    const own = scratch({ "config.json": JSON.stringify({ credsStore: "desktop", currentContext: "x" }), "contexts/meta/x": "", "cli-plugins/docker-buildx": "" });
    const run = wannabe(dir, ["docker", "pushed"], "wannabe", {
      PATH: `${bin}:${process.env.PATH}`,
      DOCKER_CONFIG: own,
      WANNABE_SECRET_REG_USER: "alice",
      WANNABE_SECRET_REG_PASS: "pw",
    });
    expect(run.code).toBe(0);
    const seen = JSON.parse(readFileSync(join(dir, "seen.json"), "utf8"));
    expect(seen.credsStore).toBeUndefined();
    expect(seen.currentContext).toBe("x");
    expect(Buffer.from(seen.auths["registry.example.com"].auth, "base64").toString()).toBe("alice:pw");
    expect(readFileSync(join(dir, "seen.ls"), "utf8")).toContain("contexts");
    expect(readFileSync(join(dir, "seen.ls"), "utf8")).toContain("cli-plugins");
  });

  test("after a push by commands, checks the registry with a sign-in the docker command can use", () => {
    const dir = scratch({
      ".wannabe/docker.yaml": DOCKER.replace("pushTasks: [jib]", "image: registry.example.com/app\n  pushed:\n    - [./gradlew, jib]"),
      gradlew: GRADLEW,
      ".gitignore": "seen.*\nchecked.*\nbuild/\n",
    });
    git(dir, "init", "-q");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "app");
    const bin = scratch({
      docker: `#!/bin/sh\ncp "$DOCKER_CONFIG/config.json" "${dir}/checked.json"\nls "$DOCKER_CONFIG" > "${dir}/checked.ls"\n`,
    });
    const own = scratch({ "config.json": JSON.stringify({ credsStore: "desktop", currentContext: "x" }), "contexts/meta/x": "", "buildx/current": "" });
    const run = wannabe(dir, ["docker", "pushed"], "wannabe", {
      PATH: `${bin}:${process.env.PATH}`,
      DOCKER_CONFIG: own,
      WANNABE_SECRET_REG_USER: "alice",
      WANNABE_SECRET_REG_PASS: "pw",
    });
    expect(run.code).toBe(0);
    // The tool keeps the user's credsStore, for the other registries it reads from.
    expect(JSON.parse(readFileSync(join(dir, "seen.json"), "utf8")).credsStore).toBe("desktop");
    const checked = JSON.parse(readFileSync(join(dir, "checked.json"), "utf8"));
    expect(checked.credsStore).toBeUndefined();
    expect(Buffer.from(checked.auths["registry.example.com"].auth, "base64").toString()).toBe("alice:pw");
    expect(readFileSync(join(dir, "checked.ls"), "utf8")).toContain("contexts");
    expect(readFileSync(join(dir, "checked.ls"), "utf8")).toContain("buildx");
  });

  test("Jib finds the sign-in before a login podman or skopeo left for the same registry", () => {
    // Keeps what Jib reads first, and what the docker command is given afterwards.
    const dir = scratch({
      ".wannabe/docker.yaml": DOCKER.replace("pushTasks: [jib]", "image: registry.example.com/app\n  pushed:\n    - [./gradlew, jib]"),
      gradlew: `#!/bin/sh\ncp "$XDG_RUNTIME_DIR/containers/auth.json" seen.json\ncat "$XDG_RUNTIME_DIR/bus" > seen.bus\necho "$XDG_RUNTIME_DIR" > seen.dir\n`,
      ".gitignore": "seen.*\n",
    });
    git(dir, "init", "-q");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "app");
    const bin = scratch({ docker: `#!/bin/sh\necho "$XDG_RUNTIME_DIR" > "${dir}/seen.after"\n` });
    const login = (user: string) => ({ auth: Buffer.from(user).toString("base64") });
    const own = scratch({
      "containers/auth.json": JSON.stringify({ credsStore: "x", auths: { "registry.example.com": login("admin:old"), "x.io": login("me:x") } }),
      bus: "socket",
    });
    const run = wannabe(dir, ["docker", "pushed"], "wannabe", {
      PATH: `${bin}:${process.env.PATH}`,
      XDG_RUNTIME_DIR: own,
      WANNABE_SECRET_REG_USER: "alice",
      WANNABE_SECRET_REG_PASS: "pw",
    });
    expect(run.code).toBe(0);
    const seen = JSON.parse(readFileSync(join(dir, "seen.json"), "utf8"));
    expect(seen).toEqual({ auths: { "registry.example.com": login("alice:pw"), "x.io": login("me:x") } });
    expect(readFileSync(join(dir, "seen.bus"), "utf8")).toBe("socket");
    expect(existsSync(readFileSync(join(dir, "seen.dir"), "utf8").trim())).toBe(false);
    expect(readFileSync(join(dir, "seen.after"), "utf8").trim()).toBe(own);
    expect(existsSync(join(own, "bus"))).toBe(true);
  });

  test("a missing secret stops the push and says how to store it", () => {
    const run = wannabe(project(), ["docker", "pushed"], "wannabe", { WANNABE_SECRET_REG_USER: "alice", WANNABE_SECRET_STORE: scratch() });
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("no secret 'reg-pass'");
    expect(run.stderr).toContain("wannabe secret stored reg-pass");
  });

  test("a dry run signs in to nothing and reads no secret", () => {
    const run = wannabe(project(), ["docker", "pushed", "--dry-run"], "wannabe", { WANNABE_SECRET_STORE: scratch() });
    expect(run.stderr).toContain("would sign in to registry.example.com");
  });
});

/** Where the private store keeps one secret of a project filed under `key`. */
const stored = (store: string, key: string, name: string) => join(store, `wannabe_${key}.${name}`);

describe("the store keeps a project's secrets under metadata.name", () => {
  const named = (name: string) => `kind: Secrets\nmetadata:\n  name: ${name}\nspec:\n  tok: {}\n`;

  test("stored files a secret under metadata.name", () => {
    const project = scratch({ ".wannabe/secrets.yaml": named("my-app") });
    const store = scratch();
    expect(wannabe(project, ["secret", "stored", "tok"], "wannabe", { WANNABE_SECRET_STORE: store }, "v").code).toBe(0);
    expect(readFileSync(stored(store, "my-app", "tok"), "utf8")).toBe("v");
  });

  test("without metadata.name, under the folder's name", () => {
    const project = scratch({ ".wannabe/secrets.yaml": "kind: Secrets\nspec:\n  tok: {}\n" });
    const store = scratch();
    wannabe(project, ["secret", "stored", "tok"], "wannabe", { WANNABE_SECRET_STORE: store }, "v");
    expect(existsSync(stored(store, basename(project), "tok"))).toBe(true);
  });

  test("two projects in folders of the same name do not share their secrets", () => {
    const parent = scratch({ "a/app/.wannabe/secrets.yaml": named("first"), "b/app/.wannabe/secrets.yaml": named("second") });
    const store = scratch();
    wannabe(join(parent, "a/app"), ["secret", "stored", "tok"], "wannabe", { WANNABE_SECRET_STORE: store }, "v");
    expect(wannabe(join(parent, "b/app"), ["secret", "checked"], "wannabe", { WANNABE_SECRET_STORE: store }).stdout).toContain(
      "tok\tMISSING",
    );
  });

  test("a secret under the folder's name is moved the first time it is read", () => {
    const parent = scratch({ "app/.wannabe/secrets.yaml": named("my-app") });
    const project = join(parent, "app");
    const store = scratch({ "wannabe_app.tok": "old-value" });
    const checked = wannabe(project, ["secret", "checked"], "wannabe", { WANNABE_SECRET_STORE: store });
    expect(checked.code).toBe(0);
    expect(checked.stdout).toContain("tok\tin the secret store");
    expect(checked.stderr).toContain("moved 'tok'");
    expect(checked.stdout + checked.stderr).not.toContain("old-value");
    expect(readFileSync(stored(store, "my-app", "tok"), "utf8")).toBe("old-value");
    expect(existsSync(stored(store, "app", "tok"))).toBe(false);
  });

  test("a dry run moves nothing, and still finds the secret", () => {
    const parent = scratch({ "app/.wannabe/secrets.yaml": named("my-app") });
    const store = scratch({ "wannabe_app.tok": "old-value" });
    const checked = wannabe(join(parent, "app"), ["secret", "checked", "--dry-run"], "wannabe", { WANNABE_SECRET_STORE: store });
    expect(checked.stdout).toContain("tok\tin the secret store");
    expect(existsSync(stored(store, "app", "tok"))).toBe(true);
    expect(existsSync(stored(store, "my-app", "tok"))).toBe(false);
  });

  test("forgotten removes the secret from both places", () => {
    const parent = scratch({ "app/.wannabe/secrets.yaml": named("my-app") });
    const store = scratch({ "wannabe_app.tok": "old", "wannabe_my-app.tok": "new" });
    expect(wannabe(join(parent, "app"), ["secret", "forgotten", "tok"], "wannabe", { WANNABE_SECRET_STORE: store }).code).toBe(0);
    expect(existsSync(stored(store, "app", "tok"))).toBe(false);
    expect(existsSync(stored(store, "my-app", "tok"))).toBe(false);
  });
});

describe("secret stored --pasted", () => {
  // A stand-in clipboard: pbpaste prints what the test put there, and logs that it was asked.
  const clipboard = (value: string) =>
    scratch({ pbpaste: `#!/bin/sh\nprintf '%s' '${value}'\necho pasted >> "$(dirname "$0")/asked"\n` });

  test("stores what the clipboard holds, never prints it, and leaves the clipboard alone", () => {
    const { run, store } = setup();
    const bin = clipboard("from-the-clipboard");
    const result = run(["secret", "stored", "acr-token", "--pasted"], { PATH: `${bin}:${process.env.PATH}` });
    expect(result.code).toBe(0);
    expect(result.stdout + result.stderr).not.toContain("from-the-clipboard");
    expect(readFileSync(join(bin, "asked"), "utf8").trim()).toBe("pasted");
    const file = readdirSync(store).find((name) => name.endsWith(".acr-token"));
    expect(readFileSync(join(store, file ?? "none"), "utf8")).toBe("from-the-clipboard");
  });

  test("an empty clipboard stores nothing", () => {
    const { run } = setup();
    const result = run(["secret", "stored", "acr-token", "--pasted"], { PATH: `${clipboard("")}:${process.env.PATH}` });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("nothing stored");
  });

  test("a dry run reads no clipboard", () => {
    const { run } = setup();
    const bin = clipboard("x");
    expect(run(["secret", "stored", "acr-token", "--pasted", "--dry-run"], { PATH: `${bin}:${process.env.PATH}` }).code).toBe(0);
    expect(existsSync(join(bin, "asked"))).toBe(false);
  });
});

describe("secret generated", () => {
  const GENERATED = `kind: Secrets\nmetadata:\n  name: gen\nspec:\n  key: {}\n  kept:\n    command: [sh, -c, "echo x"]\n`;
  const generate = (args: string[] = [], store = scratch()) => {
    const project = scratch({ ".wannabe/secrets.yaml": GENERATED });
    const run = wannabe(project, ["secret", "generated", "key", ...args], "wannabe", { WANNABE_SECRET_STORE: store });
    const file = stored(store, "gen", "key");
    return { run, store, project, value: existsSync(file) ? readFileSync(file, "utf8") : "" };
  };

  test("by default, 32 letters and digits, with both; never printed", () => {
    const { run, value } = generate();
    expect(run.code).toBe(0);
    expect(value).toMatch(/^[A-Za-z0-9]{32}$/);
    expect(value).toMatch(/[A-Za-z]/);
    expect(value).toMatch(/[0-9]/);
    expect(run.stdout + run.stderr).not.toContain(value);
  });

  test("two values are not the same", () => {
    expect(generate().value).not.toBe(generate().value);
  });

  test("--length and --chars choose the length and the characters", () => {
    const { run, value } = generate(["--length", "64", "--chars", "lower,digits"]);
    expect(run.code).toBe(0);
    expect(value).toMatch(/^[a-z0-9]{64}$/);
  });

  test("every set listed appears at least once", () => {
    for (let i = 0; i < 10; i++) {
      const { value } = generate(["--length", "16", "--chars", "lower,upper,digits,symbols"]);
      expect(value).toHaveLength(16);
      expect(value).toMatch(/[a-z]/);
      expect(value).toMatch(/[A-Z]/);
      expect(value).toMatch(/[0-9]/);
      expect(value).toMatch(/[^A-Za-z0-9]/);
    }
  });

  test("symbols leave out quotes, backslash, $ and the backtick", () => {
    const { value } = generate(["--length", "400", "--chars", "symbols"]);
    expect(value).toHaveLength(400);
    expect(value).toMatch(/^[!#%&()*+,\-./:;<=>?@[\]^_{|}~]+$/);
  });

  test("a length under 16, or an unknown set, is a wrong call", () => {
    expect(generate(["--length", "15"]).run.code).toBe(2);
    expect(generate(["--chars", "emoji"]).run.code).toBe(2);
    expect(generate(["--length", "many"]).run.code).toBe(2);
  });

  test("refuses a secret that has a value; --replace makes a new one", () => {
    const store = scratch();
    const first = generate([], store).value;
    const again = generate([], store);
    expect(again.run.code).toBe(1);
    expect(again.run.stderr).toContain("--replace");
    expect(again.value).toBe(first);
    const replaced = generate(["--replace"], store);
    expect(replaced.run.code).toBe(0);
    expect(replaced.value).not.toBe(first);
  });

  test("refuses a secret that declares a command", () => {
    const project = scratch({ ".wannabe/secrets.yaml": GENERATED });
    const run = wannabe(project, ["secret", "generated", "kept"], "wannabe", { WANNABE_SECRET_STORE: scratch() });
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("command");
  });

  test("a dry run stores nothing", () => {
    const { run, value } = generate(["--dry-run"]);
    expect(run.code).toBe(0);
    expect(value).toBe("");
  });
});
