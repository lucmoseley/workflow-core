# desktop-and-computer-use-automation

Researched: 2026-12-01

## Control route

- Read the accessibility tree first, act on an element through its pattern (Invoke, Toggle, SetValue), fall back to the element's centre, and use a screenshot as the check: tree plus screenshot beat screenshots alone in Windows Agent Arena (arXiv 2409.08264), UFO² (arXiv 2504.14603) and OS-Harm (arXiv 2506.14866), with a small gain for frontier models (ProjGuard, arXiv 2605.13631) [named expert]. Anthropic orders the precise tool first and screen control last. code.claude.com/docs/en/desktop [standard or field body]
- Research: workflow-core#6165, its research comment (issuecomment-7310176540).

## DPI and coordinates

- Set per-monitor DPI awareness before any capture or rectangle read, downscale screenshots by a fixed factor, and map coordinates back in physical pixels. learn.microsoft.com, High DPI Desktop Application Development on Windows; platform.claude.com computer-use tool docs [standard or field body]
- Research: workflow-core#6165, its research comment (issuecomment-7310176540).

## Screen-content injection

- Screen content is untrusted: injection succeeded in most end-to-end runs against frontier computer-use agents, defensive prompts did not help, and human confirmation was the one measured mitigation. RedTeamCUA (arXiv 2505.21936); VPI-Bench (arXiv 2506.02456) [named expert]; Anthropic computer-use tool docs (isolate, confirm consequential acts) [named expert]
- Research: workflow-core#6165, its research comment (issuecomment-7310176540).
