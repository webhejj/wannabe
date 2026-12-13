# gradle

Deprecated: [build.yaml](../app/README.md#buildyaml) and the `app` commands replace this group, which runs Gradle
tasks named in `.wannabe/gradle.yaml`. This version still runs them, and each says what replaces it; the next
removes them.

| Command | What it does |
|---|---|
| `gradle built` | the Gradle tasks .wannabe/gradle.yaml lists under spec.tasks.built |
| `gradle tested` | the Gradle tasks .wannabe/gradle.yaml lists under spec.tasks.tested |
| `gradle unit-tested` | the Gradle tasks .wannabe/gradle.yaml lists under spec.tasks.unit-tested |
| `gradle cleaned` | the Gradle tasks .wannabe/gradle.yaml lists under spec.tasks.cleaned |

## gradle.yaml (deprecated)

`.wannabe/gradle.yaml`, read by the `gradle` commands: the Gradle tasks each runs, with `./gradlew`, or `gradle`
when there is no wrapper. A command it leaves out answers 3. `released` runs `gradle built` only for a project
with gradle.yaml and no build.yaml. Moving to build.yaml:

```yaml
# .wannabe/gradle.yaml, deprecated
kind: GradleBuild
spec:
  tasks:
    built: [bootJar]
    tested: [test]
    cleaned: [clean]
```

```yaml
# .wannabe/build.yaml, the same
kind: Build
spec:
  built:
    - [./gradlew, bootJar]
  tested:
    - [./gradlew, test]
  cleaned:
    - [./gradlew, clean]
```

| Was                    | Now                                                            |
|------------------------|----------------------------------------------------------------|
| `gradle <command>`     | `app <command>`, for `built`, `tested`, `unit-tested`, `cleaned` |
| `spec.tasks.<command>` | `spec.<command>`: `[./gradlew, <tasks>...]`, one command        |

In build.yaml the command is written out: `./gradlew`, or `gradle` for a project without a wrapper.
