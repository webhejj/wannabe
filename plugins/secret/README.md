# secret

The secrets a project needs, kept outside it: in the environment, a command such as a password manager's, or this
computer's secret store. wannabe hands them to what needs them: the app it runs, a registry sign-in and
an object store holding database dumps. No command prints a value.

| Command            | What it does                                                                           |
|--------------------|----------------------------------------------------------------------------------------|
| `secret stored`    | keep a secret in this computer's secret store: typed, piped or pasted                  |
| `secret generated` | make a new random secret and keep it in the store                                      |
| `secret checked`   | list the secrets .wannabe/secrets.yaml declares, where each would come from, and who uses it |
| `secret forgotten` | remove a secret from this computer's secret store                                      |

## secrets.yaml

`.wannabe/secrets.yaml`. Declares the secrets a project needs, and never holds one: the file is committed. An
[included folder](../../docs/config.md#includes) can declare more, such as the secrets of the contexts it holds; they are
added to the project's.

```yaml
apiVersion: wannabe/v1alpha1
kind: Secrets
metadata:
  name: my-app
spec:
  registry-username: {}
  registry-token:
    description: Registry token with push rights, from the registry's settings page
  session-key:
    description: Signs the app's session cookies; made by wannabe secret generated
  signing-key:
    command: [my-secret-tool, get, signing-key]
```

| Field                     | Meaning                                                                                              |
|---------------------------|------------------------------------------------------------------------------------------------------|
| `metadata.name`           | The project's name in the secret store. Two projects with the same name share their secrets there    |
| `spec.<name>.description` | Shown when the secret is missing or being stored                                                     |
| `spec.<name>.command`     | A command, as a list, whose output is the value. Only for a secret that something else already keeps |

A secret is looked up in this order, and the first that has it wins:

1. The environment variable `WANNABE_SECRET_<NAME>`: the name upper-cased, anything but letters and digits as `_`
   (`registry-token` is `WANNABE_SECRET_REGISTRY_TOKEN`). For CI.
2. The secret's `command`, when it declares one.
3. This computer's secret store: Keychain on macOS, libsecret on Linux, Credential Manager on Windows, under the
   project's `metadata.name`. Without a `metadata.name`, the project folder's name is used, so two checkouts in
   folders of the same name would share their secrets: give every project one.

**Moving to `metadata.name`.** wannabe used to keep a project's secrets under its folder's name. A secret still
there is moved the first time it is read: stored under `metadata.name`, read back, then deleted from the old place,
with a line saying so. A dry run moves nothing. When the move fails, the old entry stays and the value is used all
the same. `secret forgotten` removes a secret from both places.

On Linux the store needs a desktop session with a running secret service. Without one (a server, a container),
`stored` says so, and the environment variable is the way.

## Typing a secret as little as possible

Which way a secret comes in decides how often you deal with it:

| The secret                                   | The way                     | You step in                       |
|----------------------------------------------|-----------------------------|-----------------------------------|
| Already kept by a password manager or vault  | its `command` in secrets.yaml | never; wannabe asks the tool each time |
| Made up by the project itself: a session or cookie key, a local database password, a webhook secret | `secret generated` | once, or never: `generated` is enough |
| Issued by someone else: an OAuth client secret, a registry token, an API key | `secret stored --pasted` | once each time it is rotated |

```
wannabe secret stored registry-token            # prompts, hidden
wannabe secret stored registry-token --pasted   # takes it from the clipboard
my-secret-tool get token | wannabe secret stored registry-token   # piped; never on the screen
wannabe secret generated session-key            # 32 random letters and digits; never printed
wannabe secret checked                          # which secrets are found, where, and who uses them
wannabe secret forgotten registry-token         # removes it from the store
```

`stored` replaces what was there, which is how a secret is rotated. `--pasted` reads the clipboard with `pbpaste`
on macOS, and `wl-paste` or `xclip` on Linux; on Windows, pipe the value in instead.

`generated` makes 32 characters, letters and digits, by default: about 190 bits, and safe in a URL, a shell or an
environment file. Two options change that, for an app or a service with rules of its own:

| Option             | Meaning                                                                                       |
|--------------------|-----------------------------------------------------------------------------------------------|
| `--length <n>`     | How many characters; 32 by default, at least 16                                               |
| `--chars <sets>`   | Which characters, a comma-separated list of `lower`, `upper`, `digits`, `symbols`, or `letters` for both cases; `letters,digits` by default. Every set listed appears at least once |

```
wannabe secret generated db-password --length 24 --chars letters,digits,symbols
wannabe secret generated webhook-secret --length 64 --chars lower,digits
```

`symbols` are the printable ASCII punctuation, without quotes, backslash, `$` or a backtick, so a value still
pastes safely into YAML, a shell or an environment file. Every character is drawn from the computer's secure random
source, without bias.

`generated` refuses a secret that already has a value, or that declares a `command`; `--replace` makes a new one
over the stored value. Whatever uses the secret has to read it from wannabe, as the app's environment does: a
generated value is never shown, so it cannot be copied anywhere by hand.

## Secrets in the app's environment

An app run by `app running` and `app reloaded` gets the environment variables its app.yaml's `spec.env` lists,
with secrets filled in: see [app.yaml](../app/README.md#appyaml).

```yaml
spec:
  env:
    APP_OIDC_CLIENT_SECRET: { secret: oidc-client-secret }
    NODE_ENV: development
```

Every secret `spec.env` names must be declared in secrets.yaml. One that is missing or undeclared stops the
command before anything starts, naming it and the `wannabe secret stored` that fixes it. The variables go to the
app's process only, never to wannabe's caller. A dry run lists the variable names and where each value would come
from, never a value, and runs no secret's command, so it never asks a password manager.

The mapping from variable name to secret is the project's, in `spec.env`: wannabe never guesses a name. Only the
app's `command` gets these variables; a command run by hand does not.

## For agents

- Never read a secret to pass it on: no `security`, `op`, `pbpaste` or store lookups of your own. Put it in
  app.yaml's `spec.env` and use `app running`.
- `wannabe secret checked` says whether a secret is there; it is the only check you need, and it prints no value.
- A missing secret that someone else issues needs the owner: ask them to run `wannabe secret stored <name>
  --pasted`. One the project makes up can be made with `wannabe secret generated <name>`, but ask first when it
  replaces a value something else already uses.
