import fs from "node:fs";
import path from "node:path";
import { runInProcess } from "./run-in-process.js";

const CHECK_GATES = path.resolve(__dirname, "..", "check-gates.js");

const bodyFile = (dir: string) => path.join(dir, "ticket-body.txt");

export const STORED_BODY_ROUTES = `if (fs.existsSync(at("ticket-body.txt"))) {
	const body = fs.readFileSync(at("ticket-body.txt"), "utf8");
	if (argv[0] === "issue" && argv[1] === "view") {
		out(argv.includes("--jq") ? body : JSON.stringify({ body }));
		exit(0);
	}
	if (argv[0] === "issue" && argv[1] === "edit") {
		fs.copyFileSync(argv[argv.indexOf("--body-file") + 1], at("ticket-body.txt"));
		exit(0);
	}
	if (argv[0] === "api" && /\\/issues\\/\\d+$/.test(argv[1])) {
		out(JSON.stringify({ number: Number(argv[1].split("/").at(-1)), state: "open", body }));
		exit(0);
	}
}`;

export function storeTicketBody(dir: string) {
	fs.writeFileSync(bodyFile(dir), "an older body");
	return () => fs.readFileSync(bodyFile(dir), "utf8");
}

export function linkProgram(repo: string, script: string) {
	const linked = path.join(repo, "scripts", path.basename(script));
	fs.mkdirSync(path.dirname(linked), { recursive: true });
	fs.symlinkSync(script, linked);
}

export function readGate(repo: string, ticket: number): string {
	const r = runInProcess(CHECK_GATES, ["--issue", String(ticket)], {
		cwd: repo,
		env: { ...process.env, CLAUDE_PROJECT_DIR: repo },
	});
	return `${r.stdout}${r.stderr}`;
}
