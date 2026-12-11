# Configuration reference

A project keeps its configuration in `.wannabe/` at its root. wannabe finds it by walking up from the working
directory, so every command works from anywhere inside the project.

```
.wannabe/
  gradle.yaml            # GradleBuild
  docker.yaml            # DockerImage
  secrets.yaml           # Secrets
  <context>/
    context.yaml         # Context
    deployment.yaml      # Deployment
  plugins/               # optional: the project's own commands
```

Every file is one resource: `apiVersion`, `kind`, `metadata.name`, `spec`. Only `spec` is read today; the other
fields name what the file is and leave room to change a kind's shape later.

Paths are relative to the project root. Nothing in these files may be machine-specific or secret: they are meant
to be committed, and read the same on every checkout.

## Context

`.wannabe/<context>/context.yaml`. The directory's name is the context's name — what `--to`, `--from` and `--in`
take.

```yaml
apiVersion: wannabe/v1alpha1
kind: Context
metadata:
  name: test
spec:
  endpoints:
    app: https://app.test.example.com
    host: deploy@test-host.example.com
```

| Field                 | Used by                                           | Meaning                                                                                                                                    |
|-----------------------|---------------------------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------|
| `spec.endpoints.app`  | `app running`                                     | Where the application is served. `app running` prints it once the app is ready                                                             |
| `spec.endpoints.host` | `deployment synced`, `pulled`, `running`, `stopped`, `ready` | The ssh target running the application. **Without it, the context is not deployed by wannabe**, and those commands answer with exit code 3 |

## Application

`.wannabe/<context>/app.yaml`: how wannabe runs the application on this computer, for the `app` commands. Only a
context run on the developer's own computer has one, usually `local`; in any other context the `app` commands
answer with exit code 3.

```yaml
apiVersion: wannabe/v1alpha1
kind: Application
metadata:
  name: my-app
spec:
  command: [./gradlew, bootRun, "--args=--spring.devtools.restart.trigger-file=reloadtrigger"]
  reloadCommand: [sh, -c, "./gradlew classes -q && date > build/resources/main/reloadstamp && date > build/resources/main/reloadtrigger"]
  readiness: http://localhost:8080/actuator/health/readiness
  liveness: http://localhost:8080/actuator/health/liveness
  startTimeoutSeconds: 300
```

| Field                      | Used by                         | Meaning                                                                                                                                                                       |
|----------------------------|---------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `spec.command`             | `running`, `reloaded`           | The command that runs the application, as a list, from the project root. It must build what changed itself, as `bootRun` does: without `reloadCommand`, `reloaded` is a stop and a start |
| `spec.reloadCommand`       | `reloaded`                      | Optional. A command that makes the running application restart itself in place, such as compiling and touching a Spring devtools trigger file. `reloaded` runs it, then waits for the readiness URL to stop answering and answer again. When the command fails (a compile error), the application keeps running what it ran before; when the readiness URL never stops answering within 10 seconds, `reloaded` fails with "no restart seen" |
| `spec.readiness`           | `running`, `reloaded`, `ready`  | A URL that answers 200 once the application serves. Its port is where the application listens: wannabe refuses to start a second one when something else is listening there |
| `spec.liveness`            | `ready`                         | Optional. A URL that answers 200 while the application is alive; only used to say why it is not ready                                                                        |
| `spec.startTimeoutSeconds` | `running`, `reloaded`           | How long to wait for readiness; 300 when left out                                                                                                                             |

The commands:

```
wannabe app running --to local    # start in the background and wait until ready; prints the URL. Again: nothing changes
wannabe app ready --in local      # exit 0 when ready, 1 when not, saying whether it runs at all
wannabe app reloaded --to local   # run the reloadCommand, or stop and start again, so it runs the current code
wannabe app stopped --to local    # stop what wannabe started; anything else on the port is left alone
wannabe app errors --in local     # the error lines logged since the last start or reload, on stdout
```

wannabe only stops what it started. When something else listens on the port, such as a run from the IDE,
`running` and `reloaded` answer with exit code 3 and leave it alone. The pid and the log are kept in
`.wannabe/<context>/.state/`, which ignores itself in git.

## Database

`.wannabe/<context>/database.yaml`: how wannabe reaches the context's database, its dumps, and which commands
may change it. A context without one is left alone: every database command answers with exit code 3.

```yaml
# .wannabe/local/database.yaml
apiVersion: wannabe/v1alpha1
kind: Database
metadata:
  name: my-app
spec:
  name: myapp
  psql: [docker, compose, exec, -T, postgres, psql, -U, myapp]
  flyway: [docker, compose, run, --rm, flyway]
  dumps:
    dir: data/dumps
    name: '^myapp-\d{8}-\d{6}\.sql\.gz$'
  allow: [dump fetched, restored, refreshed, flyway applied, flyway repaired, sql applied, package applied]
```

```yaml
# .wannabe/prod/database.yaml
apiVersion: wannabe/v1alpha1
kind: Database
metadata:
  name: my-app
spec:
  dumps:
    from: backup@backup-host.example.com:/backups/myapp
    name: '^myapp-\d{8}-\d{6}\.sql\.gz$'
    maxTries: 4
  allow: []
  otherwise: production is changed by hand, by the operator
```

| Field                 | Used by                                          | Meaning                                                                                                                                                                                                |
|-----------------------|--------------------------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `spec.name`           | `restored`, `sql applied`, `package applied`     | The context's database: what a restore drops and creates, and where SQL is applied                                                                                                                |
| `spec.psql`           | `restored`, `sql applied`, `package applied`     | How psql is run against the context's database, as a list. wannabe adds `-d <database>` and its own options, and gives the SQL on stdin, so a psql inside a container works as well as one on the computer |
| `spec.flyway`         | `flyway …`                                       | How Flyway is run against the context's database, as a list. wannabe adds the Flyway command: `migrate`, `info`, `validate`, `repair`                                                                    |
| `spec.dumps.dir`      | `restored`, `dump fetched` (as `--to`)           | Where the context's dumps are kept                                                                                                                                                                     |
| `spec.dumps.name`     | `restored`, `dump fetched`                       | A regular expression a dump's file name must match. Names sort by their timestamp, so the newest is the last by name. A copy that is not dated, such as a `-latest` file, must not match                 |
| `spec.dumps.from`     | `dump fetched` (as `--from`)                     | Where the context's dumps are fetched from: `host:dir` over ssh, or a directory                                                                                                                        |
| `spec.dumps.maxTries` | `dump fetched`                                   | How many of the newest dumps to try when the newest is incomplete; 4 when left out                                                                                                                     |
| `spec.allow`          | every command that changes something             | The commands allowed to change this context, named within the `database` group: `restored`, `dump fetched`. Anything else answers with exit code 3                                                     |
| `spec.otherwise`      | the same                                         | Who does it instead, or why not: the message of that exit code 3                                                                                                                                       |

The commands:

```
wannabe database dump fetched --from prod --to local   # the newest complete dump into local's dump directory; prints its path
wannabe database restored --to local                   # replace the database with the newest dump, or --dump <file>; prints its path
wannabe database flyway applied --to local             # apply the pending migrations
wannabe database refreshed --to local                  # restored, then flyway applied, one straight after the other
wannabe database flyway listed --in local              # applied and pending migrations, on stdout
wannabe database flyway validated --in local           # check the applied migrations against their files
wannabe database flyway repaired --to local            # repair the schema history after a migration was changed
wannabe database sql applied --to local a.sql b.sql    # apply SQL files in the order given, stopping at the first failure
wannabe database package applied --to local pkg/sql    # every .sql file in a directory, in file-name order, the same way
```

Every database command is in the `database` group, so `wannabe helped database` lists them all.

What wannabe keeps to, whatever the project:

- The newest dump is chosen by name, from the directory itself, never from `ls` output.
- A dump is complete before it is used: a `.gz` one passes `gzip -t`. A fetch is checked as a `.part` file before it
  takes its name, so an incomplete one never lands in the dump directory.
- A restore drops the database `WITH (FORCE)` and creates it again, owned by the user psql connects as, then
  streams the dump into psql. Errors psql reports during the restore are counted and shown but do not stop it, as a
  plain dump can carry harmless ones.
- SQL is applied with `ON_ERROR_STOP=1`, the only thing that makes psql stop at a failing statement and exit
  non-zero. `sql applied` and `package applied` stop at the first failing file and list the files not run; psql's
  NOTICEs are shown. Files are read from where wannabe is run. An empty package is an error.
- `refreshed` runs the restore and the migrations as one command, so nothing starts the application in between: a
  restore brings back the source's schema history, and an application starting then would apply the migrations
  itself.

## Deployment

`.wannabe/<context>/deployment.yaml`: where the context's deployment files are, and how the service runs. How the
image reaches the host is not here: it is a fact about the image, `spec.push` in [docker.yaml](#dockerimage).

```yaml
apiVersion: wannabe/v1alpha1
kind: Deployment
metadata:
  name: my-app
spec:
  dir: ../my-app-infra/test/app
  files: [compose.yml]
  remoteDir: /opt/docker/app
  service: my-app
  readiness: http://localhost:8080/actuator/health/readiness
  readinessTimeoutSeconds: 180
```

| Field                          | Used by                                | Meaning                                                                                                               |
|--------------------------------|----------------------------------------|-----------------------------------------------------------------------------------------------------------------------|
| `spec.dir`                     | `pinned`, `synced`, `committed`        | The compose directory, usually in a separate infra repository beside the project. Its git repository is found from it |
| `spec.files`                   | `pinned`, `committed`, `pulled`        | The files in `dir` whose `image:` line a release rewrites, and that `committed` commits. `pulled` reads the pinned image from the first |
| `spec.remoteDir`               | `synced`, `pulled`, `running`, `stopped`, `ready` | Where `dir` is copied to on the host                                                                                  |
| `spec.service`                 | `pinned`, `pulled`, `running`, `stopped`, `ready` | The compose service                                                                                                   |
| `spec.sameImage`               | `pinned`, `running`, `stopped`         | Optional: other services that run the service's image (a worker, a one-shot migration), pinned, started and stopped with it. `pinned` refuses one that runs another image |
| `spec.readiness`               | `ready`                                | A URL polled **on the host** until it answers                                                                         |
| `spec.readinessTimeoutSeconds` | `ready`                                | How long to wait; 180 when left out                                                                                   |

## DockerImage

`.wannabe/docker.yaml`. [images.md](images.md) explains how the build, the registry and the host fit together.

```yaml
apiVersion: wannabe/v1alpha1
kind: DockerImage
metadata:
  name: my-app
spec:
  pushTasks: [jib]
  registry:                       # optional
    host: registry.example.com
    usernameSecret: registry-username
    passwordSecret: registry-token
```

`pushTasks` build and push in one step, without this computer's Docker. To build into Docker first, with
`docker built`, add `buildTasks: [jibDockerBuild]`; `docker pushed` then pushes that build.

Or, for a project whose Dockerfile does the build (a Python or Node application, say), instead of `pushTasks`:

```yaml
spec:
  dockerfile: docker/Dockerfile   # relative to the project
  image: registry.example.com/my-app
  context: .                      # optional, the project by default
  platform: linux/amd64           # optional; set it when the host's architecture differs from this computer's
  buildArgs:                      # optional
    INSTALL_AZURE: "true"
```

Or, for hosts without a registry, where `deployment pulled` copies the image over ssh:

```yaml
spec:
  dockerfile: Dockerfile
  image: my-app                   # no registry in the name: it never goes to one
  platform: linux/amd64
  push: false
```

| Field                         | Used by         | Meaning                                                                                                                                                                                                  |
|-------------------------------|-----------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `spec.pushTasks`              | `docker pushed` | Gradle tasks that build and push the image. They must write `build/jib-image.json`, as Jib does, from which the image and its tag are read                                                               |
| `spec.buildTasks`             | `docker built`  | Optional, with Jib: Gradle tasks that build the image into this computer's Docker, such as `jibDockerBuild`. Without them `docker built` answers 3                                                       |
| `spec.dockerfile`             | `docker built`, `pushed` | Instead of Gradle tasks: the Dockerfile `docker buildx build` builds, `--load` into Docker for `built`, `--push` for `pushed` without a local build. The tag is the time of the build, `YYYYMMDD_HHMMSS`, and the image carries the commit as its `org.opencontainers.image.revision` label |
| `spec.image`                  | `docker built`, `pushed` | With `dockerfile`: the image, without a tag. Its name says the registry, as for `docker push`: `registry.example.com/team/app`, or Docker Hub when the first part is not a host |
| `spec.push`                   | `docker pushed`, `deployment pinned`, `pulled` | Optional, `true` when left out. `false` for an image no registry holds, for hosts without one: `docker pushed` answers 3, `pinned` pins a build that was never pushed, and `pulled` copies the image from this computer's Docker to the host with `docker save \| ssh <host> docker load`, unless the host has it, refusing one built for another platform. Deploy from the computer that built it |
| `spec.context`, `spec.platform`, `spec.buildArgs` | `docker built`, `pushed` | With `dockerfile`: the build context (the project by default), `--platform`, and `--build-arg` name to value. A `platform` other than this computer's needs `docker buildx`; a `--load` of it needs Docker's containerd image store |
| `spec.registry.host`          | `docker pushed` | The registry to sign in to; the image's name says where it goes, and a push through Docker refuses an image of another registry. Without `spec.registry`, the push uses the Docker login already on the computer |
| `spec.registry.usernameSecret`, `passwordSecret` | `docker pushed` | The names of two [secrets](#secrets), not their values. The push signs in with them from a scratch Docker configuration, which holds the user's own configuration too and is removed afterwards. For a Dockerfile build it leaves out the user's `credsStore`, which the docker command would ask first, and links the user's contexts, plugins and builders |

Each build is recorded in `.wannabe/.state/image.json` (ignored by git): the image and tag, whether the registry has
it, the commit, and the platform. `docker pushed` pushes the build recorded there when `docker built` made it from
the current commit and Docker still has it; otherwise it builds and pushes in one step. `deployment pinned` pins
the recorded build. A project last built by an older wannabe has only Jib's `build/jib-image.json`, which stands in
for the record.

## GradleBuild

`.wannabe/gradle.yaml`.

```yaml
apiVersion: wannabe/v1alpha1
kind: GradleBuild
metadata:
  name: my-app
spec:
  tasks:
    built: [bootJar]
    cleaned: [clean]
    tested: [test]
```

| Field                  | Used by            | Meaning                                                                                       |
|------------------------|--------------------|-----------------------------------------------------------------------------------------------|
| `spec.tasks.<command>` | `gradle <command>` | The Gradle tasks `wannabe gradle <command>` runs. A command left out answers with exit code 3 |

The commands wannabe ships are `built`, `cleaned`, `tested` and `unit-tested`.

## Reading values

`wannabe self get <file> <path>` prints one value, for scripts and plugins:

```bash
wannabe self get test/deployment spec.service     # my-app
wannabe self get gradle spec.tasks.built          # one task per line
```

It exits with 1 when the value is missing.

## Secrets

`.wannabe/secrets.yaml`. Names the secrets a project needs, and never holds one: the file is committed.

```yaml
apiVersion: wannabe/v1alpha1
kind: Secrets
metadata:
  name: my-app
spec:
  registry-username: {}
  registry-token:
    description: Registry token with push rights, from the Azure portal
  vault-token:
    command: [op, read, "op://Shelton/registry/token"]
```

| Field                      | Meaning                                                                                              |
|----------------------------|------------------------------------------------------------------------------------------------------|
| `spec.<name>.description`  | Shown when the secret is missing or being stored                                                     |
| `spec.<name>.command`      | A command, as a list, whose output is the value. Only for a secret that something else already keeps |

A secret is looked up in this order, and the first that has it wins:

1. The environment variable `WANNABE_SECRET_<NAME>`: the name upper-cased, anything but letters and digits as `_`
   (`registry-token` is `WANNABE_SECRET_REGISTRY_TOKEN`). For CI.
2. The secret's `command`, when it declares one.
3. This computer's secret store: Keychain on macOS, libsecret on Linux, Credential Manager on Windows.
   `wannabe secret stored <name>` puts a value there. Each project has its own space in it, so two projects can use
   the same name.

```
wannabe secret stored registry-token      # prompts, hidden; or: pbpaste | wannabe secret stored registry-token
wannabe secret checked                    # which declared secrets are found, and where; never prints a value
wannabe secret forgotten registry-token   # removes it from the store
```

On Linux the store needs a desktop session with a running secret service. Without one (a server, a container),
`stored` says so, and the environment variable is the way.
