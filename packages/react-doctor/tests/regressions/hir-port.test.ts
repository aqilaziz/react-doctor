import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vite-plus/test";

import { runOxlint } from "../../src/utils/run-oxlint.js";
import { setupReactProject } from "./_helpers.js";

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rd-hir-port-"));

afterAll(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

const collectRuleHits = async (
  projectDir: string,
  ruleId: string,
): Promise<Array<{ filePath: string; message: string; line: number }>> => {
  const diagnostics = await runOxlint({
    rootDirectory: projectDir,
    hasTypeScript: true,
    framework: "unknown",
    hasReactCompiler: false,
    hasTanStackQuery: false,
  });
  return diagnostics
    .filter((diagnostic) => diagnostic.rule === ruleId)
    .map((diagnostic) => ({
      filePath: diagnostic.filePath,
      message: diagnostic.message,
      line: diagnostic.line,
    }));
};

describe("hir-no-set-state-in-effect — HIR-validated rule", () => {
  it("flags a useEffect that calls a setState directly", async () => {
    const projectDir = setupReactProject(tempRoot, "hir-no-set-state-direct", {
      files: {
        "src/Counter.tsx": `import { useEffect, useState } from "react";

export const Counter = () => {
  const [count, setCount] = useState(0);
  useEffect(() => {
    setCount(1);
  }, []);
  return <span>{count}</span>;
};
`,
      },
    });

    const hits = await collectRuleHits(projectDir, "hir-no-set-state-in-effect");
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits[0].message).toContain("setCount");
    expect(hits[0].message).toContain("HIR-validated");
  });

  it("flags a useEffect that calls a setState via an aliased const (SSA propagation)", async () => {
    // The compiler's setStateBindings tracking is what makes this case
    // detectable — the rule must see through `const fn = setCount`.
    const projectDir = setupReactProject(tempRoot, "hir-no-set-state-aliased", {
      files: {
        "src/Aliased.tsx": `import { useEffect, useState } from "react";

export const Aliased = () => {
  const [count, setCount] = useState(0);
  const writer = setCount;
  useEffect(() => {
    writer(2);
  }, []);
  return <span>{count}</span>;
};
`,
      },
    });

    const hits = await collectRuleHits(projectDir, "hir-no-set-state-in-effect");
    expect(hits.length).toBeGreaterThanOrEqual(1);
  });

  it("reports at the setState call site (not the component declaration line)", async () => {
    // Wiring assertion: the runner threads `originNode` through Place
    // so diagnostics anchor on the offending `setX(...)` expression,
    // not on the surrounding `function Component() {}` declaration.
    const projectDir = setupReactProject(tempRoot, "hir-no-set-state-call-site-loc", {
      files: {
        "src/Counter.tsx": `import { useEffect, useState } from "react";

export const Counter = () => {
  const [count, setCount] = useState(0);
  useEffect(() => {
    setCount(1);
  }, []);
  return <span>{count}</span>;
};
`,
      },
    });

    const hits = await collectRuleHits(projectDir, "hir-no-set-state-in-effect");
    expect(hits.length).toBeGreaterThanOrEqual(1);
    // The component declaration is on line 3; \`setCount(1)\` is on line 6.
    // The diagnostic must point at line 6.
    expect(hits[0].line).toBe(6);
  });

  it("does NOT flag setState inside a sub-handler (subscription callback) — that's legit", async () => {
    const projectDir = setupReactProject(tempRoot, "hir-no-set-state-subscribe", {
      files: {
        "src/Sync.tsx": `import { useEffect, useState } from "react";

declare const subscribe: (handler: () => void) => () => void;

export const Sync = () => {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    return subscribe(() => setTick(tick + 1));
  }, [tick]);
  return <span>{tick}</span>;
};
`,
      },
    });

    const hits = await collectRuleHits(projectDir, "hir-no-set-state-in-effect");
    // The setTick is inside a subscription callback — a sub-handler.
    // The HIR `findTopLevelSetStateCall` only flags top-level
    // setState calls inside the effect body, so this should NOT fire.
    expect(hits).toHaveLength(0);
  });
});

describe("hir-no-derived-computations-in-effects — HIR-validated rule", () => {
  it("flags the article §1 fullName example", async () => {
    // From https://react.dev/learn/you-might-not-need-an-effect#updating-state-based-on-props-or-state
    const projectDir = setupReactProject(tempRoot, "hir-derived-fullname", {
      files: {
        "src/Form.tsx": `import { useEffect, useState } from "react";

export const Form = () => {
  const [firstName] = useState("Taylor");
  const [lastName] = useState("Swift");
  const [fullName, setFullName] = useState("");
  useEffect(() => {
    setFullName(firstName + " " + lastName);
  }, [firstName, lastName]);
  return <p>{fullName}</p>;
};
`,
      },
    });

    const hits = await collectRuleHits(projectDir, "hir-no-derived-computations-in-effects");
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits[0].message).toContain("HIR-validated");
  });

  it("flags the article §1 example even when the derivation is bound to a local first", async () => {
    // Regression for the validateEffect bug where every LoadLocal got
    // added to capturedIds — including reads of inner-scope locals
    // like `const x = …`, which then bailed the validator.
    const projectDir = setupReactProject(tempRoot, "hir-derived-with-local", {
      files: {
        "src/Form.tsx": `import { useEffect, useState } from "react";

export const Form = () => {
  const [firstName] = useState("Taylor");
  const [lastName] = useState("Swift");
  const [fullName, setFullName] = useState("");
  useEffect(() => {
    const combined = firstName + " " + lastName;
    setFullName(combined);
  }, [firstName, lastName]);
  return <p>{fullName}</p>;
};
`,
      },
    });

    const hits = await collectRuleHits(projectDir, "hir-no-derived-computations-in-effects");
    expect(hits.length).toBeGreaterThanOrEqual(1);
  });

  it("does NOT flag a useEffect that reads a value NOT in deps (genuine sync)", async () => {
    const projectDir = setupReactProject(tempRoot, "hir-derived-not-pure", {
      files: {
        "src/Logger.tsx": `import { useEffect, useState } from "react";

declare const log: (message: string) => void;

export const Logger = ({ name }: { name: string }) => {
  const [count, setCount] = useState(0);
  useEffect(() => {
    log(\`\${name}: \${count}\`);
  }, [count]);
  return <span>{count}</span>;
};
`,
      },
    });

    const hits = await collectRuleHits(projectDir, "hir-no-derived-computations-in-effects");
    expect(hits).toHaveLength(0);
  });
});
