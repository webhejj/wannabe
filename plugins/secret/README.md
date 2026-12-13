# secret

The secrets a project needs, kept outside it: in the environment, a command such as a password manager's, or this
computer's secret store.

| Command | What it does |
|---|---|
| `secret stored` | keep a secret in this computer's secret store |
| `secret checked` | list the secrets .wannabe/secrets.yaml declares, and where each would come from |
| `secret forgotten` | remove a secret from this computer's secret store |

## secrets.yaml

`.wannabe/secrets.yaml`. Declares the secrets a project needs, and never holds one: the file is committed.

```yaml
apiVersion: wannabe/v1alpha1
kind: Secrets
metadata:
  name: my-app
spec:
  registry-username: {}
  registry-token:
    description: Registry token with push rights, from the Azure portal
  signing-key:
    command: [op, read, "op://Team/signing/key"]
```

| Field                      | Meaning                                                                                              |
|----------------------------|------------------------------------------------------------------------------------------------------|
| `spec.<name>.description`  | Shown when the secret is missing or being stored                                                     |
| `spec.<name>.command`      | A command, as a list, whose output is the value. Only for a secret that something else already keeps |

A secret is looked up in this order, and the first that has it wins:

1. The environment variable `WANNABE_SECRET_<NAME>`: the name upper-cased, anything but letters and digits as `_`
   (`registry-token` is `WANNABE_SECRET_REGISTRY_TOKEN`). For CI.
2. The secret's `command`, when it declares one.
3. This computer's secret store: Keychain on macOS, libsecret on Linux, Credential Manager on Windows.
   `wannabe secret stored <name>` puts a value there. Each project has its own space in it, so two projects can use
   the same name.

```
wannabe secret stored registry-token      # prompts, hidden; or: pbpaste | wannabe secret stored registry-token
wannabe secret checked                    # which declared secrets are found, and where; never prints a value
wannabe secret forgotten registry-token   # removes it from the store
```

On Linux the store needs a desktop session with a running secret service. Without one (a server, a container),
`stored` says so, and the environment variable is the way.
