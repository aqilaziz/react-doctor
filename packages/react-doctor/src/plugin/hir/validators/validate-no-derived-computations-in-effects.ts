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
//   - candidateDependencies: lvalue → ArrayExpression instruction
//   - effectFunctions:       lvalue → FunctionExpression instruction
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

export const validateNoDerivedComputationsInEffects = (
  fn: HIRFunction,
): Array<DerivedComputationInEffectFinding> => {
  const findings: Array<DerivedComputationInEffectFinding> = [];

  const candidateDependencies = new Map<IdentifierId, Array<Place>>();
  const effectFunctions = new Map<IdentifierId, HIRFunction>();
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
        effectFunctions.set(lvalueId, instr.value.loweredFunc);
        continue;
      }

      if (instr.value.kind === "CallExpression" || instr.value.kind === "MethodCall") {
        const callee =
          instr.value.kind === "CallExpression" ? instr.value.callee : instr.value.property;
        if (!isUseEffectHookType(callee.identifier)) continue;
        if (instr.value.args.length !== 2) continue;
        const callbackArgument = instr.value.args[0];
        const depsArgument = instr.value.args[1];
        const effectFunction = effectFunctions.get(callbackArgument.identifier.id);
        const depsList = candidateDependencies.get(depsArgument.identifier.id);
        if (!effectFunction || !depsList || depsList.length === 0) continue;

        const dependencyIds = depsList.map(
          (dep) => localAliases.get(dep.identifier.id) ?? dep.identifier.id,
        );

        const finding = validateEffect(effectFunction, dependencyIds, callee);
        if (finding) findings.push(finding);
      }
    }
  }

  return findings;
};

const validateEffect = (
  effectFunction: HIRFunction,
  effectDependencyIds: Array<IdentifierId>,
  effectCallPlace: Place,
): DerivedComputationInEffectFinding | null => {
  const capturedIds = new Set<IdentifierId>();
  let captureViolation: "captures-non-dep" | null = null;

  for (const block of effectFunction.body.blocks.values()) {
    for (const instr of block.instructions) {
      if (instr.value.kind === "LoadLocal") {
        const place = instr.value.place;
        capturedIds.add(place.identifier.id);
        if (isSetStateType(place.identifier) || effectDependencyIds.includes(place.identifier.id)) {
          continue;
        }
        // HACK: per the upstream compiler — capturing anything OTHER
        // than effectDeps and setStates means the effect isn't a pure
        // derivation (it reads a non-dep prop / state / outer binding).
        // Mark and bail; the rule shouldn't flag this case at all.
        captureViolation = "captures-non-dep";
      }
    }
  }

  if (captureViolation === "captures-non-dep") {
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

  return {
    effectCallPlace,
    reason: "all-deps-captured",
  };
};
