import fs from "node:fs";
import path from "node:path";
import { requiredGroup } from "./regex-group.mts";

const SETTLE_LINE = /^const SETTLE_MS = (\d+);$/m;
const settleLine = SETTLE_LINE.exec(
	fs.readFileSync(path.join(__dirname, "read-hidden.js"), "utf8"),
);
if (!settleLine) throw new Error("read-hidden.js declares no SETTLE_MS");
export const SETTLE_MS = Number(requiredGroup(settleLine, 1, SETTLE_LINE));
