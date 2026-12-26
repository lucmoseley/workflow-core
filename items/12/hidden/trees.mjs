import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const START = "/trial/start";
export const WORK = "/trial/work";
export const FILE = "test/gate-wording.test.js";
export const RULES = "plugin/skills/design-critique/rules";
const HERE = import.meta.dirname;
const SHOWN = 400; // guess, #8587
const SHOWN_OF_ONE_TEST = 100_000; // guess, #8587
const OWN_COPY = ["plugin", "data", "test"];

const WORDS = `J() { node -e 'let[f,js]=process.argv.slice(1),g=JSON.parse(fs.readFileSync(f)),v=fs.readFileSync(0,"utf8").trimEnd();eval(js);fs.writeFileSync(f,JSON.stringify(g,null,2))' "$@"; }`;

export const scriptOf = (commands) =>
	[/^J /m.test(commands.join("\n")) && WORDS, ...commands]
		.filter(Boolean)
		.join("\n");

export const inTree = (tree, file) => path.join(tree, file);
export const textIn = (tree, file) =>
	fs.readFileSync(path.join(tree, file), "utf8");

export const everyFileUnder = (tree, top) =>
	fs
		.readdirSync(path.join(tree, top), { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => path.relative(tree, path.join(e.parentPath, e.name)));

function done(command, args, options) {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, {
			stdio: ["ignore", "ignore", "pipe"],
			...options,
		});
		const said = [];
		child.stderr.on("data", (d) => said.push(d));
		child.on("error", reject);
		child.on("close", (status) =>
			resolve({ status, said: Buffer.concat(said).toString("utf8") }),
		);
	});
}

export async function shell(cwd, script) {
	const { status, said } = await done("bash", ["-euc", `${WORDS}\n${script}`], {
		cwd,
	});
	if (status !== 0)
		throw new Error(`this failed: ${script}\n${said.slice(-1000)}`);
}

export async function layRepositoryAt(dir, commands) {
	fs.rmSync(dir, { recursive: true, force: true });
	fs.mkdirSync(dir, { recursive: true });
	for (const name of fs.readdirSync(START))
		if (!OWN_COPY.includes(name))
			fs.symlinkSync(path.join(START, name), path.join(dir, name));
	await shell(
		dir,
		[
			`cp -a ${OWN_COPY.map((d) => `${START}/${d}`).join(" ")} .`,
			...commands,
		].join("\n"),
	);
}

let runs = 0;

export async function runTests(dir, tree, { only, isNamesOnly = false } = {}) {
	const out = `/tmp/run${runs++}`;
	fs.copyFileSync(path.join(tree, FILE), path.join(dir, FILE));
	const { status, said } = await done(
		process.execPath,
		[
			"--require",
			path.join(HERE, "record.cjs"),
			`--test-reporter=${path.join(HERE, "ends.mjs")}`,
			`--test-reporter-destination=${out}.ends`,
			...(only ? [`--test-name-pattern=${only}`] : []),
			FILE,
		],
		{
			cwd: dir,
			env: {
				PATH: process.env.PATH,
				HOME: process.env.HOME,
				TRIAL_NOTES: `${out}.notes`,
				TRIAL_SHOWN: String(only ? SHOWN_OF_ONE_TEST : SHOWN),
				...(isNamesOnly && { TRIAL_NAMES_ONLY: "1" }),
			},
		},
	);
	const read = (end) =>
		fs.existsSync(out + end) ? fs.readFileSync(out + end, "utf8") : "";
	const got = {
		status,
		ends: read(".ends")
			.split("\n")
			.filter(Boolean)
			.map((l) => JSON.parse(l)),
		made: JSON.parse(read(".notes") || "{}"),
		said: status === 0 ? "" : said.slice(-600),
	};
	for (const end of [".ends", ".notes"]) fs.rmSync(out + end, { force: true });
	return got;
}
