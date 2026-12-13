# released

Makes an image that may be deployed, and points a context's compose files at it. Nothing on any host changes.

```
app built           the app's build                      skipped without spec.built in build.yaml
docker built        the image, in this computer's Docker skipped with spec.pushed and no spec.built
docker pushed       the image, in the registry           skipped with spec.push: false
deployment pinned   the infra repo's compose files name its tag
```

A project that still has only the deprecated `.wannabe/gradle.yaml` gets `gradle built` instead of `app built`,
with a line saying how to move to build.yaml.

`released` runs no tests: `app tested` is a step of its own. Run it, or have CI run it, before releasing; a
project that wants its tests to stop a release puts them under `spec.built` instead.

Before the first step, `released` refuses a dirty tree: modified files, or new files git does not ignore.
Commit, or stash, and run it again. A tree that changes during the release makes the build dirty, and
`docker pushed` or `deployment pinned`, which each refuse a dirty build, stops it there.

It stops at the first step that fails and names it. Fix the cause, then run that step and the ones after it by
hand; the steps before it need not run again.

`wannatry released --to <context>` runs no build. The steps that would read the new build say so instead of
naming the last real one: `deployment pinned` says it would pin the image `docker built` makes.

After it: `deployment committed --push` once the change to the infra repo should be shared, and
`wannabe deployed --to <context>` to put it on the host.

## For agents

- Run `wannatry released --to <context>` first, and `released` only with the owner's go-ahead for that context:
  it pushes an image and changes the infra repo.
- A dirty tree is refused on purpose. Do not commit someone's work in progress to get past it; ask.
