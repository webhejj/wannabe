# docker

The application's image: built into this computer's Docker, then pushed to its registry.

| Command         | State                                     |
|-----------------|-------------------------------------------|
| `docker built`  | this computer's Docker has the image      |
| `docker pushed` | the registry has it                       |

## docker.yaml

`.wannabe/docker.yaml`, read by both commands. [images.md](../../docs/images.md) explains how the build, the
registry and the host fit together.

wannabe names every image it builds: `spec.image` and a tag it picks, the time of the build (`YYYYMMDD_HHMMSS`, UTC),
with `-dirty` for a dirty build, a [check build](../../docs/concepts.md#check-builds-and-release-builds) of
uncommitted work. The image is built one of two ways.

**From a Dockerfile**, with `docker buildx build`. wannabe also labels the image with the commit.

```yaml
apiVersion: wannabe/v1alpha1
kind: DockerImage
metadata:
  name: my-app
spec:
  image: registry.example.com/my-app
  dockerfile: docker/Dockerfile   # relative to the project
  context: .                      # optional, the project by default
  platform: linux/amd64           # optional; set it when the host's architecture differs from this computer's
  buildArgs:                      # optional
    INSTALL_AZURE: "true"
  registry:                       # optional: sign in with these secrets
    host: registry.example.com
    usernameSecret: registry-username
    passwordSecret: registry-token
```

**By commands**, for a tool that builds images itself: Jib, ko, buildpacks. wannabe puts the image's name where a
command says `{image}`, or only its tag where it says `{tag}`, and afterwards checks that Docker or the registry
has it. The tool needs no build info of its own to say what it made.

```yaml
spec:
  image: registry.example.com/my-app
  built:                          # optional: into this computer's Docker
    - [./gradlew, jibDockerBuild, "-Djib.to.image={image}"]
  pushed:                         # to the registry, in one step
    - [./gradlew, jib, "-Djib.to.image={image}"]
```

`-Djib.to.image` overrides the image the Gradle build names. For a project whose own tag is used elsewhere,
`"-Djib.to.tags={tag}"` keeps it and adds wannabe's tag beside it; `spec.image` must then be the image Gradle names.

Without `built`, `docker built` answers 3 and `docker pushed` builds and pushes in one step, without Docker on this
computer.

For hosts without a registry, where `deployment pulled` copies the image over ssh:

```yaml
spec:
  image: my-app                   # no registry in the name: it never goes to one
  dockerfile: Dockerfile
  platform: linux/amd64
  push: false
```

| Field                         | Used by         | Meaning                                                                                                                                                                                                  |
|-------------------------------|-----------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `spec.image`                  | `docker built`, `pushed` | The image, without a tag: wannabe adds it. Its name says the registry, as for `docker push`: `registry.example.com/team/app`, or Docker Hub when the first part is not a host |
| `spec.dockerfile`             | `docker built`, `pushed` | The Dockerfile `docker buildx build` builds, `--load` into Docker for `built`, `--push` for `pushed` without a local build. The image carries the commit as its `org.opencontainers.image.revision` label |
| `spec.context`, `spec.platform`, `spec.buildArgs` | `docker built`, `pushed` | With `dockerfile`: the build context (the project by default), `--platform`, and `--build-arg` name to value. A `platform` other than this computer's needs `docker buildx`; a `--load` of it needs Docker's containerd image store |
| `spec.built`                  | `docker built`  | Instead of `dockerfile`, optional: commands, each a list of arguments, that build the image into this computer's Docker. `{image}` and `{tag}` in an argument become the image and the tag wannabe picked; `docker built` then checks Docker has it |
| `spec.pushed`                 | `docker pushed` | Instead of `dockerfile`: commands that build the image and push it in one step, for when there is no local build to push. `docker pushed` then checks the registry has it |
| `spec.push`                   | `docker pushed`, `deployment pinned`, `pulled` | Optional, `true` when left out. `false` for an image no registry holds, for hosts without one: `docker pushed` answers 3, `pinned` pins a build that was never pushed, and `pulled` copies the image from this computer's Docker to the host with `docker save \| gzip \| ssh <host> 'gunzip \| docker load'`, unless the host has it, refusing one built for another platform. Deploy from the computer that built it |
| `spec.registry.host`          | `docker pushed` | The registry to sign in to; the image's name says where it goes, and a push refuses an image of another registry. Without `spec.registry`, the push uses the Docker login already on the computer |
| `spec.registry.usernameSecret`, `passwordSecret` | `docker pushed` | The names of two [secrets](../secret/README.md#secretsyaml), not their values. The push signs in with them from a scratch Docker configuration, which `DOCKER_CONFIG` points the push commands at. Jib reads the logins of `podman` and `skopeo` before that one, so it gets the sign-in there too, through `XDG_RUNTIME_DIR`, and an older login to the same registry is not used. It holds the user's own configuration too and is removed afterwards. For the docker command it leaves out the user's `credsStore`, which docker would ask first, and links the user's contexts, plugins and builders |

A docker.yaml has `dockerfile` or `built`/`pushed`, not both.

### Deprecated: pushTasks and buildTasks

`spec.pushTasks` and `spec.buildTasks` named Gradle tasks, and wannabe read the image they made from Jib's
`build/jib-image.json`. This version still runs them, saying what replaces them; the next removes them.

```yaml
# before
spec:
  pushTasks: [jib]
  buildTasks: [jibDockerBuild]
```

```yaml
# now: the image is named here, and the tag is wannabe's
spec:
  image: registry.example.com/my-app
  pushed:
    - [./gradlew, jib, "-Djib.to.image={image}"]
  built:
    - [./gradlew, jibDockerBuild, "-Djib.to.image={image}"]
```

## The record

Each build is recorded in `.wannabe/.state/image.json`, which git ignores: the image and tag, whether the registry
has it, the commit, whether it is dirty, and the platform. Deprecated: a project last built with `pushTasks` by an
older wannabe has only Jib's `build/jib-image.json`, which stands in for the record until the next build.

- `docker built` builds whatever the tree holds. The build is dirty when the tree held changes git does not have —
  modified files, or new files git does not ignore — before the build or after it, or when the project build it
  copies from was dirty. A dirty build's tag ends in `-dirty`, whichever way it was built, and a Dockerfile
  build's `org.opencontainers.image.revision` label is the commit followed by `-dirty`. Only a build with the
  deprecated `buildTasks` keeps the tag Jib gives it, and is marked dirty only in the record.
- With `spec.built` in `.wannabe/build.yaml`, a Dockerfile build refuses an `app built` of another commit, or one whose outputs
  changed since: see [app](../app/README.md#the-record).
- `docker pushed` refuses a dirty build, and a dirty tree when it builds and pushes in one step. Otherwise it
  pushes the recorded build when `docker built` made it from the current commit and Docker still has it, and
  builds and pushes in one step when not.
- `deployment pinned` pins the recorded build, and refuses a dirty one.

## For agents

- `docker built` is a check build when the tree is dirty, and fine to run any time; `docker pushed` is not, since
  it changes the registry: run it only through `released`, or with the owner's go-ahead.
- Registry credentials are secrets: they come from `wannabe secret`, never from a command line or a file.
