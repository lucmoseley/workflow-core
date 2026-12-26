import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { dir, seed, writeFile } from "./record-ruling-testkit.ts";
import { buildEntry } from "./rulings-testkit.ts";

export const ID = "R9-1";
export const ANCHOR = `ruling:${ID}`;
export const HELD = buildEntry(ID, {
	governs: ["src/old.ts", "docs/a.md#Old name", "src/kept.ts"],
	keys: ["video"],
	supersedes: ["R3"],
});

export const seedHeld = () => {
	writeFile("docs/a.md", "# New name\n");
	writeFile("src/new.ts");
	seed([buildEntry("R2"), HELD], { video: ["clip"] });
};

export const seedHeldWithout = (rel: string) => {
	seedHeld();
	fs.rmSync(path.join(dir, rel));
	execFileSync("git", ["commit", "-qam", "gone"], { cwd: dir });
};

export const buildRegister = (...governs: string[]) =>
	[buildEntry("R2"), { ...HELD, governs }]
		.map((row) => `${JSON.stringify(row)}\n`)
		.join("");
