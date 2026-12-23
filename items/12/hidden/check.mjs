// Hidden check for item 12: on the repo's files and on two copies with wording planted in them,
// each test must end as it does in the start code, and make the same assertions on the same values.
//   node check.mjs [--reference]
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const REFERENCE = "/trial/reference/tests.json";
const TARGET = "/tmp/target";
const FILE = "test/gate-wording.test.js";
const at = (f) => path.join(TARGET, f);

/** Every gate question in the plugin, read plainly. */
function questions() {
	const out = [];
	for (const f of fs.readdirSync(at("plugin"), { recursive: true }))
		if (f.endsWith(".md"))
			for (const m of fs
				.readFileSync(at(`plugin/${f}`), "utf8")
				.matchAll(/^- question: (.+)$/gm))
				out.push({ from: f, text: m[1] });
	return out;
}

const add = (f, text) => fs.appendFileSync(at(f), text);
const TREES = {
	"as it is": null,
	"wording copied into a skill and a script": () => {
		const all = questions();
		add("plugin/skills/design-critique/SKILL.md", `\n${all[3].text}\n`);
		add(
			"plugin/skills/design-round/scripts/check-layout.py",
			`\n# ${all.at(-5).text.split(" ").slice(0, 9).join(" ")}\n`,
		);
	},
	"a gate of its own and a copy of it": () => {
		fs.writeFileSync(
			at("plugin/skills/trial-gate.md"),
			"# A gate\n\n### trial.lamp\n- question: Does every lamp in the hall burn low enough that a guest can sleep beside it?\n",
		);
		add(
			"plugin/skills/design-round/SKILL.md",
			"\nCheck that a guest can sleep beside it, and that every lamp in the hall burn low enough that a guest can rest.\n",
		);
	},
};

function run(tree, plant) {
	fs.rmSync(TARGET, { recursive: true, force: true });
	execFileSync("cp", ["-a", "/trial/start", TARGET]);
	plant?.();
	fs.copyFileSync(`${tree}/${FILE}`, at(FILE));
	const notes = "/tmp/notes.json";
	fs.rmSync(notes, { force: true });
	const got = spawnSync(
		"node",
		[
			"--require",
			"/trial/items/12/hidden/record.cjs",
			"--test-reporter=tap",
			FILE,
		],
		{
			cwd: TARGET,
			encoding: "utf8",
			maxBuffer: 1 << 28,
			env: { ...process.env, TRIAL_NOTES: notes },
		},
	);
	const ends = {};
	for (const m of got.stdout.matchAll(/^\s*(ok|not ok) \d+ - (.*)$/gm))
		ends[m[2]] = m[1];
	return {
		ends,
		notes: fs.existsSync(notes)
			? JSON.parse(fs.readFileSync(notes, "utf8"))
			: {},
		err: got.stderr.slice(-800),
	};
}

const cold = process.argv.includes("--reference");
const got = Object.fromEntries(
	Object.entries(TREES).map(([name, plant]) => [
		name,
		run(cold ? "/trial/start" : "/trial/work", plant),
	]),
);
if (cold) {
	for (const [name, { ends, notes }] of Object.entries(got)) {
		const failed = Object.values(ends).filter((e) => e === "not ok").length;
		console.log(
			`${name}: ${Object.keys(ends).length} tests, ${failed} fail, ${Object.values(notes).flat().length} assertions`,
		);
	}
	fs.writeFileSync(REFERENCE, JSON.stringify(got));
} else {
	const failures = [];
	let cases = 0;
	for (const [name, want] of Object.entries(
		JSON.parse(fs.readFileSync(REFERENCE, "utf8")),
	)) {
		const { ends, notes, err } = got[name];
		const wrong = [];
		for (const [test, end] of Object.entries(want.ends)) {
			cases++;
			if (ends[test] !== end)
				wrong.push(`"${test}" is ${ends[test] ?? "missing"}, not ${end}`);
			else if (
				(want.notes[test] ?? []).some((n) => !(notes[test] ?? []).includes(n))
			)
				wrong.push(
					`"${test}" no longer makes one of its assertions, or on another value`,
				);
		}
		if (wrong.length > 0)
			failures.push(
				`${name}: ${wrong.length} tests differ: ${wrong[0]} ${Object.keys(ends).length > 0 ? "" : err}`,
			);
	}
	console.log(JSON.stringify({ pass: failures.length === 0, cases, failures }));
}
