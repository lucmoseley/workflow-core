// @vitest-environment node

import { afterEach } from "vitest";
import {
	describeDispatcherRows,
	removeFixtures,
	sideRows,
} from "./check-in-process-testkit.ts";
import { GATES } from "./precommit-gates.js";

afterEach(removeFixtures);

describeDispatcherRows(sideRows(GATES, "context-budget"));
