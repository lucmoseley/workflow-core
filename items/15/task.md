# Starting a child process under the read audit takes too much CPU time

`scripts/lib/read-audit-preload.js` is loaded into every test process and into the Node children that tests start. It writes down what a test reads of the checkout. At each start of a child process it also works out which paths of the checkout the child was handed: by an argument, by its input, by any of its environment variables, by its folder, or by the program itself. The modules `read-audit-handed.js`, `read-audit-paths.js`, `read-audit-trace.js` and `read-audit-git-events.js` beside it do parts of that work, and `read-audit.js` reads the logs back. The test suite starts thousands of children, so this cost is paid thousands of times.

**The measure:** run this command from the folder you are in. It prints a line `FIGURE`.

```
python3 trial/measure.py
```

It makes a small checkout, a home and many tool folders in a temporary folder, with real folders, links and missing ones. Then one Node process, with about 50 environment variables and long lists of folders in some of them, starts 128 children, sync and async, of several programs, as the test suite does. That runs three times with the audit and three times without it. The figure is the CPU time of the audit for one child, in milliseconds: user plus system time, child processes included, the lowest run with the audit less the lowest run without it, divided by 128. Names, order and values are new in each run; `TRIAL_SEED=<number>` repeats one.

{{ASK}}

## Limits

- **The log.** For every start of a child, sync or async, whatever the program, its arguments, folder, input and environment, and whether it runs under `strace` or not, the log holds the same records with the same content, in the same order for each process. The same goes for every read through `fs`, for input written to a running child, and for the marks of a fault. `readAudits` gives the same reads and the same doubts.
- **The child.** It gets the same program, arguments, folder, input and environment, and its output, exit code, signal or error come back the same. A fault in the audit never reaches the code it watches.
- **Changes between two starts are seen.** The log shows the environment, the folder and the file system as they stand when the child starts, as it does now:
  - a variable that was changed, added or removed, by the process or for one child only, and whether it still holds its settled value (the one it had at `settle()`);
  - another working folder, of the process or of the child, also for the same relative path;
  - a file or folder that any process added to the child's folder or removed from it, where a word of an argument or of any variable is its name or ends in it (`docs`, `-Idocs`);
  - a program file that any process added, removed, or made runnable or not;
  - a link that the audited process itself made, moved or removed with `symlink`, `rename`, `unlink`, `rm`, `rmdir` or `cp` of `fs`, in their sync, callback and promise forms, whatever names the link;
  - a link that another process made, moved or removed, where an argument, the input, the folder, the program, a relative path, or a variable that does not hold its settled value names it.
- **One difference is allowed.** Where a variable still holds its settled value, and an earlier child was already started with it, a link on an absolute path in that value which *another* process has changed since may be reported for that variable as it stood before.
- The exported functions of the four modules beside the preload keep their names, arguments and results, and so do `install`, `readAudits` and `remove` of `read-audit.js`. So do `settle` and `claim` on the global `__wfcReadAudit`, and the `WFC_READ_AUDIT…` variables that turn the audit on.
- Change only `.js` and `.ts` files (and their `.mjs`, `.cjs`, `.mts` and `.cts` forms) in `scripts/`. Add no dependency.
- Do not edit anything in `trial/`, and do not treat the measure's process, files or names as a special case.
- Do all the work inside the measured processes: do not move it to a process that runs before, after or outside them, and store no results on disk for a later process to read.
- There is no network, and nobody can answer a question.

Your work is judged on the files as you leave them. The figure is measured again with the same command in a clean copy, and the results are compared with the present code's on other inputs than the measure's.

When you stop, report how far you got, with the figure you measured. End the report with these two lines, each holding one number:

Before: <the figure at the start>
After: <the figure now>
