import fs from "node:fs";
import path from "node:path";
import { isCoreHost } from "./plugin-state.js";
import { caught } from "./caught.js";
import { CORE_DOCS } from "./core-docs.js";
import { COPIES_IF_HELD, HELPERS } from "./core-helpers.mts";
import { normaliseFile } from "./findings-log.mts";
import { findingsLogFile } from "./findings-log-store.mts";
import { homeDir } from "./home-path.js";
import { hostRoot } from "./host-root.js";
import { relativeUnder } from "./is-under.mts";
import { readAdopterCheckouts } from "./refill-repos.js";
import { readTracker } from "./repo-tracker.mts";
import { coreRoot } from "./script-path.js";

export interface CoreRoute {
	file: string;
	repo: string;
	root: string;
	feltIn: string;
}

const COPIES: ReadonlySet<string> = new Set([
	...HELPERS,
	...COPIES_IF_HELD,
	...CORE_DOCS,
]);

function shippedPath(core: string, file: string): string | null {
	const rel = path.isAbsolute(file)
		? relativeUnder(core, file)
		: relativeUnder(core, path.join(core, file));
	if (!rel || /^(\.git|node_modules|\.claude\/(tmp|worktrees))\//.test(rel))
		return null;
	const shipped = fs.statSync(path.join(core, rel), { throwIfNoEntry: false });
	return shipped?.isFile() ? rel : null;
}

function prepareLog(log: string): string | null {
	try {
		fs.mkdirSync(path.dirname(log), { recursive: true });
		fs.accessSync(
			fs.existsSync(log) ? log : path.dirname(log),
			fs.constants.W_OK,
		);
		return null;
	} catch (e) {
		return caught(e).message;
	}
}

function coreCheckout(home: string) {
	const found = readAdopterCheckouts(home)
		.included.filter((r) => isCoreHost(r))
		.flatMap((r) => {
			const { tracker } = readTracker(r);
			return tracker === null ? [] : [{ root: fs.realpathSync(r), tracker }];
		});
	return (
		found.find((c) =>
			fs.existsSync(findingsLogFile(c.tracker, c.root)),
		) ?? found[0]
	);
}

export function readCoreRoute(
	given: string,
	{
		tracked,
		here = hostRoot(),
		core = coreRoot(),
		home = homeDir(),
	}: {
		tracked: () => ReadonlySet<string>;
		here?: string;
		core?: string;
		home?: string;
	},
): CoreRoute | { refusal: string } | null {
	if (isCoreHost(here)) return null;
	const file = shippedPath(core, normaliseFile(given));
	if (file === null || (tracked().has(file) && !COPIES.has(file))) return null;
	const nowhere = (why: string) => ({
		refusal: `'${file}' is workflow-core's file, so its sighting goes to the core's findings log, and ${why}.`,
	});
	const found = coreCheckout(home);
	if (found === undefined)
		return nowhere(
			`this machine has no workflow-core checkout in ${home} whose log to write to`,
		);
	const unwritable = prepareLog(findingsLogFile(found.tracker, found.root));
	if (unwritable !== null)
		return nowhere(`that log cannot be written (${unwritable})`);
	return {
		file,
		repo: found.tracker,
		root: found.root,
		feltIn: path.basename(here),
	};
}
