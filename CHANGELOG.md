# Changelog

## 0.1.0 — unreleased

First version, used for one application's releases and test deployments.

- Commands: `docker pushed`, `deployment pinned` ·
  `synced` · `pulled` · `running` · `ready` · `committed`, and the shortcuts `released` and `deployed`.
- Plugins looked up in the project's `.wannabe/plugins/`, then in wannabe's own.
- `wannatry` for dry runs, `wannado` as another name.
- Built-ins: `helped`, and `self installed` · `uninstalled` · `updated` · `completion` · `get` · `version`.
- Completion for zsh and fish, both asking the wannabe being completed.
- Tests for dispatch, completion, compose editing and the deployment commands.
- Secrets: `.wannabe/secrets.yaml` names them and never holds them; a value comes from `WANNABE_SECRET_<NAME>`, the
  secret's own command, or the computer's secret store (Keychain, libsecret, Credential Manager, through
  `Bun.secrets`). `secret stored` · `checked` · `forgotten`, and `getSecret()` for plugins.
- Secrets in the app's environment: `spec.env` in app.yaml, a value being a string or `{ secret: <name> }`, set
  for the app by `app running` and `app reloaded`. A missing or undeclared secret stops them before anything starts. `secret stored --pasted` takes the value from
  the clipboard; `secret generated` makes a random one, its length and characters chosen with `--length` and
  `--chars`. The store keeps a project's secrets under
  `metadata.name` from secrets.yaml, not the folder's name, so two projects in folders of the same name no longer
  share them, and a secret still under the folder's name is moved the first time it is read; `secret checked` also says which `spec.env` entries use each secret.
- Includes: a symlink in `.wannabe/include/` points to a folder laid out like `.wannabe/`, usually in the infra
  repository beside the compose files, and wannabe reads its contexts and files as the project's own. Commands
  still run from the application's checkout; relative paths resolve from the root of the checkout holding the
  file; `secrets.yaml` copies are added together; state stays with the project. `deployment synced` no longer
  copies a `.wannabe/` folder to the host.
- `docker pushed` signs in to the registry named in `spec.registry` with two secrets, through a scratch Docker
  configuration for that push, instead of needing a Docker login on the computer.
  Jib uses that sign-in even when `skopeo` or `podman` left another login for the same registry.
- `app running` · `ready` · `reloaded` · `stopped` · `errors`: run the application on the developer's computer
  from `.wannabe/<context>/app.yaml`, wait for its readiness URL, stop only what wannabe started, and refuse
  (exit 3) when something else, such as an IDE's run, holds the port. With `spec.reloadCommand`, `reloaded`
  restarts the app in place and waits for its readiness URL to go down and come back.
- `database restored` · `refreshed` · `dump fetched` · `flyway applied` · `listed` · `validated` · `repaired`, from
  `.wannabe/<context>/database.yaml`: the project says how psql and Flyway reach its database; wannabe picks the
  newest complete dump by name, restores it, and answers 3 for any change the context does not `allow`.
- `deployment stopped`: `docker compose stop` for the service on the context's host, the counterpart of
  `deployment running`; like the other deployment commands, a context without a host answers 3.
- `database sql applied` · `package applied`: SQL files in the order given, or a directory's in file-name order, each with
  `ON_ERROR_STOP=1`, stopping at the first failing file and naming the ones not run.
- A Dockerfile build: `.wannabe/docker.yaml` with `spec.dockerfile` and `spec.image` builds with `docker buildx`, with
  a `YYYYMMDD_HHMMSS` tag, in UTC, and the commit as a label.
- `docker built`: builds the image into this computer's Docker, from the Dockerfile or with `spec.built`.
  `docker pushed` pushes that build when it is of the current commit; otherwise it builds and pushes in one step,
  as before. Every build is recorded in `.wannabe/.state/image.json`, which `deployment pinned` reads.
- `spec.push: false` in docker.yaml, for hosts without a registry: `docker pushed` answers 3, and `deployment pulled`
  copies the image over ssh (`docker save | docker load`), refusing one built for another platform.
- `docker pushed` refuses an image whose registry is not the one `spec.registry.host` signs in to.
- `released` runs `app built`, `docker built`, `docker pushed`, `deployment pinned`, and `released` and `deployed`
  skip a step that answers 3, nothing to do here, except that `deployed` in a context without a host answers 3
  at `synced` itself.
- `.wannabe/build.yaml` and `app built` · `tested` · `unit-tested` · `cleaned`: lists of commands, for any build,
  Gradle's included. `app built` records the commit it built and hashes `spec.outputs`; a Dockerfile build refuses
  the output of another commit, or output changed since.
- Check builds and release builds: `app built` and `docker built` build uncommitted work and mark it dirty (a
  `-dirty` tag); `released` refuses a dirty tree, and `docker pushed`, `deployment pinned` and `pulled` a dirty
  build. `--ignore-uncommitted` is gone.
- Image build commands: `spec.built` and `spec.pushed` in docker.yaml, for Jib or any tool that builds images;
  wannabe picks the tag and passes it as `{image}` or `{tag}`, then checks the image is there.
- Deprecated: `spec.pushTasks` and `spec.buildTasks`, and reading the image from Jib's `build/jib-image.json`.
- Deprecated: `.wannabe/gradle.yaml` and the `gradle` commands (`built` · `cleaned` · `tested` · `unit-tested`),
  used before build.yaml, which say what replaces them. `released` runs
  `gradle built` only for a project with gradle.yaml and no build.yaml.
- Docs ship with plugins: a group's `README.md`, a command's or shortcut's `.md`, printed by `wannabe helped`, and
  their `## For agents` sections, gathered by `wannabe helped agents`.
- `spec.sameImage` in deployment.yaml: other services that run the service's image (a worker, a one-shot
  migration), which `deployment pinned` pins and `running` and `stopped` start and stop with it.
- Dumps from an object store: `spec.dumps.from` in database.yaml takes an `s3` or `azure` mapping besides `host:dir`
  and a directory, so `database dump fetched` needs no ssh access. Credentials are secrets, which `secret checked`
  lists as used by it. A download that fails no longer leaves its `.part` file.
