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

It exits with 1 when the value is missing.
