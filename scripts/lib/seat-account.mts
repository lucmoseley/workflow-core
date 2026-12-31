import fs from "node:fs";
import type { ConfigDirValue } from "./config-dir.js";
import { seatConfigJsonsNewestFirst } from "./config-dir.js";
import { asObject } from "./json-shape.mts";

export function readSeatAccount(seat: ConfigDirValue): string | null {
	for (const file of seatConfigJsonsNewestFirst(seat)) {
		const email = accountIn(file);
		if (email !== null) return email;
	}
	return null;
}

function accountIn(file: string): string | null {
	try {
		const parsed = asObject(JSON.parse(fs.readFileSync(file, "utf8")));
		const email = asObject(parsed?.oauthAccount)?.emailAddress;
		return typeof email === "string" ? email : null;
	} catch {
		return null;
	}
}
