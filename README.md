# wannabe

Desired-state operations without a cluster: say what you want to be true of an environment, in commands shaped
like Kubernetes' model — a context per environment, small typed resources, a plugin per command.

```bash
wannabe released --to test                    # app built, docker built, docker pushed, deployment pinned
wannabe deployed --to test                    # deployment synced, pulled, running, ready
wannabe deployment committed --to test --push # once test is verified
wannatry deployed --to test                   # the same, as a dry run
wannabe app running --to local                # start the app on this computer, wait until it is ready
wannabe database dump fetched --from prod --to local   # the newest complete prod dump
wannabe database refreshed --to local                  # restore it, then apply the migrations
```

Every step is also its own command, so a chain that fails half-way is continued by hand from where it stopped.
`wannabe helped` explains them all, and `wannabe helped deployment synced` one in detail.

## Why

Deploy scripts tend to hard-code their environment: the host, the directory, the service, the URL, written again
in every script. wannabe keeps those facts in one place per environment, in the application's repository, and
gives each operation a small command that reads them. It borrows Kubernetes' shape — contexts, typed
resources, plugins — so the configuration and the habits carry over if the application moves to a cluster.
[docs/design.md](docs/design.md) has the reasoning, and the tools weighed against it.

**Status: early.** It runs a few applications' releases and test deployments: a Gradle build and an image pushed with
Jib, or an image built from a Dockerfile with `docker buildx`, Docker Compose on a host reached over ssh, with the image
pulled from a registry or copied over ssh, and the app and its database on the developer's computer. Command names and the configuration may still change.

## Install

Requires [Bun](https://bun.sh), and git, ssh, rsync, curl and lsof for the commands that use them. From a checkout:

```bash
~/path/to/wannabe/bin/wannabe self installed [--into <dir>] [--force]
source <(wannabe self completion zsh)      # in ~/.zshrc
wannabe self completion fish | source      # in ~/.config/fish/config.fish
```

This links `wannabe`, `wannado` and `wannatry` into `~/.local/bin`, or `<dir>`. Running it again changes
nothing; `wannabe self uninstalled` removes the links, only where they point to this checkout.

`wannabe self updated` fast-forwards the checkout to its upstream, runs `bun install` when the dependencies
changed and the repository's `scripts/post-update` when there is one; `--check` only says whether there is an
update. It refuses local changes, and a checkout that has diverged.

## A project

A project keeps its configuration in `.wannabe/` at its root, found by walking up from the working directory:

```
.wannabe/
  build.yaml           # the commands app built, tested, unit-tested and cleaned run: pnpm, Gradle, anything
  docker.yaml          # how the image is built and pushed (a Dockerfile, or build commands such as Jib's), and the secrets to sign in with
  secrets.yaml         # declares the secrets the project needs (never their values)
  local/
    context.yaml       # where the app is reached on this computer
    app.yaml           # how wannabe runs it here, and how readiness is checked
    database.yaml      # how psql and Flyway reach the database, its dumps, what may change it
  test/
    context.yaml       # where test is: the application's URL, the host to deploy to
    deployment.yaml    # the compose directory, the service, how readiness is checked
  plugins/             # optional: the project's own commands
```

[examples/compose-jib](examples/compose-jib) is a complete one to start from. An image built from a Dockerfile,
for a host without a registry, needs only this in docker.yaml; the image is copied to the host over ssh:

```yaml
kind: DockerImage
spec:
  dockerfile: Dockerfile
  image: my-app
  platform: linux/amd64   # the host's, when this computer's differs
  push: false
```

## Documentation

- [Concepts](docs/concepts.md) — contexts, resources, groups and commands, shortcuts, exit codes
- [Images](docs/images.md) — from code to a running container: builders, registries, hosts without one
- [Configuration](docs/config.md) — the files in `.wannabe/`, `Context`, and where every other kind is described
- [Writing plugins](docs/plugins.md) — adding or replacing a command, its docs, and the contract it follows
- [Design](docs/design.md) — why it is shaped this way
- [Notes for agents](docs/agents.md) — what a coding agent must know before running wannabe

### Plugins

Every command is a plugin, and each group documents its commands and the configuration they read;
`wannabe helped <group>` prints the same:

| Group                                         | What it acts on                                | Reads                       |
|-----------------------------------------------|------------------------------------------------|-----------------------------|
| [app](plugins/app/README.md)                  | the application: built, tested, run here       | build.yaml, `<context>/app.yaml` |
| [docker](plugins/docker/README.md)            | its image: built, pushed                       | docker.yaml                 |
| [deployment](plugins/deployment/README.md)    | the service on a context's host                | `<context>/deployment.yaml` |
| [database](plugins/database/README.md)        | a context's database: dumps, migrations, SQL   | `<context>/database.yaml`   |
| [secret](plugins/secret/README.md)            | the secrets the project declares               | secrets.yaml                |
| [gradle](plugins/gradle/README.md)            | deprecated: Gradle tasks, replaced by `app`    | gradle.yaml                 |

The shortcuts, step by step: [released](plugins/released.md) and [deployed](plugins/deployed.md).

`wannabe helped` and `wannabe self` are the two built-ins, and topics such as `concepts` and `agents` are
reserved too; every other name belongs to plugins.

## License

[Apache License 2.0](LICENSE).
