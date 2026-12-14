# app

The application itself: built on this computer before it goes into an image, and run here for development.

| Command           | State                                                                     |
|-------------------|---------------------------------------------------------------------------|
| `app built`       | this checkout holds the app's build, recorded                             |
| `app tested`      | the app's tests pass                                                      |
| `app unit-tested` | its unit tests pass, the quick ones                                       |
| `app cleaned`     | what a build left behind is gone                                          |
| `app running`     | the app runs on this computer, as `.wannabe/<context>/app.yaml` says      |
| `app ready`       | it answers on its readiness URL                                           |
| `app reloaded`    | it runs the current code: restarted, in place or not, and answers again   |
| `app stopped`     | the app wannabe started is stopped                                        |
| `app errors`      | prints the error lines it logged since wannabe last started it            |

`built`, `tested`, `unit-tested` and `cleaned` take no context: they are the same for every environment, and run
what `.wannabe/build.yaml` lists. The others take `--in <context>` or `--to <context>`; app.yaml is
[below](#appyaml).

Any build goes in build.yaml: a Node bundle, a Bun or Python build, a Gradle build. A Dockerfile then copies what
`app built` made instead of building again. Jib needs no `built`: it compiles as it builds the image.

### Reloading in place

`app reloaded` restarts the app wannabe started, so it runs the current code. Without `spec.reloadCommand` in
app.yaml it stops the app and starts it again. With it, the app restarts itself in place, for a
framework that can, such as Spring Boot with devtools set up to restart when a trigger file changes
([below](#spring-boot-with-gradle) shows how):

```yaml
# .wannabe/local/app.yaml
spec:
  command: [./gradlew, bootRun, "--args=--spring.devtools.restart.trigger-file=reloadtrigger"]
  reloadCommand: [sh, -c, "./gradlew classes -q && date > build/resources/main/reloadtrigger"]
  readiness: http://localhost:8080/actuator/health/readiness
```

1. It runs `reloadCommand`: compile, then touch the trigger file. When that fails, with a compile error for
   instance, `reloaded` exits 1 and the app keeps running the code it ran before.
2. It waits up to 10 seconds for the readiness URL to stop answering: the restart has begun. When it never
   does, `reloaded` fails with "no restart seen". It looks every 200 ms, so a restart quicker than that would be
   missed; a Spring restart takes seconds.
3. It waits for the readiness URL to answer again, up to `startTimeoutSeconds`, and prints the error lines the
   app logged meanwhile.

## build.yaml

`.wannabe/build.yaml`. One list of commands for each of the four commands; a command the file leaves out answers
3, and `released` skips `app built` when there is no `built`.

```yaml
apiVersion: wannabe/v1alpha1
kind: Build
metadata:
  name: my-app
spec:
  built:
    - [pnpm, install, --frozen-lockfile]
    - [pnpm, bundle]
  tested:
    - [pnpm, test]
  cleaned:
    - [rm, -rf, dist]
  outputs: [dist/server.mjs]
```

A Gradle project:

```yaml
spec:
  built:
    - [./gradlew, bootJar]
  tested:
    - [./gradlew, test]
  unit-tested:
    - [./gradlew, test, --tests, "*UnitTest"]
  cleaned:
    - [./gradlew, clean]
  outputs: [build/libs/my-app.jar]
```

| Field                                              | Meaning                                                                                     |
|----------------------------------------------------|---------------------------------------------------------------------------------------------|
| `spec.built`, `tested`, `unit-tested`, `cleaned`   | The commands each runs: a list of commands, each a list of arguments, run in order in the project directory, without a shell. The first that fails stops it. Name the program as it is found from the project, such as `./gradlew` |
| `spec.outputs`                                     | Optional. The files or directories `built` makes, relative to the project. `app built` fails when one is missing after its commands, and records a SHA-256 of each |

Only `app built` is recorded and checked; the others run and report. `released` runs only `app built`, so tests
that must pass before every release go under `spec.built`.

## The record

`app built` writes `.wannabe/.state/build.json`, which git ignores: the commit, whether the build is dirty,
and the hashes of `spec.outputs`. The build is dirty when the tree held changes git does not have — modified
files, or new files git does not ignore — before the first step, or when the tree changed by the end of the last.

A Dockerfile build reads the record when build.yaml has `spec.built`, and refuses:

- when there is none, or it is of another commit: the image would hold another commit's build;
- when an output's hash differs: the output was made again, or changed, after `app built`.

An image built from a dirty `app built` is dirty too.

## app.yaml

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
  reloadCommand: [sh, -c, "./gradlew classes -q && date > build/resources/main/reloadtrigger"]
  readiness: http://localhost:8080/actuator/health/readiness
  liveness: http://localhost:8080/actuator/health/liveness
  startTimeoutSeconds: 300
  env:
    APP_OIDC_CLIENT_SECRET: { secret: oidc-client-secret }
    SPRING_PROFILES_ACTIVE: local
```

| Field                      | Used by                         | Meaning                                                                                                                                                                       |
|----------------------------|---------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `spec.command`             | `running`, `reloaded`           | The command that runs the application, as a list, from the project root. It must build what changed itself, as `bootRun` does: without `reloadCommand`, `reloaded` is a stop and a start |
| `spec.reloadCommand`       | `reloaded`                      | Optional. A command that makes the running application restart itself in place, such as compiling and touching a Spring devtools trigger file. `reloaded` runs it, then waits for the readiness URL to stop answering and answer again. When the command fails (a compile error), the application keeps running what it ran before; when the readiness URL never stops answering within 10 seconds, `reloaded` fails with "no restart seen" |
| `spec.readiness`           | `running`, `reloaded`, `ready`  | A URL that answers 200 once the application serves. Its port is where the application listens: wannabe refuses to start a second one when something else is listening there |
| `spec.liveness`            | `ready`                         | Optional. A URL that answers 200 while the application is alive; only used to say why it is not ready                                                                        |
| `spec.startTimeoutSeconds` | `running`, `reloaded`           | How long to wait for readiness; 300 when left out                                                                                                                             |
| `spec.env`                 | `running`, `reloaded`           | Optional. Environment variables for `command`, added to wannabe's own. A value is a string, or `{ secret: <name> }` for a secret declared in [secrets.yaml](../secret/README.md#secretsyaml) |

The commands:

```
wannabe app running --to local    # start in the background and wait until ready; prints the URL. Again: nothing changes
wannabe app ready --in local      # exit 0 when ready, 1 when not, saying whether it runs at all
wannabe app reloaded --to local   # run the reloadCommand, or stop and start again, so it runs the current code
wannabe app stopped --to local    # stop what wannabe started; anything else on the port is left alone
wannabe app errors --in local     # the error lines logged since the last start or reload, on stdout
```

`spec.env` is set for `command` only, not for `reloadCommand`, and not for wannabe's caller. Before starting
anything, `running` and `reloaded` look every secret up, as [secret](../secret/README.md#secrets-in-the-apps-environment)
describes; one that is missing or undeclared stops them, naming it. A dry run lists the variables and where each
value would come from, never a value, and runs no secret's command.

wannabe only stops what it started. When something else listens on the port, such as a run from the IDE,
`running` and `reloaded` answer with exit code 3 and leave it alone. The pid and the log are kept in
`.wannabe/<context>/.state/`, which ignores itself in git.

## Examples by stack

### Spring Boot with Gradle

The build and the tests, in build.yaml. With Jib, which compiles as it builds the image, leave `built` out:
`released` skips `app built`, and docker.yaml builds the image:

```yaml
# .wannabe/docker.yaml
kind: DockerImage
spec:
  image: registry.example.com/my-app
  pushed:
    - [./gradlew, jib, "-Djib.to.image={image}"]
```

```yaml
# .wannabe/build.yaml
kind: Build
spec:
  tested:
    - [./gradlew, test]
  unit-tested:
    - [./gradlew, test, --tests, "*UnitTest"]
  cleaned:
    - [./gradlew, clean]
```

With a Dockerfile that copies the jar instead of Jib, add the build, and the jar as its output:

```yaml
  built:
    - [./gradlew, bootJar]
  outputs: [build/libs/my-app.jar]
```

Running it here, restarted in place by Spring devtools. devtools restarts on a trigger file only when both are
set up:

- the dependency, which `bootRun` puts on the classpath and the jar leaves out:

  ```kotlin
  // build.gradle.kts
  dependencies {
      developmentOnly("org.springframework.boot:spring-boot-devtools")
  }
  ```

- `spring.devtools.restart.trigger-file`, here given on the command line; without it devtools restarts on every
  change to the classpath, not when `reloaded` asks.

```yaml
# .wannabe/local/app.yaml
kind: Application
spec:
  command: [./gradlew, bootRun, "--args=--spring.devtools.restart.trigger-file=reloadtrigger"]
  reloadCommand: [sh, -c, "./gradlew classes -q && date > build/resources/main/reloadtrigger"]
  readiness: http://localhost:8080/actuator/health/readiness
  liveness: http://localhost:8080/actuator/health/liveness
```

`./gradlew classes` compiles what changed into `build/`, which the running app reads; the trigger file, written
last, tells devtools to restart once the classes are all there.

### Node with pnpm

The bundle, which a one-stage Dockerfile copies, and the tests:

```yaml
# .wannabe/build.yaml
kind: Build
spec:
  built:
    - [pnpm, install, --frozen-lockfile]
    - [pnpm, bundle]           # e.g. esbuild into dist/server.mjs
  tested:
    - [pnpm, test]
  cleaned:
    - [rm, -rf, dist]
  outputs: [dist/server.mjs]
```

```dockerfile
FROM node:26-slim
WORKDIR /app
COPY dist/server.mjs .
CMD ["node", "server.mjs"]
```

Running it here, without `reloadCommand`: `reloaded` stops the app and starts it again, which for Node takes a
moment.

```yaml
# .wannabe/local/app.yaml
kind: Application
spec:
  command: [pnpm, start]
  readiness: http://localhost:3000/health
```

## For agents

- `app built` builds uncommitted work and marks it dirty; that is a check build, and fine to run any time.
- The app gets its secrets from `spec.env` through `app running`; never read the secrets yourself to set them.
- Do not run the commands under `spec.built` by hand before a release: `released` runs `app built` itself, and an
  output made outside it is refused.
