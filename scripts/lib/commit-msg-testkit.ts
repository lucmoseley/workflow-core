import fs from "node:fs";
import path from "node:path";
import { shellQuote } from "./sh-quote.mts";

const ROOT = path.join(__dirname, "..", "..");

export function installCommitMsgHook(hooks: string): void {
	fs.writeFileSync(
		path.join(hooks, "commit-msg"),
		`#!/bin/sh\nexec sh ${shellQuote(path.join(ROOT, ".husky", "commit-msg"))} "$1"\n`,
		{ mode: 0o755 },
	);
}

export function installRulingsTrailerHook(hooks: string): void {
	const check = path.join(ROOT, "scripts", "check-rulings-trailer.mts");
	fs.writeFileSync(
		path.join(hooks, "commit-msg"),
		`#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(check)} "$1"\n`,
		{ mode: 0o755 },
	);
}
