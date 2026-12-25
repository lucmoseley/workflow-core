import fs from "node:fs";
import path from "node:path";
import { orFallback } from "./caught.js";
import { dataOrNull, readJson } from "./file-read.js";
import { asObject } from "./json-shape.mts";

const credentialsFile = (seat: string) => path.join(seat, ".credentials.json");

const readOauth = (seat: string) =>
	asObject(
		asObject(dataOrNull(readJson(credentialsFile(seat))))?.claudeAiOauth,
	);

const readWrittenAt = (seat: string): number | null =>
	orFallback(() => fs.statSync(credentialsFile(seat)).mtimeMs, null);

export function readBlankedAt(seat: string): number | null {
	const oauth = readOauth(seat);
	const blanked =
		oauth !== null &&
		oauth.accessToken === "" &&
		oauth.refreshToken === "" &&
		typeof oauth.refreshTokenExpiresAt === "number" &&
		oauth.refreshTokenExpiresAt > 0;
	return blanked ? readWrittenAt(seat) : null;
}

export function readBlankedText(seat: string): string | null {
	const at = readBlankedAt(seat);
	return at === null
		? null
		: `its tokens were blanked at ${new Date(at).toISOString()}, the shape a rejected token refresh leaves`;
}

export function readRefreshableExpiry(seat: string): number | null {
	const oauth = readOauth(seat);
	return oauth !== null &&
		typeof oauth.refreshToken === "string" &&
		oauth.refreshToken !== "" &&
		typeof oauth.expiresAt === "number"
		? oauth.expiresAt
		: null;
}

export const readLoginWrittenAt = (seat: string): number | null =>
	readRefreshableExpiry(seat) === null ? null : readWrittenAt(seat);
