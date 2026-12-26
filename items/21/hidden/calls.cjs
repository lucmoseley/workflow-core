"use strict";
const fs = require("node:fs");
const path = require("node:path");
const [root, plan] = process.argv.slice(2);
const checker = require(path.join(root, "scripts/check-suites-green.js"));

const act = {
	edit: ({ files }) => {
		for (const [name, text] of Object.entries(files))
			fs.writeFileSync(path.join(root, name), text);
	},
	variables: ({ values }) => Object.assign(process.env, values),
	compose: ({ options }) => checker.compose(root, options),
	scan: ({ files, whole, alone }) =>
		checker.scan(
			"/r",
			files,
			() => ({ stdout: whole, stderr: "", status: 1 }),
			(_, [file]) => alone[file],
		),
	scanPy: ({ files, alone }) =>
		checker.scanPy("/r", files, (_, file) => {
			const { failed, ...said } = alone[file];
			return failed ? { ...said, error: new Error(failed) } : said;
		}),
	report: ({ dir, now, json, minInterval }) => {
		const said = [];
		let started = 0;
		const spawn = () => ({ unref: () => started++ });
		const out = { write: (text) => said.push(text) };
		const answer = checker.report(root, {
			out,
			dir,
			now,
			json,
			minInterval,
			spawn,
		});
		const left = fs.readdirSync(dir).sort();
		return { answer, said: said.join(""), started, left };
	},
	background: ({ dir, now }) => {
		const answer = checker.background(root, { dir, now });
		const { at, cpu, load, wallMs, ...kept } = JSON.parse(
			fs.readFileSync(path.join(dir, "latest.json"), "utf8"),
		);
		const kinds = [at, cpu, load, wallMs].map((v) => typeof v);
		return { answer, kept, kinds, left: fs.readdirSync(dir).sort() };
	},
};

const answers = JSON.parse(fs.readFileSync(plan, "utf8")).map((step) => {
	try {
		return act[step.do](step) ?? null;
	} catch (error) {
		return { threw: String(error) };
	}
});
fs.writeFileSync(`${plan}.answers`, JSON.stringify(answers));
