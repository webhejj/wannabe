/**
 * Registry sign-in without a stored Docker login: a Docker configuration in a scratch directory that holds the
 * credentials for one registry, for the commands run with it to read through DOCKER_CONFIG. Jib reads the logins of
 * podman and skopeo before that, so it gets the credentials there as well (registryRuntimeDir).
 * A scratch directory is private to the user and removed when the process ends, however it ends.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

/** The user's own Docker configuration directory. */
const ownDir = () => process.env.DOCKER_CONFIG ?? join(homedir(), ".docker");

/** One of the user's own login files, minus anything that would answer for the registry before our entry. */
function ownConfig(path: string, host: string): Record<string, any> {
  let config: Record<string, any> = {};
  if (existsSync(path)) {
    try {
      config = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      // An unreadable configuration is not ours to repair; the scratch one stands alone.
    }
  }
  // A credential helper is asked before the auths entries, so one for this registry would win over ours.
  if (config.credHelpers) delete config.credHelpers[host];
  return config;
}

/** A directory only the user can read, removed when the process ends. */
function scratchDir(): string {
  const directory = mkdtempSync(join(tmpdir(), "wannabe-docker-"));
  chmodSync(directory, 0o700);
  const cleanup = () => rmSync(directory, { recursive: true, force: true });
  process.on("exit", cleanup);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit(130));
  return directory;
}

/** Writes a login file: the given configuration with the credentials for the registry added. */
function writeLogin(path: string, config: Record<string, any>, host: string, username: string, password: string) {
  const auth = Buffer.from(`${username}:${password}`).toString("base64");
  writeFileSync(path, JSON.stringify({ ...config, auths: { ...config.auths, [host]: { auth } } }), { mode: 0o600 });
}

/**
 * Writes the scratch configuration and returns the directory to point DOCKER_CONFIG at.
 *
 * For the docker command itself (`dockerCli`), two more things: the docker command asks a credsStore before the
 * auths entries, for every registry, so it is left out; and the docker command keeps its contexts, plugins (buildx)
 * and builders in the configuration directory, so the scratch one links to the user's.
 */
export function registryConfig(host: string, username: string, password: string, options: { dockerCli?: boolean } = {}): string {
  const own = ownDir();
  const directory = scratchDir();
  const config = ownConfig(join(own, "config.json"), host);
  if (options.dockerCli) {
    delete config.credsStore;
    for (const name of ["contexts", "cli-plugins", "buildx"]) {
      if (existsSync(join(own, name))) symlinkSync(join(own, name), join(directory, name));
    }
  }
  writeLogin(join(directory, "config.json"), config, host, username, password);
  return directory;
}

/**
 * Writes the credentials where Jib looks first and returns the directory to point XDG_RUNTIME_DIR at.
 *
 * Jib takes the first login it finds for a registry, in this order: containers/auth.json under XDG_RUNTIME_DIR, under
 * XDG_CONFIG_HOME and under ~/.config, and only then DOCKER_CONFIG. A `skopeo login` or `podman login` to the registry
 * would win over ours, and the push would go out under another account. For other registries Jib still finds the user's
 * own logins: those in the user's runtime directory are kept here, and the rest are looked up as before. A credsStore
 * is left out, as it is asked before the auths entries. The rest of the runtime directory (sockets) is linked.
 */
export function registryRuntimeDir(host: string, username: string, password: string): string {
  const own = process.env.XDG_RUNTIME_DIR;
  const directory = scratchDir();
  if (own && existsSync(own)) {
    for (const name of readdirSync(own)) if (name !== "containers") symlinkSync(join(own, name), join(directory, name));
  }
  mkdirSync(join(directory, "containers"), { mode: 0o700 });
  const config = own ? ownConfig(join(own, "containers", "auth.json"), host) : {};
  delete config.credsStore;
  writeLogin(join(directory, "containers", "auth.json"), config, host, username, password);
  return directory;
}
