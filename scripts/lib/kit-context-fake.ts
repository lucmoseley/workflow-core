import { fakeTreeClassifier } from "./git-tree-fake.js";
import type { KitContext } from "./kit-context.js";
import { noop } from "./noop.js";
import { readRuleText } from "./rule-text.js";

export function fakeKitContext<P extends object = object>(
	over: Partial<KitContext> & P = {} as P,
): KitContext & P {
	return {
		cwd: undefined,
		fallbackCwd: "/repo",
		vars: {},
		isDir: () => false,
		statKind: () => "absent",
		moduleOn: () => false,
		treeClass: fakeTreeClassifier({}),
		log: noop,
		told: () => false,
		readLatch: () => null,
		input: {},
		tool: "Bash",
		response: undefined,
		key: { agent: "main", sid: "s-fake" },
		agent: "",
		agentLabel: "main",
		permissionMode: undefined,
		promptId: undefined,
		ruleText: readRuleText,
		corePaths: (text) => text,
		scriptPath: (name) => `scripts/${name}`,
		docPath: (name) => `docs/${name}`,
		...over,
	};
}
