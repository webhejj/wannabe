# From code to a running container

How an application's image is built, how it reaches the host, and which file says what. The fields themselves are
in [config.md](config.md#dockerimage).

## The path

```
gradle built         compile and test (only with .wannabe/gradle.yaml)
docker built         the image is in this computer's Docker
docker pushed        the registry has it               (skipped with spec.push: false)
deployment pinned    the compose files name its tag
──────────────────── wannabe released stops here: nothing on any host has changed
deployment synced    the host has the compose files
deployment pulled    the host has the image: pulled from the registry, or copied over ssh
deployment running   the container runs it
deployment ready     it answers
```

`wannabe released --to <context>` runs the first four and `wannabe deployed --to <context>` the last four. A step
with nothing to do answers 3 and is skipped, so every project runs the same two commands.

## Two builders

`.wannabe/docker.yaml` names one:

- **Jib**, for a JVM application built with Gradle. `spec.pushTasks` (usually `[jib]`) builds the image and pushes
  it in one step, without Docker on this computer. `docker built` is skipped. To build into Docker first, for a
  look at the image before it leaves, add `spec.buildTasks: [jibDockerBuild]`.
- **A Dockerfile**, for anything else. `spec.dockerfile` and `spec.image` say what to build. `docker built` runs
  `docker buildx build --load`. wannabe picks the tag, the time of the build (`YYYYMMDD_HHMMSS`), and labels the
  image with the commit.

Either way, a build refuses uncommitted changes: the image records the commit it was built from.
`--ignore-uncommitted` builds anyway, for changes that do not go into the image.

## The build record

Every build is written to `.wannabe/.state/image.json`, which git ignores. It holds the image and its tag, whether
the registry has it, the commit, and the platform.

- `docker pushed` reads it. When `docker built` built the current commit and Docker still has that image, it
  pushes it. Otherwise it builds and pushes in one step.
- `deployment pinned` reads it, and writes its tag into the compose files.

## Where the image goes

The registry is part of the image's name, as for `docker push`:

| `spec.image`                       | Goes to                               |
|------------------------------------|---------------------------------------|
| `registry.example.com/team/my-app` | registry.example.com                  |
| `ghcr.io/me/my-app`                | GitHub's registry                     |
| `me/my-app`                        | Docker Hub: the first part is no host |
| `my-app`                           | Docker Hub's official images, which no one but Docker can push to |

For Jib, the name comes from the Gradle build (`jib.to.image`).

`spec.registry` does not choose the registry. It says which registry to sign in to, and which secrets hold the
login. wannabe signs in for that one push and keeps nothing. A push through Docker refuses an image whose registry
is not that one. Without `spec.registry`, the push uses the `docker login` already on this computer.

## Hosts without a registry

`spec.push: false` in docker.yaml says the image never goes to a registry. Then:

- `docker pushed` answers 3, and `released` skips it.
- `deployment pinned` pins a build that was never pushed. With a registry, it refuses one.
- `deployment pulled` copies the image from this computer's Docker to the host, with
  `docker save | gzip | ssh <host> 'gunzip | docker load'`. It copies nothing when the host already has the
  image. It refuses an image built for another platform than the host's.

The host itself does not care where the image came from. `docker compose up -d` pulls only an image it does not
have, so the compose file needs no `pull_policy`.

Two consequences:

- **Deploy from the computer that built the image.** The copy comes from its Docker.
- **A host that loses the image cannot get it back alone.** `docker image prune -a` never removes the image of a
  running container, but it removes older tags. Run `wannabe deployed` again to copy the pinned image back, and
  to roll back, pin the older tag (`deployment pinned --tag`) and deploy it.

## Building for another platform

An Apple silicon Mac builds `linux/arm64` images; most servers run `linux/amd64`. Set `spec.platform: linux/amd64`
in docker.yaml. It needs:

- `docker buildx`: the legacy builder fails at the first `COPY` of a cross-platform build. On a Mac with
  Homebrew, `brew install docker-buildx`, and make sure `~/.docker/config.json` lists
  `/opt/homebrew/lib/docker/cli-plugins` under `cliPluginsExtraDirs`.
- Docker's containerd image store, for `--load` of a foreign platform. colima and Docker Desktop have it.

`deployment pulled` compares the image's platform with the host's before it copies, so a wrong one fails there,
not when the container starts.

## Three examples

**A JVM application with a registry.** Jib builds and pushes; `docker built` is skipped.

```yaml
# .wannabe/docker.yaml
kind: DockerImage
spec:
  pushTasks: [jib]
  registry:
    host: registry.example.com
    usernameSecret: registry-username
    passwordSecret: registry-token
```

**A Node application with a registry.** Built into Docker, then pushed.

```yaml
# .wannabe/docker.yaml
kind: DockerImage
spec:
  dockerfile: Dockerfile
  image: ghcr.io/me/my-app
  platform: linux/amd64
```

**A Node application on a home server without a registry.** Built on a Mac, copied over ssh.

```yaml
# .wannabe/docker.yaml
kind: DockerImage
spec:
  dockerfile: Dockerfile
  image: mailroom
  platform: linux/amd64
  push: false
```

```yaml
# .wannabe/proton/deployment.yaml: nothing here says how the image arrives
kind: Deployment
spec:
  dir: ../homeit/docker/proton/mailroom
  files: [docker-compose.yml]
  remoteDir: /opt/docker/mailroom
  service: mailroom
  readiness: http://localhost:3140/health
```

```bash
wannabe released --to proton   # docker built, pushed skipped, pinned
wannabe deployed --to proton   # synced, pulled (copied over ssh), running, ready
```
