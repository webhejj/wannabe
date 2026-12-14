# deployment

The service on a context's host: which image its compose files name, and whether the host has them, has the image,
runs it, and answers. [deployed](../deployed.md) runs synced, pulled, running and ready in order.

| Command | What it does |
|---|---|
| `deployment pinned` | pin the deployment's image to a tag, the last build's by default |
| `deployment synced` | copy the deployment's directory to the host (nothing deleted there, no `.wannabe/` copied) |
| `deployment pulled` | get the service's image onto the host: pulled from its registry, or copied over ssh |
| `deployment running` | start the service with its current compose file, replacing what runs; --follow streams its log until Ctrl-C |
| `deployment ready` | follow the service's log until it reports ready, or fail after the timeout |
| `deployment stopped` | stop the service, keeping its container for deployment running to start again |
| `deployment committed` | commit the deployment's files in the infra repo, once the context is verified; --push pushes it |

## deployment.yaml

`.wannabe/<context>/deployment.yaml`: where the context's deployment files are, and how the service runs. How the
image reaches the host is not here: it is a fact about the image, `spec.push` in [docker.yaml](../docker/README.md#dockeryaml).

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
| `spec.dir`                     | `pinned`, `synced`, `committed`        | The compose directory, usually in a separate infra repository beside the project: relative to the root of the checkout holding this file (the project, or the infra repository for a file in an [included folder](../../docs/config.md#includes)), or absolute, which ties the file to one computer. Its git repository is found from it |
| `spec.files`                   | `pinned`, `committed`, `pulled`        | The files in `dir` whose `image:` line a release rewrites, and that `committed` commits. `pulled` reads the pinned image from the first |
| `spec.remoteDir`               | `synced`, `pulled`, `running`, `stopped`, `ready` | Where `dir` is copied to on the host                                                                                  |
| `spec.service`                 | `pinned`, `pulled`, `running`, `stopped`, `ready` | The compose service                                                                                                   |
| `spec.sameImage`               | `pinned`, `running`, `stopped`         | Optional: other services that run the service's image (a worker, a one-shot migration), pinned, started and stopped with it. `pinned` refuses one that runs another image |
| `spec.readiness`               | `ready`                                | A URL polled **on the host** until it answers                                                                         |
| `spec.readinessTimeoutSeconds` | `ready`                                | How long to wait; 180 when left out                                                                                   |

## For agents

- Every command here but `committed` without `--push` changes the host or the infra repo: run it as `wannatry` first,
  and only with the owner's go-ahead for that context.
