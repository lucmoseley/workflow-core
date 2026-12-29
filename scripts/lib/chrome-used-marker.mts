import path from "node:path";
import { markersDir } from "./marker-root.js";

const USED_PREFIX = ".chrome-tools-used-";

export const usedMarker = (root: string, sid: string) =>
	path.join(markersDir(root), USED_PREFIX + sid);
