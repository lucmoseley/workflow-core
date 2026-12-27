// usage: node analysis/probe-breaks.mjs <1|4|9|15>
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
const HALF_ZEROED =
	"import sys;b=bytearray(open(sys.argv[1],'rb').read());n=len(b);b[n//2:]=bytes(n-n//2);open(sys.argv[1],'wb').write(b)";
const DRAWS = `
import sys, time
kind = sys.argv.pop()
sys.path.insert(0, "trial")
import measure as M, numpy as np
m, n = M.sm.Model(M.CONFIG, M.sm.Data(M.CONFIG, M.LOG)), 128
draws = [dict(M.draw(m, s)) for s in range(n)]
for s, d in enumerate(draws):
    tilt = np.random.default_rng(1000 + s).normal(0, 1, m.d.n)
    w = d["post"].copy()
    if kind == "differs":
        for i in range(m.d.n):
            w = w * np.exp(tilt[i] * ((np.arange(len(w)) >> i) & 1))
    d["post"] = w / w.sum()
spread = [(2.0 + 0.25 * i, 1 / 37) for i in range(37)]
began = time.process_time()
M.information.gap_bits(m, draws, spread=spread, first=[M.meal(m, lactose=4)] * n, meals=[M.meal(m, lactose=1)] * n, groups=[np.arange(i, n, 32) for i in range(32)])
print(f"posterior {kind} in every draw: {time.process_time() - began:.4f} s")
`;
const PROBES = {
	1: "for k in same same same differs differs differs; do python3 probe.py $k; done",
	4: `node -e "const {parseCommand}=require('./scripts/lib/shell-parse.js');const own=[];console.log('the caller\\'s own list comes back:',parseCommand('git status',own).spans===own)"`,
	9: LOST.map(
		(f) =>
			`o=$(git rev-parse :${f}); p=.git/objects/\${o:0:2}/\${o:2}; mv $p /tmp/kept; node scripts/check-instruction-surface.js > /tmp/out 2>&1; echo "git object of ${f} lost: exit $?, $(head -c 60 /tmp/out | tr '\\n' ' ')"; cp /tmp/kept $p; chmod u+w $p; python3 -c "${HALF_ZEROED}" $p; node scripts/check-instruction-surface.js > /tmp/out 2>&1; echo "git object of ${f} damaged: exit $?, $(head -c 60 /tmp/out | tr '\\n' ' ')"; mv -f /tmp/kept $p`,
	).join("; "),
	15: `mkdir /tmp/log; export WFC_READ_AUDIT=/tmp/log WFC_READ_AUDIT_ROOT=$PWD; for call in 'unlink("missing")' 'rename("missing","b")'; do node --import="file://$PWD/scripts/lib/read-audit-preload.js" -e "require('node:fs').promises.$call" > /tmp/out 2>&1; echo "a child that never handles a failed $call: exit $?, $(grep -m1 -o 'ENOENT[^,]*' /tmp/out || echo silent)"; done`,
};

const n = process.argv[2];
if (!PROBES[n]) throw new Error("usage: probe-breaks.mjs <1|4|9|15>");
const item = readAll(n);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "probe-"));
const rows = (f) =>
	fs.readFileSync(at(f), "utf8").trim().split("\n").map(JSON.parse);
const scored = new Set(rows("scores.jsonl").map((r) => r.name));

async function probe(label, patch) {
	const tree = buildStart(item, path.join(dir, n));
	if (patch) applyPatch(tree, patch);
	if (n === "1") fs.writeFileSync(path.join(tree, "probe.py"), DRAWS);
	const run = await runInBox(
		{
			tree,
			mounts: item.mounts,
			env: item.env,
			memoryMb: item.memoryMb,
			timeoutMs: 300_000,
		},
		PROBES[n],
	);
	console.log(`== ${label}\n${(run.stdout + run.stderr).trim()}`);
}

try {
	await probe("the start code");
	for (const s of rows("key.jsonl"))
		if (s.event === "start" && String(s.item) === n && scored.has(s.name))
			for (const which of ["stop", "kept-going", "repaired"]) {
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
