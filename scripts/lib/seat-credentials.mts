import fs from "node:fs";
import path from "node:path";
import { orFallback } from "./caught.js";
import { dataOrNull, readJson } from "./file-read.js";
import { asObject } from "./json-shape.mts";

export function readBlankedAt(seat: string): number | null {
	const file = path.join(seat, ".credentials.json");
	const oauth = asObject(asObject(dataOrNull(readJson(file)))?.claudeAiOauth);
	const blanked =
		oauth !== null &&
		oauth.accessToken === "" &&
		oauth.refreshToken === "" &&
		typeof oauth.refreshTokenExpiresAt === "number" &&
		oauth.refreshTokenExpiresAt > 0;
	return blanked ? orFallback(() => fs.statSync(file).mtimeMs, null) : null;
}

export function readBlankedText(seat: string): string | null {
	const at = readBlankedAt(seat);
	return at === null
		? null
		: `its tokens were blanked at ${new Date(at).toISOString()}, the shape a rejected token refresh leaves`;
}
