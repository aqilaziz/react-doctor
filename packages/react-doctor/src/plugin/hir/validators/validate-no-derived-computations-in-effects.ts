import {
  type HIRFunction,
  type IdentifierId,
  type Place,
  isSetStateType,
  isUseEffectHookType,
} from "../types.js";

// HACK: port of `babel-plugin-react-compiler/src/Validation/ValidateNoDerivedComputationsInEffects.ts`
// (~229 LOC upstream). Maintains three lookup tables that mirror the
// upstream code:
//   - candidateDependencies: lvalue → ArrayExpression elements
//   - effectFunctions:       lvalue → { func, captures }
//   - locals:                lvalue → underlying source identifier id
//
// When we see `useEffect(arg0, arg1)` where arg0 resolves to a tracked
// effect function and arg1 resolves to a tracked deps array, we run
// `validateEffect`: the inner function must (a) capture only the deps
// (or setStates), and (b) capture each dep at least once.

export interface DerivedComputationInEffectFinding {
  effectCallPlace: Place;
  reason: "captures-non-dep" | "missing-dep" | "all-deps-captured";
}

interface EffectFunctionEntry {
  func: HIRFunction;
  // HACK: captured Places are computed once at lower time and stored
  // on each `FunctionExpression` instruction. We hold onto them here
  // so `validateEffect` doesn't have to re-derive captures by walking
  // the inner body — and crucially, doesn't conflate inner-scope
  // LoadLocals (`const x = a + b; setX(x)` — where `x` is local) with
  // captures of outer bindings.
  captures: Array<Place>;
}

export const validateNoDerivedComputationsInEffects = (
  fn: HIRFunction,
): Array<DerivedComputationInEffectFinding> => {
  const findings: Array<DerivedComputationInEffectFinding> = [];

  const candidateDependencies = new Map<IdentifierId, Array<Place>>();
  const effectFunctions = new Map<IdentifierId, EffectFunctionEntry>();
  const localAliases = new Map<IdentifierId, IdentifierId>();

  for (const block of fn.body.blocks.values()) {
    for (const instr of block.instructions) {
      const lvalueId = instr.lvalue?.identifier.id;

      if (instr.value.kind === "LoadLocal" && lvalueId !== undefined) {
        localAliases.set(lvalueId, instr.value.place.identifier.id);
        continue;
      }

      if (instr.value.kind === "ArrayExpression" && lvalueId !== undefined) {
        const elementPlaces: Array<Place> = [];
        for (const element of instr.value.elements) {
          if (element) elementPlaces.push(element);
        }
        candidateDependencies.set(lvalueId, elementPlaces);
        continue;
      }

      if (instr.value.kind === "FunctionExpression" && lvalueId !== undefined) {
        effectFunctions.set(lvalueId, {
          func: instr.value.loweredFunc,
          captures: instr.value.capturedPlaces,
        });
        continue;
      }

      if (instr.value.kind === "CallExpression" || instr.value.kind === "MethodCall") {
        const callee =
          instr.value.kind === "CallExpression" ? instr.value.callee : instr.value.property;
        if (!isUseEffectHookType(callee.identifier)) continue;
        if (instr.value.args.length !== 2) continue;
        const callbackArgument = instr.value.args[0];
        const depsArgument = instr.value.args[1];
        const effectEntry = effectFunctions.get(callbackArgument.identifier.id);
        const depsList = candidateDependencies.get(depsArgument.identifier.id);
        if (!effectEntry || !depsList || depsList.length === 0) continue;

        const dependencyIds = depsList.map(
          (dep) => localAliases.get(dep.identifier.id) ?? dep.identifier.id,
        );

        const finding = validateEffect(effectEntry, dependencyIds, callee);
        if (finding) findings.push(finding);
      }
    }
  }

  return findings;
};

const validateEffect = (
  effectEntry: EffectFunctionEntry,
  effectDependencyIds: Array<IdentifierId>,
  effectCallPlace: Place,
): DerivedComputationInEffectFinding | null => {
  // HACK: matches the upstream pattern of iterating
  // `effectFunction.context` (the captured-from-outer set) instead of
  // every LoadLocal in the body. Without this distinction, an inner
  // local like `const x = a + b` would be misclassified as a
  // non-dep capture and bail the validator early.
  const capturedIds = new Set<IdentifierId>();
  for (const capture of effectEntry.captures) {
    capturedIds.add(capture.identifier.id);
    if (isSetStateType(capture.identifier) || effectDependencyIds.includes(capture.identifier.id)) {
      continue;
    }
    return null;
  }

  for (const dependencyId of effectDependencyIds) {
    if (!capturedIds.has(dependencyId)) {
      return {
        effectCallPlace,
        reason: "missing-dep",
      };
    }
  }

  // HACK: defer to the AST-walker `noDerivedStateEffect` for the
  // canonical single-setter-call shape — that rule already flags it
  // with the §1/§2 message split. The HIR rule's unique value is the
  // multi-statement-with-locals shape (`const combined = a + b;
  // setFullName(combined);`), which the AST walker can't see through.
  // Detect via a StoreLocal in the inner function: only present when
  // there's an intermediate local binding inside the effect body.
  let hasIntermediateLocalBinding = false;
  for (const block of effectEntry.func.body.blocks.values()) {
    for (const instr of block.instructions) {
      if (instr.value.kind === "StoreLocal") {
        hasIntermediateLocalBinding = true;
        break;
      }
    }
    if (hasIntermediateLocalBinding) break;
  }
  if (!hasIntermediateLocalBinding) return null;

  return {
    effectCallPlace,
    reason: "all-deps-captured",
  };
};
