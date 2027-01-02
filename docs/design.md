# Design

Why wannabe is shaped the way it is, and what was weighed before it. What it does is in
[concepts.md](concepts.md).

## The problem it started from

A Spring Boot application, deployed with Docker Compose to a handful of hosts, had its operations spread over
scripts: one to build and push the image, one to sync compose files to the test host and restart the service,
others to restore a database, fetch logs from a container UI, run SQL against test. Each hard-coded the facts it
needed — hosts, directories, service names, URLs — so every fact about an environment was written several times,
and a new environment meant editing every script.

What any replacement had to provide:

- **One place per fact.** An environment's host, deploy directory or URL is written once.
- **Nothing machine-specific and no secrets in committed files.** Relative paths follow a project convention,
  such as the infra repository sitting beside the application's.
- **Small steps.** When a chain fails half-way, carry on from the failed step instead of starting over.
- **Room to grow.** A new operation, or a new way of doing one, must not mean changing the others.

## Why Kubernetes' shape

A move to Kubernetes was planned. Modelled on it, the configuration and the habits carry over and only the
scripts are thrown away; modelled on anything else, all three would be. What wannabe copies:

- **Contexts.** An environment is a context. Kubernetes has one endpoint per context; wannabe has as many as the
  environment needs.
- **Small typed resources instead of one model.** A command reads the kinds it needs and nothing else, and each
  kind can change shape on its own.
- **Plugins found by name.** kubectl and git find `kubectl-<name>` and `git-<name>` on `PATH`; wannabe finds
  `<group>/<command>` in plugin directories. Like kubectl, it passes plugins their arguments untouched.

What Kubernetes adds on top — reconciling controllers, in-cluster networking, GitOps — wannabe does not imitate.
After a move to a cluster those come from the cluster, and the matching wannabe commands become thin wrappers or
disappear. For applications that will never run on one, wannabe is the permanent tool.

## Options weighed

| Option                                                     | In short                                                                                     | Why not                                                                                                          |
|------------------------------------------------------------|----------------------------------------------------------------------------------------------|------------------------------------------------------------------------------------------------------------------|
| A command-line tool reading one config                     | One file names the environments, and per environment which command implements each operation | A tool to build and distribute, duplicating what a task runner does                                              |
| Shared [mise](https://mise.jdx.dev) task packs             | `task_config.includes` pulls task files from a repository at a pinned tag                    | An include brings tasks but not settings, and whether a project's task overrides an included one is undocumented |
| A master config plus generators writing mise configuration | Facts in one file; each tool writes complete mise tasks into `.mise/conf.d/`                 | Sound, but a second layer to understand, and mise-specific                                                       |
| [Kamal](https://kamal-deploy.org)                          | Destinations, logs, accessories, secret adapters: the closest in concept                     | It performs the deploy itself, over ssh, with its own proxy                                                      |
| Ansible, Capistrano, Fabric                                | Inventories and tasks over ssh                                                               | Built around pushing to hosts; heavy for local work                                                              |
| DevSpace, Skaffold, Garden                                 | Profiles, logs, pipelines                                                                    | Kubernetes only                                                                                                  |
| **Contexts and typed resources, shaped like Kubernetes**   | This                                                                                         | —                                                                                                                |

## Decisions along the way

- **YAML, not TOML.** Resource documents with a `kind` are YAML's ground, and Kubernetes manifests will be YAML.
  The YAML 1.1 trap of reading an unquoted tag like `20260927_140721` as a number does not bite: Bun follows
  YAML 1.2.
- **The core parses no flags.** Some plugins will not care about contexts; a shared `lib/plugin.ts` parses them
  for the ones that do.
- **Groups named after what they act on**, not after the tool doing it: `deployment synced`, not
  `compose synced`, so the command keeps its name when compose is replaced.
- **Two built-ins, `helped` and `self`**, and the names of wannabe's own doc topics, are reserved, so every other
  name belongs to plugins.
- **Deploy facts can live with the infra, through includes**, while commands run from the application's checkout.
  GitOps tools point the other way: the environment repository names the application, and a controller clones it
  by URL. wannabe pushes from a developer's computer and builds in the application's checkout, so it needs both
  checkouts at once, and the application holds the pointer: a symlink, since only the checkout's location differs
  between computers. A host needs nothing from wannabe, so `.wannabe/` is never copied to one.
- **Committing a deployment is a separate step**, never part of the `deployed` shortcut: it records that the
  environment was verified.
- **Whether an image goes to a registry is said once, in docker.yaml**, not per host. The host does not care
  where an image came from: `docker compose up -d` pulls only one it lacks. Only `deployment pulled` must know,
  to pull or to copy, and that follows from the image. The cost: one project cannot use a registry for one host
  and a copy for another. A per-context override can come if that is ever needed.
- **Building and pushing are two steps**, `docker built` and `docker pushed`, so an image can be looked at before
  it leaves, and a host without a registry needs no push at all. A tool that pushes in one step, as Jib does, keeps that
  when there is no local build.
- **wannabe names the image, not the build tool.** It picks the tag and hands it to the commands that build the
  image (`{image}`), so it never reads a tool's own build info to learn what was made, every builder gets the same
  timestamp and `-dirty` tags, and Gradle is no more built in than any other tool.
- **The project's own build is one generic step**, `app built`, a list of commands in build.yaml, not a
  plugin per tool. A Dockerfile copies its output, and the image is labelled with a commit, so the build records
  the commit it ran on and a Dockerfile build refuses another: output ignored by git cannot be checked otherwise.
- **Check builds and release builds are told apart by the tree, not by a flag.** Building uncommitted work is
  normal, and allowed; such a build is marked dirty, in its record and its tag, and nothing that pushes, pins or
  deploys takes it. An `--ignore-uncommitted` flag did the opposite: it built a dirty tree under a clean label.
- **One build file for every kind of project.** `build.yaml` lists commands, so a Node, Bun, Python or Gradle
  build is written the same way, and every build is recorded and checked the same way. It replaces `gradle.yaml`,
  whose tasks gave Gradle a group of its own and left a Dockerfile that copies a jar unchecked. The cost: a Gradle
  project writes `./gradlew` in each command.
- **Docs ship with the plugins they describe.** A group's `README.md` holds the configuration kinds its commands read, a shortcut's
  `.md` its flow, and any of them a `## For agents` section, so a project's own plugin brings its own docs, and
  `wannabe helped` matches the installed version without the repository.
- **A step with nothing to do answers 3**, and the shortcuts skip it, instead of each shortcut knowing which
  steps a project has. `deployed` in a context without a host answers 3 itself: nothing there is deployed.
- **Bun and TypeScript.** One runtime that starts fast enough for completion on every Tab, reads YAML and
  JSON without extra packages, runs the tests, and compiles to a single binary. Compose files are read as YAML
  and edited one line at a time, so their comments and quoting survive.
- **Dumps come over HTTP from S3 and Azure, spoken directly.** Fetching needs a listing and a download. Both stores
  answer a GET for each, and differ only in how it is authorized: a signature for S3, a token in the address for
  Azure. rclone does both, but every computer would need it and a second place for credentials. A plain URL with a
  token has no standard listing, so the newest dump could not be picked, nor the one before it tried. S3 requests
  are signed in `lib/dump-source.ts`, not by Bun's S3 client, which adds an `AWS_SESSION_TOKEN` from the
  environment to configured keys and unpacks objects stored with `Content-Encoding: gzip`.
- **Plugins are executables, not modules.** A command can be written in anything; the shipped ones are
  TypeScript run by Bun, and a project's may be a shell script.

## Open questions

1. How plugins from outside a project and outside wannabe are installed, versioned and pinned per project.
2. Trusting a project before running its plugins, as mise asks.
3. Reading an application's metrics when they sit behind its sign-in.
4. Secrets on a host, and for ssh: so far wannabe hands secrets to a registry sign-in (`docker pushed`), to an app
   run on this computer (`spec.env` in app.yaml) and to the store dumps are fetched from (`spec.dumps.from` in
   database.yaml), through `lib/secret.ts`.
