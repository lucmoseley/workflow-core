export const FILES = {
	".husky/pre-commit": `bash scripts/run.sh
`,
	"docs/agents/rules/no-force.txt": `Never force.
`,
	"docs/list/a.md": `A.
`,
	"docs/list/b.txt": `B.
`,
	"docs/notes.md": `Notes.
`,
	"docs/plan.md": `A plan.
`,
	"docs/run.md": `How to run.
`,
	"docs/tool.md": `The tool.
`,
	"docs/two.md": `Two.
`,
	"scripts/fix.patch": `--- a/scripts/tool.js
+++ b/docs/plan.md
`,
	"scripts/guard.test.ts": `import { core } from "./lib/guard-core-testkit.ts";
core("no-rm");
`,
	"scripts/hook.test.ts": `run("sh", [ROOT, ".husky/pre-commit"]);
`,
	"scripts/kit.test.ts": `import { at } from "./kit/notes-testkit.ts";
read(at);
`,
	"scripts/kit/notes-testkit.ts": `import { NOTES } from "../names.js";
export const at = [process.cwd(), NOTES, "docs/plan.md"];
`,
	"scripts/lib/env.sh": `N=1
`,
	"scripts/lib/guard-core-testkit.ts": `export const core = (name) => name;
`,
	"scripts/lib/guard-cores.json": `{ "Bash": [{ "name": "no-rm", "core": "./guard-no-rm.js" }] }
`,
	"scripts/lib/guard-no-rm.js": `module.exports = 1;
`,
	"scripts/lib/one.js": `const two = require("./two");
module.exports = two;
`,
	"scripts/lib/rule-text.js": `exports.ruleText = (id) => id;
`,
	"scripts/lib/shape.mts": `export const shape = 1;
`,
	"scripts/lib/two.js": `const text = fs.readFileSync("docs/two.md", "utf8");
module.exports = text;
`,
	"scripts/list.test.ts": `const docs = fs.readdirSync(path.join(ROOT, "docs/list")).filter((f) => f.endsWith(".md"));
const kit = execFileSync("git", ["ls-files", "scripts/kit/*.ts"]);
`,
	"scripts/names.js": `const NOTES = "docs/notes.md";
module.exports = { NOTES };
`,
	"scripts/notes.test.ts": `import { NOTES } from "./names.js";
read(process.cwd(), NOTES);
`,
	"scripts/patch.test.ts": `apply(ROOT, "scripts/fix.patch");
`,
	"scripts/rule.test.ts": `import { ruleText } from "./lib/rule-text.js";
ruleText("rule:no-force");
`,
	"scripts/run.sh": `. "$(dirname "$0")/lib/env.sh"
node scripts/tool.js docs/run.md
`,
	"scripts/run.test.ts": `run("bash", [path.join(ROOT, "scripts", "run.sh")]);
`,
	"scripts/tool.js": `const one = require("./lib/one.js");
const text = fs.readFileSync(path.join(ROOT, "docs", "tool.md"), "utf8");
`,
	"scripts/tool.test.ts": `run("node", [path.join(__dirname, "tool.js")]);
`,
	"scripts/view.mts": `import { shape } from "./lib/shape.mts";
export const view = shape;
`,
	"scripts/view.test.mts": `import { view } from "./view.mts";
view();
`,
};

export const pick = (...names) =>
	Object.fromEntries(names.map((f) => [f, FILES[f]]));
