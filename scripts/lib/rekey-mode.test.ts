import { describe, expect, it } from "vitest";
import { readRekey, resolveRekey } from "./rekey-mode.mts";
import { buildEntry } from "./rulings-testkit.ts";
import type { Lists } from "./rulings-write.mts";

const TEXTS = {
	register: `${JSON.stringify(buildEntry("R9-1", { keys: ["video"] }))}\n`,
	keys: JSON.stringify({ video: ["clip"], voice: ["audio"] }),
	retired: "",
};

const refuse = (ids: string, lists: Lists) => {
	const asked = readRekey({ "--rekey": ids }, lists);
	const got = "faults" in asked ? asked : resolveRekey("/none", TEXTS, asked);
	return "faults" in got ? got.faults.join("\n") : "";
};

describe("--rekey's refusals (#8635)", () => {
	it.each<[string, string, Lists, string]>([
		[
			"a key outside the closed list",
			"R9-1",
			{ "--add-key": ["nope"] },
			"key nope is not in .claude/rulings/keys.json",
		],
		[
			"a key the entry carries",
			"R9-1",
			{ "--add-key": ["video", "voice"] },
			"R9-1 carries key video already",
		],
		[
			"a drop of a key it does not carry",
			"R9-1",
			{ "--add-key": ["voice"], "--drop-key": ["dose"] },
			"R9-1 does not carry key dose; its keys: video",
		],
		[
			"an entry not in force",
			"R7-7",
			{ "--add-key": ["voice"] },
			"R7-7 is not an entry in force",
		],
		[
			"a key added and dropped at once",
			"R9-1",
			{ "--add-key": ["video"], "--drop-key": ["video"] },
			"video is named twice in one change",
		],
		[
			"a new key no entry takes",
			"R9-1",
			{ "--add-key": ["voice"], "--new-key": ["dose=reps"] },
			"new key dose goes on no entry",
		],
		[
			"a listed key given other synonyms",
			"R9-1",
			{ "--add-key": ["voice"], "--new-key": ["voice=sound"] },
			"key voice is in .claude/rulings/keys.json already",
		],
		[
			"a run that changes nothing",
			"R9-1",
			{},
			"--rekey takes at least one of --add-key",
		],
		[
			"another mode's flag",
			"R9-1",
			{ "--add-key": ["voice"], "--add-path": ["src/a.ts"] },
			"--rekey does not take --add-path",
		],
	])("refuses %s", (_, ids, lists, why) => {
		expect(refuse(ids, lists)).toContain(why);
	});
});
