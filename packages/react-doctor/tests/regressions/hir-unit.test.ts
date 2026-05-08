import { describe, expect, it } from "vite-plus/test";
import { parse } from "@typescript-eslint/parser";
import type { EsTreeNode } from "../../src/plugin/types.js";
import { lowerFunction } from "../../src/plugin/hir/lower.js";
import { inferTypes } from "../../src/plugin/hir/infer-types.js";
import { printHIR } from "../../src/plugin/hir/print.js";
import { validateNoSetStateInEffects } from "../../src/plugin/hir/validators/validate-no-set-state-in-effect.js";
import { validateNoDerivedComputationsInEffects } from "../../src/plugin/hir/validators/validate-no-derived-computations-in-effects.js";

const lowerFromSource = (source: string) => {
  const ast = parse(source, { loc: true, range: true, jsx: true });
  // HACK: @typescript-eslint/parser returns a Program node whose
  // `.body[0]` is a FunctionDeclaration shape compatible with our
  // EsTreeNode contract (every property we read is present and the
  // dynamic index signature on EsTreeNode permits the rest).
  const componentNode = ast.body[0] as unknown as EsTreeNode;
  const fn = lowerFunction(componentNode);
  inferTypes(fn);
  return fn;
};

describe("HIR debug — direct lower + validate", () => {
  it("lowers a Counter component and emits a setState-in-effect finding", () => {
    const fn = lowerFromSource(`
function Counter() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    setCount(1);
  }, []);
  return null;
}
`);
    const ir = printHIR(fn);
    console.log("===== HIR =====");
    console.log(ir);
    const hits = validateNoSetStateInEffects(fn);
    console.log("===== setState findings =====");
    console.log(
      JSON.stringify(
        hits.map((h) => ({
          name: h.setterPlace.identifier.name,
          type: h.setterPlace.identifier.type,
        })),
        null,
        2,
      ),
    );
    expect(hits.length).toBeGreaterThanOrEqual(1);
  });

  it("lowers the article §1 fullName example and emits a derived-state finding", () => {
    const fn = lowerFromSource(`
function Form() {
  const [firstName] = useState("Taylor");
  const [lastName] = useState("Swift");
  const [fullName, setFullName] = useState("");
  useEffect(() => {
    setFullName(firstName + " " + lastName);
  }, [firstName, lastName]);
  return null;
}
`);
    const ir = printHIR(fn);
    console.log("===== HIR =====");
    console.log(ir);
    const hits = validateNoDerivedComputationsInEffects(fn);
    console.log("===== derived findings =====");
    console.log(
      JSON.stringify(
        hits.map((h) => ({ reason: h.reason })),
        null,
        2,
      ),
    );
    expect(hits.length).toBeGreaterThanOrEqual(1);
  });
});
