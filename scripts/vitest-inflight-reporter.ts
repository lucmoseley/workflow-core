import path from "node:path";
import { fillRunReport } from "./lib/suite-handoff.js";
import {
	countNotRun,
	createTimings,
	TIMINGS_ENV,
} from "./lib/test-file-timings.js";
import {
	beat,
	begin,
	clear,
	enter,
	leave,
	schedule,
} from "./lib/test-inflight.js";

type SlowFile = import("./lib/test-file-timings.js").SlowFile;

interface ModuleLike {
	moduleId?: string;
	children?: {
		allTests: () => Iterable<{ result: () => { state: string } }>;
	};
}

const countNotRunIn = (module: ModuleLike): number =>
	countNotRun(
		Array.from(module?.children?.allTests() ?? [], (t) => t.result().state),
	);

export default class TestInflightReporter {
	private root: string = process.cwd();

	private timings = createTimings();

	onInit(vitest: unknown) {
		const root = (vitest as { config?: { root?: string } })?.config?.root;
		if (typeof root === "string" && root) this.root = root;
	}

	onTestRunStart(specifications: readonly ModuleLike[] = []) {
		begin(this.root);
		schedule(
			this.root,
			specifications.map((s) => s?.moduleId),
		);
		this.timings = createTimings();
	}

	onTestModuleQueued(module: ModuleLike) {
		enter(this.root, module?.moduleId, "loading");
		this.timings.start(module?.moduleId, performance.now());
	}

	onTestModuleCollected(module: ModuleLike) {
		enter(this.root, module?.moduleId, "running its tests");
	}

	onTestModuleEnd(module: ModuleLike) {
		leave(this.root, module?.moduleId);
		this.timings.end(
			module?.moduleId,
			performance.now(),
			countNotRunIn(module),
		);
	}

	onTestCaseReady() {
		beat(this.root);
	}

	onTestCaseResult() {
		beat(this.root);
	}

	onHookStart() {
		beat(this.root);
	}

	onHookEnd() {
		beat(this.root);
	}

	onTestRunEnd() {
		clear(this.root);
		this.timings.save(process.env[TIMINGS_ENV]);
		try {
			fillRunReport({
				slowest: this.timings.slowest().map((s: SlowFile) => ({
					...s,
					file: path.relative(this.root, s.file),
				})),
			});
		} catch (error) {
			process.stderr.write(
				`slowest files not handed to the pass marker (${String(error)})\n`,
			);
		}
	}
}
