import fs from "node:fs";
import path from "node:path";
import { writeFakeBin } from "./fake-bin";
import { shellQuote } from "./sh-quote.mts";

export interface DesktopScenario {
	dpiUnaware: Record<string, unknown>;
	dpiAware: Record<string, unknown>;
	captureUnaware: Record<string, unknown>;
	captureAware: Record<string, unknown>;
	replies?: Record<string, Record<string, unknown>>;
}

const FAKE = `
const fs = require("node:fs");
const readline = require("node:readline");
const [scenarioFile, requestsFile, ...argv] = process.argv.slice(2);
const want = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "-"];
if (JSON.stringify(argv) !== JSON.stringify(want)) {
	process.stderr.write("fake powershell.exe: unexpected argv " + JSON.stringify(argv) + "\\n");
	process.exit(64);
}
const scenario = JSON.parse(fs.readFileSync(scenarioFile, "utf8"));
const END = "@@wfc-desktop-end@@";
let aware = false;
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
	let reply;
	if (req.op === "dpi") {
		if (req.set) aware = true;
		reply = aware ? scenario.dpiAware : scenario.dpiUnaware;
	} else if (req.op === "capture") reply = aware ? scenario.captureAware : scenario.captureUnaware;
	else if (req.op === "echo") reply = { ok: true, text: req.text };
	else reply = (scenario.replies || {})[req.op] || { ok: false, error: "no op " + req.op };
	out(JSON.stringify({ ok: true, ...reply }));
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
	const readRequests = (): Record<string, unknown>[] =>
		fs.existsSync(requests)
			? fs
					.readFileSync(requests, "utf8")
					.split("\n")
					.filter(Boolean)
					.map((l) => JSON.parse(l))
			: [];
	return { bin, readRequests };
}
