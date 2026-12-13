import path from "node:path";
import { fillRunReport } from "./lib/suite-handoff.js";
import {
	createTimings,
	notRunIds,
	TIMINGS_ENV,
} from "./lib/test-file-timings.js";
import {
	beat,
	begin,
	enter,
	leave,
	schedule,
	tearingDown,
} from "./lib/test-inflight.js";

type SlowFile = import("./lib/test-file-timings.js").SlowFile;

interface TaskLike {
	type?: string;
	name?: string;
	parent?: TaskLike;
}

interface CaseLike extends TaskLike {
	result: () => { state: string };
}

interface ModuleLike {
	moduleId?: string;
	children?: {
		allTests: () => Iterable<CaseLike>;
	};
}

function titlesOf(test: CaseLike): string[] {
	const titles = [String(test.name ?? "")];
	for (let at = test.parent; at?.type === "suite"; at = at.parent)
		titles.unshift(String(at.name ?? ""));
	return titles;
}

const notRunIn = (module: ModuleLike): string[] =>
	notRunIds(
		Array.from(module?.children?.allTests() ?? [], (t) => ({
			titles: titlesOf(t),
			state: t.result().state,
		})),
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
		this.timings.end(module?.moduleId, performance.now(), notRunIn(module));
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
		tearingDown(this.root, "the reporters' end of run");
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
