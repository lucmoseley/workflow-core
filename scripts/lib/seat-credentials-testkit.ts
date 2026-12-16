import fs from "node:fs";
import path from "node:path";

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

/** Writes a seat's `.credentials.json` in one of the CLI's shapes, dated `at`. */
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
