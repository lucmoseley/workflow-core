import { CliExit, flagValue, parse } from "./cli-args.js";
import {
	buildDigest,
	fingerprintKey,
	isNotAClass,
	isSightingPost,
	type LogPorts,
	makeMissing,
	PROMOTE_AT,
	parseCloseReason,
	parseFingerprintKey,
	readFingerprint,
	reconcileCloses,
	recordSighting,
	type Sighting,
	type SubsystemMap,
	showSightings,
	subsystemOf,
	type TrackerState,
	WINDOW_DAYS,
} from "./findings-log.mts";
import { parseErrLine } from "./gh.js";
import {
	isObject,
	labelNames,
	objectOrThrow,
	objectsIn,
	stringOrEmpty,
} from "./json-shape.mts";
import { scriptPath } from "./script-path.js";

const SELF = scriptPath("findings-log.mts");
const USAGE = `usage: node ${SELF} show <file> <check> <kind>
       node ${SELF} digest
       node ${SELF} adopt <issue> --fingerprint-file <path> --fingerprint-check <name> --fingerprint-kind <kind>`;

const PRINT_FLAGS = {
	"--fingerprint-file": "value",
	"--fingerprint-check": "value",
	"--fingerprint-kind": "value",
} as const;

const SPEC = {
	usage: USAGE,
	commands: {
		show: { usage: USAGE, min: 1, max: 3 },
		digest: { usage: USAGE, max: 0 },
		adopt: { usage: USAGE, flags: PRINT_FLAGS, min: 1, max: 1 },
	},
};

interface CliPorts extends LogPorts {
	tracked: () => ReadonlySet<string>;
	subsystems: () => SubsystemMap;
	session: string | null;
}

interface Outcome {
	code: number;
	stdout: string;
	stderr: string;
}

const done = (stdout: string, code = 0, stderr = ""): Outcome => ({
	code,
	stdout,
	stderr,
});
const fail = (text: string, code = 2) =>
	done("", code, `findings-log: ${text}\n`);

const resolutionOf = (comments: unknown) =>
	objectsIn(comments)
		.map((c) => stringOrEmpty(c.body))
		.findLast((body) => !isSightingPost(body)) ?? "";

function readState(ports: CliPorts, n: number): TrackerState {
	const raw: unknown = JSON.parse(
		ports.gh([
			"issue",
			"view",
			String(n),
			"--repo",
			ports.repo,
			"--json",
			"state,stateReason,closedAt,comments",
		]),
	);
	if (!isObject(raw)) throw new Error(`gh issue view ${n} printed no object`);
	return {
		state:
			stringOrEmpty(raw.state).toLowerCase() === "closed" ? "closed" : "open",
		reason: parseCloseReason(stringOrEmpty(raw.stateReason)),
		closedAt: typeof raw.closedAt === "string" ? raw.closedAt : null,
		notAClass: isNotAClass(resolutionOf(raw.comments)),
	};
}

export function digest(ports: CliPorts): string {
	const closes = reconcileCloses(ports, (n) => readState(ports, n));
	const made = makeMissing(ports);
	const text = buildDigest(ports.store.read(ports.now()), ports.now());
	ports.store.transact(ports.now(), (_events, append) =>
		append({ type: "digested", time: new Date(ports.now()).toISOString() }),
	);
	const list = (rows: string[]) =>
		rows.length > 0 ? rows.map((r) => `- ${r}`).join("\n") : "- none";
	return `${text}\nCloses reconciled against the tracker:\n${list(closes)}\n\nPromotions found missing and made now:\n${list(made)}\n`;
}

function adopt(
	ports: CliPorts,
	issue: string,
	flags: Record<string, string | true>,
): Outcome {
	const n = Number(issue);
	if (!Number.isInteger(n) || n <= 0)
		return fail(`'${issue}' is not an issue number. ${USAGE}`);
	const print = readFingerprint(
		{
			file: flagValue(flags, "--fingerprint-file"),
			check: flagValue(flags, "--fingerprint-check"),
			kind: flagValue(flags, "--fingerprint-kind"),
		},
		ports.tracked,
	);
	if ("refusal" in print) return fail(`${print.refusal} Nothing adopted.`);
	let read: {
		title: string;
		body: string;
		createdAt: string;
		state: string;
		labels?: unknown;
	};
	try {
		const raw: unknown = JSON.parse(
			ports.gh([
				"issue",
				"view",
				String(n),
				"--repo",
				ports.repo,
				"--json",
				"title,body,labels,createdAt,state",
			]),
		);
		read = objectOrThrow(raw, `gh issue view ${n}`, {
			title: "string",
			body: "string",
			createdAt: "string",
			state: "string",
		});
	} catch (e) {
		return fail(
			`could not read #${n} (${parseErrLine(e)}). Nothing adopted.`,
			1,
		);
	}
	if (read.state.toLowerCase() !== "open")
		return fail(
			`#${n} is not open: only an open issue is adopted. Nothing adopted.`,
		);
	const key = fingerprintKey(print);
	const sighting: Sighting = {
		type: "adopted",
		fingerprint: key,
		subsystem: subsystemOf(print.file, ports.subsystems()),
		title: read.title,
		body: read.body,
		labels: labelNames(read.labels),
		declared: null,
		session: ports.session,
		source: n,
		time: read.createdAt,
	};
	const { said } = recordSighting(ports, sighting);
	try {
		ports.gh([
			"issue",
			"close",
			String(n),
			"--repo",
			ports.repo,
			"--reason",
			"not planned",
			"--comment",
			`Adopted into the findings log as \`${key}\`, one sighting dated from this issue's creation (workflow-core#8101). The log promotes the fingerprint to a ticket on sighting ${PROMOTE_AT} in ${WINDOW_DAYS} days: node ${SELF} show ${key}`,
		]);
	} catch (e) {
		return done(
			said,
			1,
			`findings-log: #${n}'s sighting is logged, but the close failed (${parseErrLine(e)}). Close it as not planned by hand; do NOT adopt it again.\n`,
		);
	}
	return done(`${said}#${n}: closed as not planned, pointing at \`${key}\`.\n`);
}

export function runFindingsLog(argv: string[], ports: CliPorts): Outcome {
	let parsed: ReturnType<typeof parse>;
	try {
		parsed = parse(argv, SPEC);
	} catch (e) {
		if (!(e instanceof CliExit)) throw e;
		return e.code === 0 ? done(e.text) : done("", e.code, e.text);
	}
	const { command, positionals, flags } = parsed;
	if (command === "show") {
		const print = parseFingerprintKey(positionals.join(" "));
		if (print === null)
			return fail(
				`'${positionals.join(" ")}' is not a fingerprint: <file> <check> <kind>.`,
			);
		return done(
			showSightings(ports.store.read(ports.now()), fingerprintKey(print)),
		);
	}
	if (command === "digest") return done(digest(ports));
	if (command === "adopt") return adopt(ports, positionals[0] ?? "", flags);
	return fail(USAGE);
}
