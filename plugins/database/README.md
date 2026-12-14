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
| `spec.dumps.from`     | `dump fetched` (as `--from`)                     | Where the context's dumps are fetched from: `host:dir` over ssh, or a directory                                                                                                                        |
| `spec.dumps.maxTries` | `dump fetched`                                   | How many of the newest dumps to try when the newest is incomplete; 4 when left out                                                                                                                     |
| `spec.allow`          | every command that changes something             | The commands allowed to change this context, named within the `database` group: `restored`, `dump fetched`. Anything else answers with exit code 3                                                     |
| `spec.otherwise`      | the same                                         | Who does it instead, or why not: the message of that exit code 3                                                                                                                                       |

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
