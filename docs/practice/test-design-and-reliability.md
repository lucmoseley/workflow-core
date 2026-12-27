# test-design-and-reliability

Researched: 2026-10-21

## Flaky tests: root causes

- Luo et al. studied 161 commits that fix flaky tests in 51 Apache projects. The top three causes are Async Wait (74 of 161, 45%), Concurrency (32, 20%) and Test Order Dependency (19, 12%). 78% of flaky tests are flaky when they are first written; 96% do not depend on the platform but can depend on the environment (file system, event order, time). Luo, Hariri, Eloussi, Marinov, "An Empirical Analysis of Flaky Tests", FSE 2014, §Table 1 (mir.cs.illinois.edu/lamyaa/publications/fse14.pdf) [named expert]
- Fowler gives five causes: lack of isolation, asynchronous behaviour, remote services, time, and resource leaks. martinfowler.com/articles/nonDeterminism.html [named expert]
- Google (Micco, 2016): about 1.5% of all test runs give a flaky result, and "Almost 16% of our tests have some level of flakiness". The causes include "concurrency, relying on non-deterministic or undefined behaviors, flaky third party code, infrastructure problems". About 84% of pass-to-fail changes in post-submit CI "involve a flaky test". testing.googleblog.com/2016/05/flaky-tests-at-google-and-how-we.html [named expert]
- Google (Listfield, 2017): "the larger the test (as measured by binary size, RAM use, or number of libraries built), the more likely it is to be flaky". Thus keep tests small, and make the large ones few. testing.googleblog.com/2017/04/where-do-our-flaky-tests-come-from.html [named expert]
- pytest: "a flaky test indicates that the test relies on some system state that is not being appropriately controlled". A test that fails only under `pytest-xdist` can show a dependency on test order. docs.pytest.org/en/stable/explanation/flaky.html [named expert]

## Flaky tests: fix, quarantine or re-run

- Fix the cause; do not delete the test. In Luo et al., 24% of fixes changed the code under test, and 94% of those fixed a real bug: "Flaky tests should not simply be removed or disabled because they can help uncover bugs". 74% of Test Order Dependency fixes clean the shared state between tests. Luo et al. FSE 2014, F.10, F.12 [named expert]
- Quarantine is a short holding area with a limit, not a home. Fowler: "Place any non-deterministic test in a quarantined area", fix it fast, and limit the area (for example "only allow 8 tests in quarantine", or a stay of "no longer than a week"). martinfowler.com/articles/nonDeterminism.html [named expert]
- Google quarantines a test automatically when its flakiness is too high. The quarantine "files a bug for developers", but "could easily mask a real race condition". testing.googleblog.com/2016/05/flaky-tests-at-google-and-how-we.html [named expert]
- Re-runs reduce noise but hide bugs. Google lets a marked test fail only after "3 times in a row", and says this "encourages developers to ignore flakiness ... which is hardly a perfect solution". Its re-run "is only used for tests that are marked as flaky or when users specifically request it" (blog team reply in the comments). Same post [named expert]
- pytest: re-run plugins (`pytest-rerunfailures`, `pytest-replay`, `pytest-flakefinder`) "can mitigate the negative effects"; `xfail(strict=False)` is "like a manual quarantine, and is rather dangerous to use permanently". Random-order plugins (`pytest-randomly`, `pytest-random-order`) expose tests with state problems. docs.pytest.org/en/stable/explanation/flaky.html [named expert]

## Time: clocks, fake timers and bounds

- Inject the clock. Do not read wall time in the code under test. Java SE: "Best practice for applications is to pass a `Clock` into any method that requires the current instant", so that a test can use a `fixed` or `offset` clock. docs.oracle.com/en/java/javase/21/docs/api/java.base/java/time/Clock.html, a vendor's reasoned guidance [named expert]; Fowler agrees, martinfowler.com/articles/nonDeterminism.html [named expert]
- Go: a fixed real-time wait is "slow" and "flaky", because "it isn't unusual to see pauses lasting several seconds on shared and overloaded CI systems". `testing/synctest` gives a fake clock that advances only when all goroutines in the bubble are blocked. go.dev/blog/synctest: the wait claim [named expert], `synctest`'s behaviour [standard or field body]
- Google SWE book: small tests "aren't allowed to sleep, perform I/O operations". abseil.io/resources/swe-book/html/ch11.html [named expert]

## Time: fake timers in Vitest and Jest

- Vitest `vi.useFakeTimers()` fakes `setTimeout`, `setInterval`, `setImmediate`, their clear functions and `Date`. It "does not automatically mock `process.nextTick` and `queueMicrotask`"; add them with `toFake`. "Mocking `nextTick` is not supported when running Vitest inside `node:child_process` by using `--pool=forks`." vitest.dev/api/vi §vi.useFakeTimers [standard or field body]
- Vitest `vi.setSystemTime` with fake timers changes `Date`, `hrtime` and `performance.now`, "however, it will not fire any timers". Use `vi.advanceTimersByTimeAsync` when timers are set from async code. vitest.dev/api/vi §vi.setSystemTime, §vi.advanceTimersByTimeAsync [standard or field body]
- Jest: for a timer that sets a new timer in its callback, `runAllTimers` loops and aborts ("Aborting after running 100000 timers"); use `jest.runOnlyPendingTimers()`. `doNotFake` keeps one API real. jestjs.io/docs/timer-mocks [standard or field body]
- Fake timers fake only the test's own process. A child process keeps its real clock. Thus a test that spawns a process cannot use fake timers for the child; give the child a time seam (an argument or an environment variable), or wait on an event. Derived from the Vitest and Node child_process rows, so it sets no default [unverified]

## Time: a test that must cross a real process kill

- Wait on the event, not on a fixed time. Fowler: "Never use bare sleeps to wait for asynchonous responses: use a callback or polling", with a generous overall limit and a clear timeout error. martinfowler.com/articles/nonDeterminism.html [named expert]
- Luo et al.: 57% of Async Wait fixes use `waitFor`, and 55% of those remove the flakiness completely; a fix with `sleep` "only decreas[es] the chance of a flaky failure". Developers set "much higher timeouts" with `waitFor` (mean 13.04 s) than with `sleep` (mean 1.52 s), because a high bound costs nothing when the condition comes early. Luo et al. FSE 2014 §5.1 Async Wait, F.8 [named expert]
- Node: `spawn` takes `timeout` and `killSignal` (default `'SIGTERM'`). The signal "may not actually terminate the process". Wait for `'exit'` (status) or `'close'` (status and all stdio closed); one of `code` and `signal` "will always be non-`null`". A signal to an exited child can reach a new process with the same PID. nodejs.org/api/child_process.html §options.timeout, §subprocess.kill, §Event 'exit', §Event 'close' [standard or field body]
- Bazel: the whole-test timeout is a backstop (short 60 s, moderate 300 s, long 900 s, eternal 3600 s). "Set your timeout as tight as you can without incurring any flakiness". The runner "must not report the test as passing after sending a signal to the test process or any children". bazel.build/reference/test-encyclopedia §Role of the test runner: Bazel's timeouts and runner [standard or field body], its timeout advice [named expert]
- Thus, for a test that kills a real process: assert on the `exit` or `close` event and its `signal` value, not on elapsed time; give the event wait a generous ceiling below the runner timeout; and say at the site why a real kill is necessary. Derived from the four rows above, so it sets no default [unverified]

## Tests that spawn real processes or scripts

- Make each test hermetic. Google SWE book: "a test should contain all of the information necessary to set up, execute, and tear down its environment" and "should assume as little as possible about the outside environment". A test that spans processes on one machine is a medium test; it can call only localhost. abseil.io/resources/swe-book/html/ch11.html [named expert]
- Bazel gives each test a private `TEST_TMPDIR`, sets `HOME` to it, and says a test "should not depend on the presence, absence, or value of any environment variable not listed". A test "should not leak processes", and must not make process groups or sessions. bazel.build/reference/test-encyclopedia: what Bazel gives a test [standard or field body], its rules for a test as general practice [named expert]
- Pass an explicit `env` to the child. Node: `env` defaults to `process.env`, so the child gets all of the parent's variables. If `env` has no `PATH`, Unix lookup uses `/usr/bin:/bin`. With `shell` on, "do not pass unsanitized user input"; prefer `spawn` or `execFile` with an argument array. nodejs.org/api/child_process.html §options.env, §Shell requirements [standard or field body]
- Stub a binary with a fake on `PATH`. pytest: `monkeypatch.setenv("PATH", value, prepend=os.pathsep)`, and "All modifications will be undone after the requesting test function or fixture has finished". docs.pytest.org/en/stable/how-to/monkeypatch.html [standard or field body]
- bats-mock puts a binstub in a directory on `PATH`; `unstub` checks that the planned calls happened. A shell function with the same name hides the stub, and the default stub directory is shared, so set `BATS_MOCK_TMPDIR` for each test. github.com/jasonkarns/bats-mock README [standard or field body]
- Vitest: `vi.stubEnv` changes `process.env`; `vi.unstubAllEnvs` restores the values. Use it for the parent; give the child its own `env` object. vitest.dev/api/vi §vi.stubEnv [standard or field body]

## Fresh ES module instances inside one process

Read 2026-12-02.

- Node cannot evict an ES module. It caches them by URL, apart from `require.cache`, and loads one again only under "a different query or fragment". nodejs.org/api/esm.html#urls; nodejs.org/api/modules.html#requirecache [standard or field body]
- `module.registerHooks()` (v23.5.0 and v22.15.0; release candidate from v24.13.1) runs synchronous hooks "for any subsequent import() or require() calls". nodejs.org/api/module.html#moduleregisterhooksoptions [standard or field body]
- `require(esm)` caches by filename, so a query does not reach it. This is in Node's loader source and a Jest comment, not in the docs [unverified]
- Node maintainers point to a query string: "adding a query has been the generally accepted ecosystem practice". They warn that old instances "continue staying in memory". github.com/nodejs/node/issues/49442 (devsnek, giltayar, guybedford) [named expert]. A proposed `module.clearCache()` (nodejs/node#61767) was still unmerged on 2026-11-29, and mcollina warned it "would inadvertently leak memory at every turn" [named expert]
- Mocking tools use a generation query in loader hooks: quibble's `?__quibble=<generation>`, esmock's `?esmk=<treeid>`, and `import-without-cache` on `registerHooks`. github.com/testdouble/quibble; github.com/iambumblehead/esmock; github.com/sxzz/import-without-cache, each for what it does [standard or field body]
- Jest and Vitest reset ES modules only in a registry they own (`vm.SourceTextModule`, Vite's module runner). Under native `import`, Vitest says "there is no API to invalidate ES modules from the module cache". jestjs.io/docs/ecmascript-modules; vitest.dev/api/vi#vi-resetmodules [standard or field body]
- Agreed: to get a fresh instance in-process, give the module a new URL through synchronous hooks so the whole graph follows, and keep re-imports bounded. Anything stronger needs an owned registry or a fresh process.

## Stubs of an outside tool: recorded responses

- A contract test checks "that all the calls against your test doubles return the same results as a call to the external service would", checking the contract's shape, "not necessarily the exact data". It "need not be run as part of your regular deployment pipeline"; "running just once a day is plenty". martinfowler.com/bliki/ContractTest.html [named expert]
- VCR's default `:once` mode replays the recorded interactions and records afresh only "if there is no cassette file", so deleting the cassette re-records it. github.com/vcr/vcr features/record_modes/once.feature: VCR's behaviour [standard or field body], record-and-replay as general practice [unverified]
- Thus, for a stub of a tool that cannot run in the suite: keep the tool's real response as a fixture, name the command that re-records it next to the fixture, and run one list of cases against both the fixture and the stub's output. Derived from the two rows above [named expert]

## CPU load and parallel runners

- Luo et al.: 60% of `sleep` fixes made an existing sleep longer, which "shows the effect that machine speed variation can have on flaky tests". Luo et al. FSE 2014 §5.1 [named expert]
- Use load to find flaky tests. Shaker adds CPU and memory stress while the tests run. On 11 Android apps it found 95% of the known flaky tests, against 37.5% for plain re-runs, and found them faster. Silva, Teixeira, d'Amorim, "Shake It! Detecting Flaky Tests Caused by Concurrency with Shaker", ICSME 2020 (cin.ufpe.br/~damorim/publications/Silva_ETAL_ICSME20.pdf) [named expert]
- Repeat a suspect test many times to reproduce it. Chromium uses `--gtest_repeat=100`, and copies the bot's build arguments to match its environment. chromium.googlesource.com/chromium/src/+/HEAD/docs/testing/gtest_flake_tips.md [named expert]
- Vitest pools: the default is `forks` (child processes). `threads` cannot use `process.chdir()`, and a change to `process.env.TZ` has no effect in a worker thread. Use `forks` when native modules segfault in threads. vitest.dev/config/pool [standard or field body]
- Vitest `maxWorkers` defaults to "all available parallelism" (`os.availableParallelism`), half in watch mode; it takes a number or a percentage. Test files run in parallel; `isolate: false` is safe only when tests "must not depend on a clean `window` or module state". vitest.dev/config/maxworkers; vitest.dev/guide/improving-performance [standard or field body]
- Vitest `testTimeout` is 5000 ms in Node. Under load, a wall-time bound that is close to the real run time fails by chance. vitest.dev/config/testtimeout [standard or field body]; go.dev/blog/synctest and Luo et al. FSE 2014 §5.1 [named expert]
- Jest: on CI with few cores, `--runInBand` or a lower `--maxWorkers` can make runs faster, "up to 50%". jestjs.io/docs/troubleshooting [standard or field body]
- Find order dependence with a shuffle. Vitest `sequence.shuffle` "may be useful to track tests that accidentally depend on another test run previously"; pin `sequence.seed` to replay one order. pytest gives `pytest-randomly`. vitest.dev/config/sequence [standard or field body]; docs.pytest.org/en/stable/explanation/flaky.html [named expert]
- pytest-xdist runs each worker in its own process. It "does not have a builtin support for ensuring a session-scoped fixture is executed exactly once"; use a `FileLock` and the `worker_id` fixture to share or split resources. pytest-xdist.readthedocs.io/en/stable/how-to.html [standard or field body]

## Change-detector tests and load pins

Read 2026-12-11.

- A test that restates the code under test fails on every change without checking behaviour: rewrite it to assert the property it guards, or delete it. Alex Eagle, Testing on the Toilet, "Change-Detector Tests Considered Harmful", 2015, testing.googleblog.com/2015/01/testing-on-toilet-change-detector-tests.html [named expert]; Software Engineering at Google, ch. 12 ("the ideal test is unchanging"), abseil.io/resources/swe-book/html/ch12.html [named expert]
- For start-up imports, the guarded property is the modules that must not load: assert those, each citing the issue that took it off the path. Pin a whole list only where each new entry needs an owner's review for a correctness rule. CPython's `test_startup_imports` asserts `re`, `locale` and `copyreg` absent; Node.js core's `test-bootstrap-modules.js` pins its exact set for start-up snapshot safety. [unverified]
- To catch slow growth a deny-list misses, add one deterministic budget: bytes loaded, with module count as a second limit. Set it at the measured total plus headroom (size-limit: +25% for an application). On failure, list the largest contributors. size-limit, github.com/ai/size-limit [named expert]; web.dev "Performance budgets 101" [standard or field body]
- A large snapshot gets regenerated without review: keep snapshots short (Jest's `no-large-snapshots` default is 50 lines). Kent C. Dodds, "Effective Snapshot Testing" [named expert]; jestjs.io/docs/snapshot-testing [standard or field body]

## Removing redundant tests

- Reduce to a set that still kills every killed mutant, never to one that keeps coverage. Shi et al., FSE 2014 (mir.cs.illinois.edu/gyori/pubs/fse14reduction.pdf), 18 Java projects: keeping statement coverage cut suites 62.9% and lost up to 20.5% of killed mutants; keeping killed mutants cut about 51% and lost none. Rothermel et al., STVR 2002, lost about 48% of fault detection keeping edge coverage (the figure is from a secondary source). [named expert]
- A full test×mutant matrix in StrykerJS needs `disableBail: true` and the `json` reporter, which lists `killedBy` per mutant. A `Timeout` mutant names no killer. stryker-mutator.io/docs/stryker-js/configuration [standard or field body]
- Google, Microsoft and Meta run tests less often instead of deleting them, and none publishes a deletion with its measured catch loss (Memon et al., ICSE-SEIP 2017; Herzig et al., ICSE 2015; Machalica et al., ICSE-SEIP 2019). [named expert]
- Mutation-gated admission: Meta's ACH admits a generated test only if it catches "faults that no existing test can catch" (arXiv 2501.12862). It is the only source, so it sets no default. [named expert]

## Tools

- Runner features, Vitest 5.0.5, read 2026-10-26, and Jest 30.5.2, read 2026-10-25. Vitest: `vi.useFakeTimers`, `vi.setSystemTime`, `vi.stubEnv`, `sequence.shuffle` with `sequence.seed`, the `forks` pool. Jest: `jest.useFakeTimers`, `runOnlyPendingTimers`, `--runInBand`. vitest.dev/api/vi; vitest.dev/config/sequence; jestjs.io/docs/timer-mocks [standard or field body]
- pytest plugins that the pytest docs name: `pytest-rerunfailures` 16.7, `pytest-replay` 1.7.1, `pytest-flakefinder` 1.1.0 (re-run and reproduce), `pytest-randomly` 5.0.0, `pytest-random-order` 1.2.0 (order), `pytest-xdist` 3.8.0 (parallel); pytest 9.1.1's `monkeypatch` for environment and `PATH`. Versions read on pypi.org 2026-10-26. docs.pytest.org/en/stable/explanation/flaky.html [standard or field body]
- Detection tools from research: DeFlaker (Bell et al., ICSE 2018; github.com/gmu-swe/deflaker, no tagged release, last pushed 2021-11-09), named by the pytest docs; Shaker (CPU and memory noise, ICSME 2020; artefact github.com/STAR-RG/shaker-artifacts-icsme, no tagged release, last pushed 2021-05-28). Both read 2026-10-26. docs.pytest.org flaky page [standard or field body]; Silva et al. ICSME 2020 [named expert]
- Shell: bats-mock 1.2.5, read 2026-10-25, gives bats-core `PATH` stubs. github.com/jasonkarns/bats-mock [standard or field body]. Only its own docs vouch, so it sets no default to use it
- Claude-compatible: the Superpowers plugin (Jesse Vincent; MIT; github.com/obra/superpowers v7.0.1, read 2026-10-26) has `test-driven-development` and `systematic-debugging`, with a `condition-based-waiting.md` page: "Wait for the actual condition you care about, not a guess about how long it takes", and "Always document WHY if using arbitrary timeout" [named expert]. Simon Willison vouches for the plugin as a whole, not for this page. simonwillison.net/2025/Oct/10/superpowers/ [named expert]
- Superpowers is a full workflow plugin with always-on skills. Derived, so it sets no default [unverified]
- No MCP server for test work was found that a standard body or a named expert vouches for. Search of 2026-10-21 [unverified]
- The workflow-core plugin ships `tdd` and `diagnosing-bugs` skills. The skills' own text (what the tool does) [standard or field body]
