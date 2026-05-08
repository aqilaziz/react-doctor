import type { EsTreeNode, Rule, RuleContext } from "../types.js";
import { isComponentAssignment, isUppercaseName } from "../helpers.js";
import { lowerFunction } from "./lower.js";
import { inferTypes } from "./infer-types.js";
import { validateNoSetStateInEffects } from "./validators/validate-no-set-state-in-effect.js";
import { validateNoDerivedComputationsInEffects } from "./validators/validate-no-derived-computations-in-effects.js";

// HACK: bridges HIR validators to the existing oxlint Rule contract.
// Each HIR-backed rule is a thin wrapper that:
//   1. detects component-shaped functions (uppercase FunctionDeclaration
//      or `const Foo = () => ...`)
//   2. runs `lower()` then `inferTypes()` once per component
//   3. reports findings via `context.report()`
//
// We DON'T cache the lowered HIR across rules because each Rule has its
// own RuleContext lifecycle. Once we have multiple HIR-backed rules
// firing on the same scan we can introduce a per-source-file cache;
// the lowering is cheap relative to oxlint's full pass.

const lowerComponent = (functionNode: EsTreeNode) => {
  const fn = lowerFunction(functionNode);
  inferTypes(fn);
  return fn;
};

const findEsTreeNodeForLocation = (
  contextSourceCode: { getNodeByRangeIndex?: (index: number) => EsTreeNode | null } | undefined,
  loc: { start: { line: number; column: number } },
  fallbackNode: EsTreeNode,
): EsTreeNode => {
  // HACK: the HIR carries SourceLocation but reporting needs an
  // EsTreeNode. oxlint plugins don't expose `getSourceCode()` so we
  // synthesize a minimal node using the original component for
  // reporting position. Validators that need pinpoint reporting can
  // override this once oxlint exposes more of the source code API.
  void contextSourceCode;
  void loc;
  return fallbackNode;
};

export const hirNoSetStateInEffect: Rule = {
  create: (context: RuleContext) => {
    const visitComponent = (functionNode: EsTreeNode): void => {
      const fn = lowerComponent(functionNode);
      const findings = validateNoSetStateInEffects(fn);
      for (const finding of findings) {
        const reportTarget = findEsTreeNodeForLocation(
          undefined,
          finding.setterPlace.loc,
          functionNode,
        );
        const setterName = finding.setterPlace.identifier.name ?? "<setter>";
        context.report({
          node: reportTarget,
          message: `Calling \`${setterName}()\` directly within an effect can trigger cascading renders. Effects should synchronize React with external systems; either move the setState into the event that caused it, or fold the value into a render-time derivation. (HIR-validated)`,
        });
      }
    };

    return {
      FunctionDeclaration(node: EsTreeNode) {
        if (!node.id?.name || !isUppercaseName(node.id.name)) return;
        visitComponent(node);
      },
      VariableDeclarator(node: EsTreeNode) {
        if (!isComponentAssignment(node)) return;
        if (!node.init) return;
        visitComponent(node.init);
      },
    };
  },
};

export const hirNoDerivedComputationsInEffects: Rule = {
  create: (context: RuleContext) => {
    const visitComponent = (functionNode: EsTreeNode): void => {
      const fn = lowerComponent(functionNode);
      const findings = validateNoDerivedComputationsInEffects(fn);
      for (const finding of findings) {
        if (finding.reason !== "all-deps-captured") continue;
        const reportTarget = findEsTreeNodeForLocation(
          undefined,
          finding.effectCallPlace.loc,
          functionNode,
        );
        context.report({
          node: reportTarget,
          message:
            "Effect derives state purely from its dependencies — compute the value during render (or wrap in `useMemo` if expensive). (HIR-validated)",
        });
      }
    };

    return {
      FunctionDeclaration(node: EsTreeNode) {
        if (!node.id?.name || !isUppercaseName(node.id.name)) return;
        visitComponent(node);
      },
      VariableDeclarator(node: EsTreeNode) {
        if (!isComponentAssignment(node)) return;
        if (!node.init) return;
        visitComponent(node.init);
      },
    };
  },
};
