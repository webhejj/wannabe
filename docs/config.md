# Configuration

A project keeps its configuration in `.wannabe/` at its root. wannabe finds it by walking up from the working
directory, so every command works from anywhere inside the project.

```
.wannabe/
  build.yaml             # Build
  gradle.yaml            # GradleBuild, deprecated: build.yaml replaces it
  docker.yaml            # DockerImage
  secrets.yaml           # Secrets
  <context>/
    context.yaml         # Context
    app.yaml             # Application
    database.yaml        # Database
    deployment.yaml      # Deployment
  include/               # optional: includes, more of this layout kept elsewhere
    <name> -> <folder>
  plugins/               # optional: the project's own commands
```

Every file is one resource: `apiVersion`, `kind`, `metadata.name`, `spec`. Only `spec` is read today; the other
fields name what the file is and leave room to change a kind's shape later.

Paths are relative to the project root. Nothing in these files may be machine-specific or secret: they are meant
to be committed, and read the same on every checkout.

## Includes

Some of a project's configuration belongs elsewhere: where a context deploys, its host and its compose files
belong to the infra repository that holds those compose files, not to the application. An include keeps them
there: a folder laid out like `.wannabe/`, which a symlink in `.wannabe/include/` points to:

```
app/.wannabe/
  build.yaml, docker.yaml, local/          # the application's own
  include/
    infra -> ../../../infra/stacks/app/.wannabe
infra/stacks/app/
  compose.yml
  .wannabe/
    test/
      context.yaml
      deployment.yaml                      # spec.dir: stacks/app
```

wannabe reads an included folder's files as if they were in the project's `.wannabe/`, and every command still runs from
the application's checkout: `wannabe deployed --to test` above deploys from the infra repository's files.

- **A symlink, usually committed.** A relative link to a sibling checkout works on every computer that checks the
  two out side by side, and shows where the files come from in git, an editor and `ls`. A project that must not
  name its infra repository gitignores `.wannabe/include/` and keeps the link on each computer.
- **Several includes** are several links. `wannabe helped` lists the contexts with where each comes from.
- **Relative paths are relative to the root of the checkout holding the file**: the project's for its own files,
  the infra repository's for an included folder's, so `spec.dir: stacks/app` above. The infra repository's root is found
  with git.
- **A context comes from one place.** Its files are all in the project or all in one included folder; a context with
  files in two places stops every command naming it, which says where both are.
- **A file outside a context is in one place too**, except `secrets.yaml`: the secrets every copy declares are
  added together, and a secret declared twice is an error. `metadata.name` comes from the project's own copy
  first, so the secret store keeps an included folder's secrets under the application's name.
- **State stays with the project.** What wannabe records about a context it runs (`.state/`) is written under the
  project's `.wannabe/<context>/`, whichever folder the context's files come from; an included folder is only read.
- **Includes do not nest**: an included folder's own `include/` and `plugins/` are not read.
- **A broken link** stops only what needs it. `wannabe helped` names it and its target, and so does a command given
  a context that is missing because of it.

Hosts need nothing from wannabe: everything copied to a host is plain files for `docker compose`, and wannabe runs
only where the checkouts are. So `deployment synced` never copies a `.wannabe/` folder to a host, and an
included folder inside the deployment's directory stays on this computer.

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
| `spec.endpoints.host` | `deployment synced`, `deployment pulled`, `deployment running`, `deployment stopped`, `deployment ready` | The ssh target running the application. **Without it, the context is not deployed by wannabe**, and those commands answer with exit code 3 |

## Kinds

Every other kind is documented with the commands that read it, in its group's `README.md`, which
`wannabe helped <group>` prints:

| File                           | Kind         | Documented in                                                   |
|--------------------------------|--------------|-----------------------------------------------------------------|
| `<context>/context.yaml`       | Context      | [above](#context): every command with a context reads it        |
| `build.yaml`                   | Build        | [app](../plugins/app/README.md#buildyaml)                       |
| `<context>/app.yaml`           | Application  | [app](../plugins/app/README.md#appyaml)                         |
| `docker.yaml`                  | DockerImage  | [docker](../plugins/docker/README.md#dockeryaml)                |
| `<context>/deployment.yaml`    | Deployment   | [deployment](../plugins/deployment/README.md#deploymentyaml)    |
| `<context>/database.yaml`      | Database     | [database](../plugins/database/README.md#databaseyaml)          |
| `secrets.yaml`                 | Secrets      | [secret](../plugins/secret/README.md#secretsyaml)               |
| `gradle.yaml`                  | GradleBuild  | [gradle](../plugins/gradle/README.md), deprecated               |

## Reading values

`wannabe self get <file> <path>` prints one value, for scripts and plugins:

```bash
wannabe self get test/deployment spec.service     # my-app
wannabe self get build spec.outputs              # one value per line
```

It reads includes as every command does, and exits with 1 when the value is missing.
