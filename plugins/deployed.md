# deployed

Puts the pinned image on the context's host and waits until it answers.

```
deployment synced    the host has the compose files
deployment pulled    the host has the image: pulled from the registry, or copied over ssh
deployment running   the container runs it
deployment ready     it answers on its readiness URL
```

A context without a host answers 3 at `synced`, and `deployed` stops there and answers 3 itself, unlike
`released`, which skips such a step: nothing in that context is deployed by wannabe. `deployment pulled` refuses a
dirty build written into the compose files by hand, which `deployment pinned` would have refused: one the
record marks dirty, or whose tag ends in `-dirty`.

`deployment committed --push` is left out on purpose: it records that the environment was verified, which a
script cannot know.

## For agents

- Run `wannatry deployed --to <context>` first, and `deployed` only with the owner's go-ahead for that context.
- When `ready` times out it prints the container's last log lines: read them before running anything again.
