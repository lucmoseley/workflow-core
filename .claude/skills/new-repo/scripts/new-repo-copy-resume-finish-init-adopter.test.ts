// @vitest-environment node

import { describeCopyFinish, newRepoSuite } from "./new-repo-testkit.ts";

newRepoSuite();

describeCopyFinish("init-adopter");
