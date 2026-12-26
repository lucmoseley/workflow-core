import path from "node:path";
import { drawMeasured } from "./draw.mjs";
import { buildWorld } from "./rig.mjs";

const [to, seed] = process.argv.slice(2);
const tree = path.resolve(import.meta.dirname, "..");
process.stdout.write(
	JSON.stringify(
		drawMeasured(Number(seed)).map(({ spec, launches }, i) => {
			const root = path.join(to, String(i));
			return { root, launches, ...buildWorld(root, spec, tree) };
		}),
	),
);
