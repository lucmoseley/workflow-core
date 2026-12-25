import fs from "node:fs";
import path from "node:path";
import { shellQuote } from "./sh-quote.mts";

const REFRESH_EXPIRES = Date.parse("2026-12-28T00:00:00Z");

const OAUTH = {
	"signed-in": {
		accessToken: "sk-ant-oat01-x",
		refreshToken: "sk-ant-ort01-x",
		expiresAt: REFRESH_EXPIRES,
		refreshTokenExpiresAt: REFRESH_EXPIRES,
	},
	blanked: {
		accessToken: "",
		refreshToken: "",
		expiresAt: 0,
		refreshTokenExpiresAt: REFRESH_EXPIRES,
	},
};

export function writeCredentials(
	seat: string,
	shape: keyof typeof OAUTH | "logged-out",
	at: number,
) {
	const file = path.join(seat, ".credentials.json");
	fs.mkdirSync(seat, { recursive: true });
	fs.writeFileSync(
		file,
		JSON.stringify(
			shape === "logged-out" ? {} : { claudeAiOauth: OAUTH[shape] },
		),
	);
	fs.utimesSync(file, at / 1000, at / 1000);
}

export const REFRESH_CALL = "-p /usage --permission-mode manual";
export const REFRESHED = "refresh answered";

export function writeExpiry(seat: string, expiresAt: number) {
	fs.writeFileSync(
		path.join(seat, ".credentials.json"),
		JSON.stringify({
			claudeAiOauth: { accessToken: "a", refreshToken: "r", expiresAt },
		}),
	);
}

export function buildRefresherBranch(
	callLog: string,
	{ delayS = 0, renews = false }: { delayS?: number; renews?: boolean } = {},
) {
	const log = shellQuote(callLog);
	const renew = renews
		? `sed -i 's/"expiresAt":[0-9]*/"expiresAt":9999999999999/' "$CLAUDE_CONFIG_DIR/.credentials.json"; `
		: "";
	return `if [ "$1 $2" = "-p /usage" ]; then echo "$*" >> ${log}; sleep ${delayS}; ${renew}echo "${REFRESHED}" >> ${log}; exit 0; fi`;
}
