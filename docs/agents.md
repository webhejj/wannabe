# Notes for agents

wannabe's own part of `wannabe helped agents`. Every plugin in reach adds its `## For agents` section after this.

- **Read before running.** `wannabe helped` lists the commands this project has; `wannabe helped <group>
  <command>` says what one does and what it changes. A project may replace any command, so do not assume a
  command does what wannabe's own does.
- **Check build or release build.** To find out whether the code builds, run `app built` and
  `docker built`: they build uncommitted work too, and mark it dirty. Only `released` makes an image that may
  be deployed, and only from a committed tree; never try to make a dirty build pass for a clean one.
- **wannatry first.** Before any command that changes a host, a registry or the infra repository (`released`,
  `deployed`, and the `deployment` commands), run it as `wannatry` and read what it would do.
- **Ask before you change what others use.** `released`, `docker pushed`, `deployment pinned`, `deployed` and
  `deployment committed --push` need the owner's go-ahead for that context and that image, each time. A go-ahead
  for test is not one for prod.
- **On failure, stop at the step.** A shortcut names the step that failed. Fix the cause, then run that step and
  the ones after it by hand; do not start the shortcut again from the top without saying so.
- **Exit code 3 is not an error.** It means not possible here, with a message saying who or what does it instead.
  Do not work around it.
- **Secrets only through `wannabe secret`.** Never print a secret, put one in a file, a command line or a commit,
  or read the computer's secret store another way. `wannabe secret checked` says whether one is there.
- **What is committed.** Everything in `.wannabe/` is committed, and holds nothing machine-specific or secret,
  except every `.state/` directory (`.wannabe/.state/`, `.wannabe/<context>/.state/`): this computer's record of
  its builds and of the app it runs, ignored by git. Do not edit them by hand.
