# A further push to batch tool calls into one response

This repo makes no further attempt to raise how many tool calls a session puts in one response: no stronger rule wording (#6223), no advisory hook that flags unbatched calls, no output-style copy.

## Why this is out of scope

Sessions already batch inside one Bash call by chaining commands, and only about 1% of consecutive calls are independent, so the saving is capped far below #6188's price (#7465 carries the measurement).

A hook could not do better. It sees one call at a time, after the response has already been composed (#6218, Out of Scope).

Revisit if the Bash share of calls falls sharply, for example if a harness change splits chained commands into separate calls. Then a fresh measurement of independent consecutive pairs would be worth making.
