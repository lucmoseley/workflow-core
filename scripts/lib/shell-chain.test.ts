// @vitest-environment node

import { expect, it } from "vitest";
import { testsInTurn } from "./shell-chain.mts";

const read = (script: string) =>
	testsInTurn(script, {
		isTest: (w) => w[0] === "pytest" || (w[1] ?? "").startsWith("test_"),
		isNamed: (w) => w.some((word) => word.endsWith(".py")),
	})?.map((w) => w.join(" "));

it.each([
	"python3 test_a.py; python3 test_b.py",
	"cd x && python3 test_a.py 2>&1 | tail -3\npython3 test_b.py > o || echo $?",
	"X=1 timeout 60 python3 test_a.py; python3 test_b.py",
])("reads the tests %j runs in turn", (script) => {
	expect(read(script)).toEqual(["python3 test_a.py", "python3 test_b.py"]);
});

it.each([
	"python3 test_a.py & python3 test_b.py; wait",
	"python3 test_a.py | python3 test_b.py",
	"for f in test_a.py; do python3 $f; done",
	"f() { python3 test_a.py; }; f",
	"(python3 test_a.py)",
	"python3 mutate.py; python3 test_a.py",
	'echo "$(python3 mutate.py)"; python3 test_a.py',
	"cat <<EOF\nx\nEOF\npython3 test_a.py",
	"pytest; python3 test_a.py",
	"echo none",
])("reads nothing of %j", (script) => {
	expect(read(script)).toBeUndefined();
});
