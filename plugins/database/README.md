# database

A context's database: restored from a dump, migrated with Flyway, changed with SQL files. Each context says what may
change its database.

| Command | What it does |
|---|---|
| `database restored` | replace the context's database with a dump: the newest in its dump directory, or --dump; prints the dump's path |
| `database refreshed` | restore the context's database and apply the pending migrations, one straight after the other |
| `database dump fetched` | fetch a complete dump of one context's database into another's dump directory; prints its path |
| `database flyway applied` | apply the pending migrations to the context's database |
| `database flyway listed` | list the applied and pending migrations |
| `database flyway validated` | check the applied migrations against the migration files |
| `database flyway repaired` | repair the schema history after a migration was changed, so validated passes again |
| `database sql applied` | apply SQL files to the context's database, in the order given, stopping at the first failure |
| `database package applied` | apply every .sql file in a directory to the context's database, in file-name order, stopping at the first failure |

## database.yaml

`.wannabe/<context>/database.yaml`: how wannabe reaches the context's database, its dumps, and which commands
may change it. A context without one is left alone: every database command answers with exit code 3.

```yaml
# .wannabe/local/database.yaml
apiVersion: wannabe/v1alpha1
kind: Database
metadata:
  name: my-app
spec:
  name: myapp
  psql: [docker, compose, exec, -T, postgres, psql, -U, myapp]
  flyway: [docker, compose, run, --rm, flyway]
  dumps:
    dir: data/dumps
    name: '^myapp-\d{8}-\d{6}\.sql\.gz$'
  allow: [dump fetched, restored, refreshed, flyway applied, flyway repaired, sql applied, package applied]
```

```yaml
# .wannabe/prod/database.yaml
apiVersion: wannabe/v1alpha1
kind: Database
metadata:
  name: my-app
spec:
  dumps:
    from: backup@backup-host.example.com:/backups/myapp
    name: '^myapp-\d{8}-\d{6}\.sql\.gz$'
    maxTries: 4
  allow: []
  otherwise: production is changed by hand, by the operator
```

| Field                 | Used by                                          | Meaning                                                                                                                                                                                                |
|-----------------------|--------------------------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `spec.name`           | `restored`, `sql applied`, `package applied`     | The context's database: what a restore drops and creates, and where SQL is applied                                                                                                                |
| `spec.psql`           | `restored`, `sql applied`, `package applied`     | How psql is run against the context's database, as a list. wannabe adds `-d <database>` and its own options, and gives the SQL on stdin, so a psql inside a container works as well as one on the computer |
| `spec.flyway`         | `flyway …`                                       | How Flyway is run against the context's database, as a list. wannabe adds the Flyway command: `migrate`, `info`, `validate`, `repair`                                                                    |
| `spec.dumps.dir`      | `restored`, `dump fetched` (as `--to`)           | Where the context's dumps are kept, relative to the root of the checkout holding this file ([includes](../../docs/config.md#includes))                                                                                                                                                                 |
| `spec.dumps.name`     | `restored`, `dump fetched`                       | A regular expression a dump's file name must match. Names sort by their timestamp, so the newest is the last by name. A copy that is not dated, such as a `-latest` file, must not match                 |
| `spec.dumps.from`     | `dump fetched` (as `--from`)                     | Where the context's dumps are fetched from: `host:dir` over ssh, a directory, or an [object store](#dumps-in-an-object-store), `s3` or `azure`                                                                 |
| `spec.dumps.maxTries` | `dump fetched`                                   | How many of the newest dumps to try when the newest is incomplete; 4 when left out                                                                                                                     |
| `spec.allow`          | every command that changes something             | The commands allowed to change this context, named within the `database` group: `restored`, `dump fetched`. Anything else answers with exit code 3                                                     |
| `spec.otherwise`      | the same                                         | Who does it instead, or why not: the message of that exit code 3                                                                                                                                       |

### Dumps in an object store

`spec.dumps.from` can name an S3-compatible bucket or an Azure Blob Storage container instead. Nothing has to be
installed for it, and the computer needs no ssh access. Moving from one to another is a change of this block alone.

```yaml
# S3: AWS, or a gateway such as MinIO or versitygw
  dumps:
    from:
      s3:
        endpoint: http://storage.example.com:9000
        bucket: backups
        prefix: myapp
        accessKeySecret: dumps-access-key
        secretKeySecret: dumps-secret-key
```

```yaml
# Azure Blob Storage
  dumps:
    from:
      azure:
        container: https://example.blob.core.windows.net/backups
        prefix: myapp
        sasSecret: dumps-sas
```

| Field                                      | Meaning                                                                                                                   |
|--------------------------------------------|---------------------------------------------------------------------------------------------------------------------------|
| `s3.endpoint`                              | The store's address, `http://` or `https://`. The bucket is added to its path (path-style)                                |
| `s3.bucket`                                | The bucket                                                                                                                |
| `s3.region`                                | The region requests are signed for; `us-east-1` when left out, which most gateways expect                                 |
| `s3.accessKeySecret`, `s3.secretKeySecret` | The names of two [secrets](../secret/README.md#secretsyaml), not their values: the access key ID and its secret key       |
| `azure.container`                          | The container's address, without a token. `https://` only, as the token is part of each request's address                 |
| `azure.sasSecret`                          | The name of a secret holding a SAS token, the part after the `?`. It needs the read and list permissions on the container |
| `prefix`, in both                          | The folder the dumps are in; the top of the bucket or container when left out. Folders below it are not looked in         |

- On a computer without a secret store, such as a headless server, each secret comes from its environment variable,
  `WANNABE_SECRET_DUMPS_ACCESS_KEY` for `dumps-access-key`, or from the secret's `command`.
- A key that can only list and read the dumps is enough. Give it nothing more.
- Over `http://` the secret key is not sent, but the dump crosses the network readable: only on a network you trust.
- A failed connection or sign-in, or a download that breaks off, ends the command. Only a dump that is itself
  incomplete makes it try the one before.
- A dry run lists the store too, so it needs the secrets, and runs a secret's `command`.
- Azure is tested against its emulator, Azurite, and not yet against a real storage account.

The commands:

```
wannabe database dump fetched --from prod --to local   # the newest complete dump into local's dump directory; prints its path
wannabe database restored --to local                   # replace the database with the newest dump, or --dump <file>; prints its path
wannabe database flyway applied --to local             # apply the pending migrations
wannabe database refreshed --to local                  # restored, then flyway applied, one straight after the other
wannabe database flyway listed --in local              # applied and pending migrations, on stdout
wannabe database flyway validated --in local           # check the applied migrations against their files
wannabe database flyway repaired --to local            # repair the schema history after a migration was changed
wannabe database sql applied --to local a.sql b.sql    # apply SQL files in the order given, stopping at the first failure
wannabe database package applied --to local pkg/sql    # every .sql file in a directory, in file-name order, the same way
```

What wannabe keeps to, whatever the project:

- The newest dump is chosen by name, from the directory itself, never from `ls` output.
- A dump is complete before it is used: a `.gz` one passes `gzip -t`. A fetch is checked as a `.part` file before it
  takes its name, so an incomplete one never lands in the dump directory.
- A restore drops the database `WITH (FORCE)` and creates it again, owned by the user psql connects as, then
  streams the dump into psql. Errors psql reports during the restore are counted and shown but do not stop it, as a
  plain dump can carry harmless ones.
- SQL is applied with `ON_ERROR_STOP=1`, the only thing that makes psql stop at a failing statement and exit
  non-zero. `sql applied` and `package applied` stop at the first failing file and list the files not run; psql's
  NOTICEs are shown. Files are read from where wannabe is run. An empty package is an error.
- `refreshed` runs the restore and the migrations as one command, so nothing starts the application in between: a
  restore brings back the source's schema history, and an application starting then would apply the migrations
  itself.

## For agents

- A change the context's database.yaml does not `allow` answers 3: do not work around it.
- Restoring or applying SQL replaces or changes data; ask before running one against anything but `local`.
