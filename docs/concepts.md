# Concepts

## From a commit to a running service

Getting a change onto a server takes eight small steps. Each is a command of its own, named for what is true
once it has run:

| Step                 | Then                                              | Run by     |
|----------------------|---------------------------------------------------|------------|
| `app built`          | the app is built, from `.wannabe/build.yaml`      | `released` |
| `docker built`       | this computer's Docker has the image              | `released` |
| `docker pushed`      | the registry has it                               | `released` |
| `deployment pinned`  | the compose files in the infra repo name its tag  | `released` |
| `deployment synced`  | the server has the compose files                  | `deployed` |
| `deployment pulled`  | the server has the image                          | `deployed` |
| `deployment running` | the container runs it                             | `deployed` |
| `deployment ready`   | it answers                                        | `deployed` |

`wannabe released` runs the first four, and nothing on the server changes. `wannabe deployed` runs the last
four. A step with nothing to do in a project answers 3 and is skipped: a project with nothing to build first skips
`app built`, one that is never pushed `docker pushed`. A project that still has only the deprecated gradle.yaml
gets `gradle built` instead of `app built`.

To check that the code builds, before committing, run only the first steps, up to `docker built`. That is a
check build, below.

## Check builds and release builds

A build is one of two things, and wannabe tells them apart by the tree it was built from:

- **A check build** answers "does it build, right now?", before anything is committed. `app built` and
  `docker built` build whatever the working tree holds. When it holds changes git does not have — modified
  files, or new files git does not ignore — the build is **dirty**: the record says so, and the image's tag ends
  in `-dirty` (`20261212_101035-dirty`). A dirty image stays on this computer.
- **A release build** is one that may be deployed. `released` refuses a dirty tree before its first step, and the
  steps that let an image leave this computer each refuse a dirty build: `docker pushed` does not push one,
  `deployment pinned` does not pin one, and `deployment pulled` does not deliver one.

There is no flag that makes a dirty build look clean. A tree that changes while it is being built — an editor
saving a file, a step rewriting a tracked one — makes the build dirty too, since what went in is not the commit.
To release, commit, then run `released`.

## Contexts

A **context** is one environment: `local`, `test`, `prod`. It is a directory in `.wannabe/`, holding a
`context.yaml` that says where the environment is — its endpoints — and a file per resource saying what runs
there. Commands name the context they act on: `--to test` for what changes it, `--from test` or `--in test`
for what reads it. The words differ for reading's sake; wannabe treats them alike.

A context is deliberately like a Kubernetes context: where, and as whom. It differs in holding as many endpoints
as the environment has — the application, the deploy host, later a database or a log source — rather than one
cluster.

## Resources

What runs in a context is described by **resources**: small YAML documents, one per file, each with a `kind`.
A `Deployment` says where the compose files are and how the service is checked; a `DockerImage` how the image is
built and pushed; a `Build` what builds and tests the app. [config.md](config.md) lists them, and where each is
described.

Keeping them small and typed, instead of one configuration file, is what lets commands stay independent: each
reads the kinds it needs and nothing else, and a kind can change shape without touching the others.

## Groups and commands

Commands come in groups, named after what they act on, and say the state wanted:

```bash
wannabe app built
wannabe docker built
wannabe docker pushed
wannabe deployment pinned --to test
wannabe deployment synced --to test
wannabe deployment committed --to test --push
```

Each state is a fact about one place. `app built`: this checkout holds the build of its commit.
`docker built`: this computer's Docker has the image. `docker pushed`: the registry has it. `deployment pulled`:
the host has it, pulled from the registry or copied over ssh.
[images.md](images.md) follows an image the whole way.

The words are states, not verbs, because most commands are safe to run again: running `synced` twice ends in
the same place as running it once. That is also what makes the small steps useful when something fails: fix the
cause, run the failed step again, carry on.

## Shortcuts

`wannabe released` and `wannabe deployed` run a sequence of steps and stop at the first that fails, naming it.
They add nothing the steps do not; they save typing when nothing goes wrong. A step that answers 3, nothing to do
here, is skipped: a project without `spec.built` in build.yaml skips `app built`, an image that is never pushed
`docker pushed`. One exception: `deployed` in a context without a host stops at `synced` and answers 3 itself,
since nothing there is deployed by wannabe. Committing a deployment is left out of `deployed` on purpose: it records
that the environment was verified, which a script cannot know.

## Three names

- `wannabe` — the command.
- `wannatry` — the same, as a dry run: nothing changes, and every step says what it would do.
- `wannado` — the same again, for when an action reads better than a state (`wannado logs tail`).

## Plugins

Every command is a plugin: an executable found in the project's `.wannabe/plugins/` or in wannabe's own
`plugins/`. A project can add a command, or replace one of wannabe's for itself. [plugins.md](plugins.md) says
how to write one.

## Exit codes

| Code | Meaning                                                                                         |
|------|-------------------------------------------------------------------------------------------------|
| 0    | success                                                                                         |
| 1    | failure                                                                                         |
| 2    | a wrong call: a missing argument, an unknown context, no project here                           |
| 3    | not possible in this context — a context without a host is not deployed by wannabe, for example |
