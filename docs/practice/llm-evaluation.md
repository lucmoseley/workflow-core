# llm-evaluation

Researched: 2026-10-28

## The key (ground truth) and pooling bias

- A key built from the output of the systems under test favours those systems. Zobel removed the items that only one run contributed and scored that run again: the mean loss was 0.5% to 2.2%, but 7% to 19% on the queries with the most answers, and up to 14% with a shallow pool. Zobel, "How Reliable are the Results of Large-Scale Information Retrieval Experiments?", SIGIR 1998 §4 [named expert]
- Test a pooled key with the "leave out uniques" (LOU) test, and remove all items from the same group of runs, not only one run. The test cannot see the bias when "all the runs use the same or very similar systems". Buckley, Dimmick, Soboroff, Voorhees (NIST), Information Retrieval 10(6) 2007 §2 [named expert]
- To score a new system, pool its unjudged output, remove what is already judged, and have an assessor judge the rest without knowing which system produced it. "cherry-picking documents from a small set of runs risks biasing the qrels in favor of those runs". Voorhees, Soboroff, Lin, arXiv 2201.11086 (2022) §3 [named expert]
- On production code, recall against a full key is not possible; use sources of truth independent of the tools (expert analysis, field-reported defects such as CVEs) and report them apart, because they are few. NIST SP 500-326 (SATE V) §1.6, §1.8 [standard or field body]
- Absolute recall against a pooled key is high-biased (at best 50% to 70% of relevant items were found in the TREC pools Zobel studied). Trust differences between arms on a shared, re-pooled key, not absolute levels. Zobel 1998 §5 [named expert]

## LLM judges

- Give the judge a matching task against a fixed key ("does finding X hit key item Y"), not a quality score. Hit agreement was kappa 0.71 to 0.87 over human and LLM pairs. On human preference, a matching judge reached kappa 0.53 to 0.62 (human-human 0.56 to 0.63); a score judge reached only 0.31 to 0.45. Zeng et al., SWR-Bench, FSE 2026 §3.4, §4 [named expert]
- Grade the match (equivalent, strongly related, weakly related) and keep an "unknown" class. NIST SP 500-326 §1.8 [standard or field body]
- Validate the judge against a human on a held-out set: freeze the prompt, run once, report true positive rate and true negative rate, about 30 to 50 examples of each label, never in the prompt. Husain, hamel.dev/blog/posts/llm-judge/ (read 2026-10-28) [named expert]
- Let the human grade real outputs before the criteria are fixed; criteria drift as people grade. Shankar et al., UIST 2024 (arXiv 2404.12272) [named expert]
- Judges have position bias; swap the order and accept only verdicts that agree in both orders. Zheng et al., MT-Bench, NeurIPS 2023 §3.3–3.4 [named expert]
- Judges favour their own output, and the bias grows with self-recognition. Prefer a judge from another model family, or report the limit. Panickssery, Bowman, Feng, NeurIPS 2024 [named expert]
- Correct an imperfect judge with a small gold set by prediction-powered inference, which gives valid intervals without assumptions on the judge. Angelopoulos et al., Science 2023 [named expert]
- When a judge finds a fault in one version of an item, ask about that fault in every version of the item before scoring: measurement that could differ between groups is a named source of bias. Cochrane Handbook ch. 8, "Bias in measurement of the outcome" [standard or field body]. One trial round counted without this step named a false winner (2.11x, p 0.006); with it the same round gave 1.08x (p 0.44). #8583 [unverified]
- Tell the judge which differences from the old output are allowed: "exactly the same output" marks down a more accurate answer. #8454 [unverified]; sets no default

## Statistics and power

- Compare arms paired on the same items; cluster the standard error when items come in groups, and report the cluster count. Resample each item K times to cut run-to-run variance. Plan n and K with the power formula before the run. Miller, "Adding Error Bars to Evals", arXiv 2411.00640 (2024) [named expert]
- With fewer than about 20 to 50 clusters, cluster-robust Wald tests over-reject; use a wild cluster bootstrap or an exact sign-flip test over clusters. Cameron, Miller, J. Human Resources 2015 §VI [named expert]
- Run a simulation power analysis first; an underpowered significant result exaggerates the effect or gets its sign wrong. McNemar's test on discordant items is the standard paired test for two classifiers when items are independent. Card et al., EMNLP 2020 [named expert]; Dror et al., ACL 2018 [named expert]

## Repeated sampling and union (any-of-k) metrics

- Estimate any-of-k success from n ≥ k samples per item with the unbiased estimator 1 − C(n−c, k)/C(n, k), not from one draw of k samples. Chen et al., arXiv 2107.03374 (2021) §2.1 [named expert]
- The aggregate any-of-k curve follows a power law because per-item success probabilities are heavy-tailed; fit that distribution to project past the measured k. Schaeffer et al., ICML 2025 [named expert]
- To estimate the defects no reviewer found, use a capture–recapture model with per-defect heterogeneity (Mh, jackknife); estimates are unstable with three or fewer reviewers. Briand, El Emam, Freimut, ISERN-98-11 (1998) [named expert]

## Bunching at a threshold

- A rule that treats values on one side of a cutoff differently (a notch) puts excess mass on the first value that passes and leaves missing mass below the cutoff. Estimate the excess against a counterfactual fitted to the distribution outside the bunching window, with total mass kept equal, not against the share before the rule. Kleven, Waseem, QJE 128(2) 2013 [named expert]; Kleven, "Bunching", Annual Review of Economics 8 (2016) [named expert]
- Bunching proves a response to the cutoff, but not whether it is real or only a change in what is reported; that needs outcome evidence the reporter does not control. Saez, AEJ: Economic Policy 2(3) 2010 [named expert]; Kleven 2016 [named expert]; Bernasconi et al., lab experiment, 2025 [named expert]

## Plain baseline

- Score every specialised method that judges or generates model output (a critic, judge, rule vault, skill or pipeline) against a plain model on the same real items, with the method the only factor removed and the plain arm seeing neither the method nor its output. The method's score counts only once the plain arm has run: report the score with the method, without it, and the difference. If the plain arm scores as well, the method is not shown to help. Claude Code docs, "plugin evals" §The no-plugin baseline (read 2026-12-14) [named expert]; Kapoor et al., "AI Agents That Matter", arXiv 2407.01502 (2024) [named expert]; Anthropic, "Building effective agents" (2024) [named expert]
- Run the baseline arm when the method is built and again at each significant change to it, not at each use. Husain, Shankar, "AI Evals FAQ", hamel.dev [named expert]. In `claude plugin eval` the arm doubles that eval's runs, and `--ablation none` drops it while you tune graders. Claude Code docs, "plugin evals" §Score against the no-plugin baseline [standard or field body]
- Do not score a method on a key its builders wrote (planted faults). Score both arms against a key pooled from both arms and judged blind. A gain over a weak or absent baseline can be illusory. Yang, Lu, Yang, Lin, SIGIR 2019 (arXiv 1904.09171) [named expert]; Lin, SIGIR Forum 52(2) 2018 [named expert]; Voorhees, Soboroff, Lin, arXiv 2201.11086 (2022) §3 [named expert]
- Where a method loads many rules, also test a smaller rule set: adherence falls as instruction count rises and earlier instructions win. One source, on a keyword task; it supports the extra arm but sets no rule-count limit. Jaroslawicz et al., IFScale, arXiv 2507.11538 (NeurIPS 2025) [named expert]
- A second Claude model is not an independent check of a Claude method: similar models share mistakes and judges favour similar models. Where more independence is needed, use a model of another family; else report the limit. Do not rely on repeated model-only critique rounds without external feedback. Goel et al., ICML 2025 (arXiv 2502.04313) [named expert]; Verga et al., arXiv 2404.18796 (2024) [named expert]; Huang et al., ICLR 2024 (arXiv 2310.01798) [named expert]; Smit et al., ICML 2024 (arXiv 2311.17371) [named expert]
- Keep the reviewer blind to which arm produced each output, and to the plan or method under test. Voorhees, Soboroff, Lin, arXiv 2201.11086 (2022) §3 (blind assessor) [named expert]
- Where a method filters outside findings against the repo's own plan (keep a gap only if it beats the plan), hold both sides to the same burden of evidence: a filter written by one side is a key built from that side's output. Zobel 1998 §4 [named expert]; ODNI, ICD 203 "Analytic Standards" (2 January 2015) §D.6.a(4) [standard or field body]. A plan-side "settled" or "inside the owner's limits" counts only once the ruling it cites is traced to a source or to the owner's own decision; an accepted recommendation is an assumption to state, not evidence. ICD 203 §D.6.a(3) [standard or field body]. Have a reader who did not write the filter re-judge a sample of its drops, and report how many hold beside the filter's result. Buckley, Dimmick, Soboroff, Voorhees 2007 §2 [named expert]. Size the sample like a judge check: 30 to 50 drops, or every drop where there are fewer. Husain, hamel.dev/blog/posts/llm-judge/ [named expert]

## Arms and controls

- Compare a variant with its control at the same team size or budget, with one factor changed. Laitenberger, El Emam, Harbich, IEEE TSE 2001 [named expert]; Naik et al., DIV-SE, arXiv 2310.07088 [named expert]
- Log the cost of every run and report it beside each arm's score; compare methods on the accuracy–cost frontier. Naik et al., DIV-SE, arXiv 2310.07088 [named expert]; Kapoor et al., arXiv 2407.01502 (2024) [named expert]
- To test whether a far goal helps, compare it with the goal a person would ask for as well as with one at the plain agent's level. Two trials that had only the second could not say whether a far goal beats a modest one. #8454 [unverified]; sets no default

## Tools

- `claude plugin eval` (Claude Code v2.1.269 or later) runs each case with and without a plugin and reports both scores and the difference; the skill-creator plugin does the same for a skill. Claude Code docs, "plugin evals" (read 2026-12-14) [standard or field body]
- No Claude-compatible skill, plugin or MCP server for offline replay evaluation of a method outside a plugin or skill was checked. Not searched [unverified]
