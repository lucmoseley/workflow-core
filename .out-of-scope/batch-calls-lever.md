# A further push to batch tool calls into one response

This repo makes no further attempt to raise how many tool calls a session puts in one response: no stronger rule wording, no advisory hook that flags unbatched calls, no output-style copy. The working-contract bullet "Send independent tool calls in one response" (#6223) stays as it is.

## Why this is out of scope

The lever has almost no headroom left to win.

- The rule moved batch share from 5.31% to 5.73%, against a 2 pt target (#6224, the after-window reading).
- Sessions already batch inside one call. A week of top-level transcripts (2–9 Dec 2026, 1,575 sessions, 85,775 calls) shows 91% of calls are Bash, and 76% of those chain several commands with `;`, `&&` or newlines. The batch-share figure counts none of that.
- Of the consecutive single-call response pairs in that week, 7.0% are both read-only and have no literal dependency, meaning the second call's input names nothing from the first call's output. A hand check of a sample found most of those dependent anyway: a grep that locates a function, then a `sed -n` over the lines around it. Real independent pairs are about 1% of consecutive pairs. At 45–110 responses per ticket and 3.2 s a response (#6184), that caps the saving near 0.04 min per ticket, against #6188's price of 0.5.

A hook could not do better. It sees one call at a time, after the response has already been composed (#6218, Out of Scope).

Revisit if the Bash share of calls falls sharply, for example if a harness change splits chained commands into separate calls. Then a fresh measurement of independent consecutive pairs would be worth making.
