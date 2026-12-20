// @vitest-environment node

import { describeFinishes, newRepoSuite } from "./new-repo-testkit.ts";

newRepoSuite();

describeFinishes("project");
