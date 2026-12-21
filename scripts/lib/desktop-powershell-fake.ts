import fs from "node:fs";
import path from "node:path";
import type { Executor } from "./desktop-executor.mts";
import { writeFakeBin } from "./fake-bin.ts";
import { isStrings } from "./json-shape.mts";
import { readJsonl } from "./jsonl.js";
import { noop } from "./noop.js";
import { shellQuote } from "./sh-quote.mts";
import { writeWslpath } from "./wslpath-fake.ts";

type Reply = Record<string, unknown>;
type ExecutorReply = Awaited<ReturnType<Executor["call"]>>;

export interface DesktopScenario {
	dpiUnaware: Reply;
	dpiAware: Reply;
	captureUnaware: Reply;
	captureAware: Reply;
	replies?: Record<string, Reply>;
}

export function answerDesktop(
	scenario: DesktopScenario,
	state: { aware: boolean },
	req: Reply,
): ExecutorReply {
	if (req.op === "dpi") {
		if (req.set) state.aware = true;
		return {
			ok: true,
			...(state.aware ? scenario.dpiAware : scenario.dpiUnaware),
		};
	}
	if (req.op === "capture")
		return {
			ok: true,
			...(state.aware ? scenario.captureAware : scenario.captureUnaware),
		};
	if (req.op === "echo") return { ok: true, text: req.text };
	const reply = scenario.replies?.[String(req.op)];
	return reply
		? { ok: true, ...reply }
		: { ok: false, error: `no op ${req.op}` };
}

const FAKE = `
const fs = require("node:fs");
const readline = require("node:readline");
const [scenarioFile, requestsFile, ...argv] = process.argv.slice(2);
const want = ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "-"];
const at = argv.indexOf("-Argv");
const relayed = at === -1 ? null : JSON.parse(Buffer.from(argv[at + 1], "base64").toString("utf8"));
if (JSON.stringify(relayed) !== JSON.stringify(want)) {
	process.stderr.write("fake powershell.exe: unexpected argv " + JSON.stringify(argv) + "\\n");
	process.exit(64);
}
const scenario = JSON.parse(fs.readFileSync(scenarioFile, "utf8"));
const END = "@@wfc-desktop-end@@";
const state = { aware: false };
const answerDesktop = ${answerDesktop.toString()};
const out = (s) => process.stdout.write(s + "\\r\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
	if (/^try \\{ \\. \\(\\[scriptblock\\]::Create\\(\\[Text\\.Encoding\\]::UTF8\\.GetString\\(\\[Convert\\]::FromBase64String\\('[A-Za-z0-9+/=]+'\\)\\)\\)\\) \\} catch \\{/.test(line)) return out(END);
	const m = /^Invoke-Wfc '([A-Za-z0-9+/=]*)'$/.exec(line);
	if (!m) {
		process.stderr.write("fake powershell.exe: a line ran as code: " + line + "\\n");
		process.exit(65);
	}
	const req = JSON.parse(Buffer.from(m[1], "base64").toString("utf8"));
	fs.appendFileSync(requestsFile, JSON.stringify(req) + "\\n");
	out(JSON.stringify(answerDesktop(scenario, state, req)));
	out(END);
});
`;

export function writeDesktopPowershell(dir: string, scenario: DesktopScenario) {
	fs.mkdirSync(dir, { recursive: true });
	const scenarioFile = path.join(dir, "desktop-scenario.json");
	const requests = path.join(dir, "desktop-requests.jsonl");
	const program = path.join(dir, "desktop-powershell-fake.cjs");
	fs.writeFileSync(scenarioFile, JSON.stringify(scenario));
	fs.writeFileSync(program, FAKE);
	const bin = writeFakeBin(
		dir,
		"powershell.exe",
		`exec node ${shellQuote(program)} ${shellQuote(scenarioFile)} ${shellQuote(requests)} "$@"`,
	);
	const wslpath = writeWslpath(dir);
	const readRequests = (): Record<string, unknown>[] =>
		readJsonl(requests)?.rows ?? [];
	return { bin, wslpath, readRequests };
}

export function fakeDesktopExecutor(
	scenario: DesktopScenario,
	answers: Record<string, (q: Reply) => Reply> = {},
) {
	const requests: Reply[] = [];
	const state = { aware: false };
	const executor: Executor = {
		async call(q) {
			requests.push(q);
			const fn = answers[String(q.op)];
			return fn ? { ok: true, ...fn(q) } : answerDesktop(scenario, state, q);
		},
		close: noop,
	};
	return { requests, executor };
}

export function relayedArgv(args: string[]): string[] | null {
	const at = args.indexOf("-Argv");
	const encoded = at === -1 ? undefined : args[at + 1];
	if (encoded === undefined) return null;
	const argv: unknown = JSON.parse(
		Buffer.from(encoded, "base64").toString("utf8"),
	);
	return isStrings(argv) ? argv : null;
}
