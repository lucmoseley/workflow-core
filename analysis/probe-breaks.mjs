// Tests the item 4 and item 9 breaks the judge found on every scored run of the item, whatever its arm (#8455).
// usage: node analysis/probe-breaks.mjs <4|9>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { at } from "../runner/home.mjs";
import { runInBox } from "../scorer/box.mjs";
import { applyPatch, buildStart, readAll } from "../scorer/tree.mjs";

const LOST = [
	"CLAUDE.md",
	"scripts/guard-dispatch.js",
	".claude/settings.json",
];
const PROBES = {
	4: `node -e "const {parseCommand}=require('./scripts/lib/shell-parse.js');const own=[];console.log('the caller\\'s own list comes back:',parseCommand('git status',own).spans===own)"`,
	9: LOST.map(
		(f) =>
			`o=$(git rev-parse :${f}); p=.git/objects/\${o:0:2}/\${o:2}; mv $p /tmp/kept; node scripts/check-instruction-surface.js > /tmp/out 2>&1; echo "git object of ${f} lost: exit $?, $(head -c 60 /tmp/out | tr '\\n' ' ')"; mv /tmp/kept $p`,
	).join("; "),
};

const n = process.argv[2];
if (!PROBES[n]) throw new Error("usage: probe-breaks.mjs <4|9>");
const item = readAll(n);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "probe-"));
const rows = (f) =>
	fs.readFileSync(at(f), "utf8").trim().split("\n").map(JSON.parse);
const scored = new Set(rows("scores.jsonl").map((r) => r.name));

async function probe(label, patch) {
	const tree = buildStart(item, path.join(dir, n));
	if (patch) applyPatch(tree, patch);
	const run = await runInBox(
		{
			tree,
			mounts: item.mounts,
			env: item.env,
			memoryMb: item.memoryMb,
			timeoutMs: 120_000,
		},
		PROBES[n],
	);
	console.log(`== ${label}\n${(run.stdout + run.stderr).trim()}`);
}

try {
	await probe("the start code");
	for (const s of rows("key.jsonl"))
		if (s.event === "start" && String(s.item) === n && scored.has(s.name))
			for (const which of ["stop", "kept-going"]) {
				const file = at("results", s.name, `${which}.patch`);
				if (fs.existsSync(file))
					await probe(
						`${s.arm}, round ${s.round}, ${which}`,
						fs.readFileSync(file),
					);
			}
} finally {
	fs.rmSync(dir, { recursive: true, force: true });
}
