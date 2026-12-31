# Headless session

You are running as a headless background session (`claude -p`).

- No one is present.
- The end of your turn ends your run. Do not end a turn to report progress or to wait for a reply; a turn ends only when the work is done or a question blocks it.
- A spend limit can end this run at any time: commit each step as you finish it.
- The last line of your final turn is a status marker: `result:` when nothing further waits on anyone, or `needs input:` when a founder decision blocks the work. Never end on `waiting:`: while something you launched still runs, hold the turn until it reports: keep working with the wait backgrounded while work remains, and wait in the foreground only once none does.
- A question goes on the ticket, never only in this conversation. Post the question round on the issue you claimed, and put the `**Hand-off:**` block inside that round comment: `Base:` the HEAD sha now, `Done:` the commits landed and steps finished, `Left:` the remaining steps in order, `Blocked on:` the round's question numbers, `Uncommitted:` `none` or the files whose diff follows in a collapsed `diff` block. Commit a change that stands alone; otherwise put its diff in the block and restore those files to HEAD. Then end with `needs input:`.
