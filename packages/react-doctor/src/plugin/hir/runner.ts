import type { EsTreeNode, Rule, RuleContext } from "../types.js";
import { isComponentAssignment, isUppercaseName } from "../helpers.js";
import { lowerFunction } from "./lower.js";
import { inferTypes } from "./infer-types.js";
import { validateNoSetStateInEffects } from "./validators/validate-no-set-state-in-effect.js";
import { validateNoDerivedComputationsInEffects } from "./validators/validate-no-derived-computations-in-effects.js";
import type { HIRFunction, Place } from "./types.js";

// HACK: bridges HIR validators to the existing oxlint Rule contract.
//
// Each rule's `create()` returns visitors that detect a component-shaped
// function and forward to a shared `getOrLowerHir(node)`. The lowered
// HIR is cached in a WeakMap keyed by the original component AST node
// so multiple HIR rules running on the same source file lower it once.
//
// Diagnostics carry a `Place` — its `originNode` points back at the
// ESTree node the place was lowered from. We use that as the report
// node, falling back to the component declaration when the place was
// synthetic (no underlying source node).

const lowerCache = new WeakMap<object, HIRFunction>();

const getOrLowerHir = (componentNode: EsTreeNode): HIRFunction => {
  // WeakMap requires an object key; ESTree nodes are objects.
  const cacheKey = componentNode as unknown as object;
  const cached = lowerCache.get(cacheKey);
  if (cached) return cached;
  const fn = lowerFunction(componentNode);
  inferTypes(fn);
  lowerCache.set(cacheKey, fn);
  return fn;
};

const resolveReportNode = (place: Place, fallbackNode: EsTreeNode): EsTreeNode =>
  place.originNode ? (place.originNode as EsTreeNode) : fallbackNode;

export const hirNoSetStateInEffect: Rule = {
  create: (context: RuleContext) => {
    const visitComponent = (functionNode: EsTreeNode): void => {
      const fn = getOrLowerHir(functionNode);
      const findings = validateNoSetStateInEffects(fn);
      for (const finding of findings) {
        const reportNode = resolveReportNode(finding.callSitePlace, functionNode);
        const setterName = finding.setterPlace.identifier.name ?? "<setter>";
        context.report({
          node: reportNode,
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
      const fn = getOrLowerHir(functionNode);
      const findings = validateNoDerivedComputationsInEffects(fn);
      for (const finding of findings) {
        if (finding.reason !== "all-deps-captured") continue;
        const reportNode = resolveReportNode(finding.effectCallPlace, functionNode);
        context.report({
          node: reportNode,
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
