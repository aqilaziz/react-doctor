import {
  type HIRFunction,
  type IdentifierId,
  type Place,
  isSetStateType,
  isUseEffectEventType,
  isUseEffectHookType,
} from "../types.js";

// HACK: port of `babel-plugin-react-compiler/src/Validation/ValidateNoSetStateInEffects.ts`
// (~347 LOC upstream). Skipped for v1: ref-derived setState exception
// (control-dominator analysis), aliasing-effect tracking. Kept: the
// transitive setState propagation through `LoadLocal`, `StoreLocal`,
// `FunctionExpression`, and `useEffectEvent`.
//
// We track which IdentifierIds resolve back to a setState. When we
// see a `useEffect(arg, ...)` call whose `arg` is one of those tracked
// IdentifierIds, we report.

export interface SetStateInEffectFinding {
  setterPlace: Place;
  effectCallPlace: Place;
}

export const validateNoSetStateInEffects = (fn: HIRFunction): Array<SetStateInEffectFinding> => {
  const findings: Array<SetStateInEffectFinding> = [];

  // Map<IdentifierId, Place> — Place of the original setState binding.
  // Mirrors `setStateFunctions` in the upstream validator.
  const setStateBindings = new Map<IdentifierId, Place>();

  for (const block of fn.body.blocks.values()) {
    for (const instr of block.instructions) {
      switch (instr.value.kind) {
        case "LoadLocal": {
          const sourceId = instr.value.place.identifier.id;
          if (isSetStateType(instr.value.place.identifier) || setStateBindings.has(sourceId)) {
            const originPlace = setStateBindings.get(sourceId) ?? instr.value.place;
            if (instr.lvalue) {
              setStateBindings.set(instr.lvalue.identifier.id, originPlace);
            }
          }
          break;
        }

        case "StoreLocal": {
          const sourceId = instr.value.value.identifier.id;
          if (isSetStateType(instr.value.value.identifier) || setStateBindings.has(sourceId)) {
            const originPlace = setStateBindings.get(sourceId) ?? instr.value.value;
            setStateBindings.set(instr.value.lvalue.identifier.id, originPlace);
            if (instr.lvalue) {
              setStateBindings.set(instr.lvalue.identifier.id, originPlace);
            }
          }
          break;
        }

        case "FunctionExpression": {
          // If the lowered function body calls a setState (or a binding
          // that resolves to one) at its top level, treat the whole
          // FunctionExpression's lvalue as a setState carrier — exactly
          // what the upstream validator does to handle handlers wrapped
          // in arrow functions before being passed to useEffect.
          const innerSetState = findTopLevelSetStateCall(instr.value.loweredFunc, setStateBindings);
          if (innerSetState && instr.lvalue) {
            setStateBindings.set(instr.lvalue.identifier.id, innerSetState);
          }
          break;
        }

        case "CallExpression": {
          const callee = instr.value.callee;

          // useEffectEvent(arg) where arg is a setState propagator → the
          // returned function is itself a setState carrier (see
          // upstream ValidateNoSetStateInEffects.ts:103-114).
          if (isUseEffectEventType(callee.identifier)) {
            const firstArgument = instr.value.args[0];
            if (firstArgument) {
              const originPlace = setStateBindings.get(firstArgument.identifier.id);
              if (originPlace && instr.lvalue) {
                setStateBindings.set(instr.lvalue.identifier.id, originPlace);
              }
            }
            break;
          }

          // useEffect(callbackPlace, deps) — if callbackPlace resolves
          // to a tracked setState, that's the violation.
          if (isUseEffectHookType(callee.identifier)) {
            const callbackArgument = instr.value.args[0];
            if (callbackArgument) {
              const setterOrigin = setStateBindings.get(callbackArgument.identifier.id);
              if (setterOrigin) {
                findings.push({
                  setterPlace: setterOrigin,
                  effectCallPlace: callee,
                });
              }
            }
          }
          break;
        }

        case "MethodCall":
        case "PropertyLoad":
        case "ArrayExpression":
        case "ObjectExpression":
        case "Literal":
        case "LoadGlobal":
        case "Identifier":
        case "BinaryExpression":
        case "LogicalExpression":
        case "UnaryExpression":
        case "ConditionalExpression":
        case "JSXExpression":
        case "Unsupported":
          break;
      }
    }
  }

  return findings;
};

// HACK: Inspects an inner HIRFunction (e.g. the callback passed to
// useEffect) and returns the original setState Place if the function
// synchronously calls one at the top level. Mirrors `getSetStateCall`
// from the upstream validator, but without the ref-derived exception.
const findTopLevelSetStateCall = (
  fn: HIRFunction,
  outerSetStateBindings: Map<IdentifierId, Place>,
): Place | null => {
  // First, propagate setStates that came from the OUTER scope through
  // this inner function's bindings via captured places. Capturing is
  // identity-preserving for our IR (Place identifiers are shared), so
  // the inner LoadLocal sees the same identifier id.

  const innerSetStateBindings = new Map<IdentifierId, Place>(outerSetStateBindings);

  for (const block of fn.body.blocks.values()) {
    for (const instr of block.instructions) {
      switch (instr.value.kind) {
        case "LoadLocal": {
          const sourceId = instr.value.place.identifier.id;
          if (isSetStateType(instr.value.place.identifier) || innerSetStateBindings.has(sourceId)) {
            const originPlace = innerSetStateBindings.get(sourceId) ?? instr.value.place;
            if (instr.lvalue) {
              innerSetStateBindings.set(instr.lvalue.identifier.id, originPlace);
            }
          }
          break;
        }
        case "StoreLocal": {
          const sourceId = instr.value.value.identifier.id;
          if (isSetStateType(instr.value.value.identifier) || innerSetStateBindings.has(sourceId)) {
            const originPlace = innerSetStateBindings.get(sourceId) ?? instr.value.value;
            innerSetStateBindings.set(instr.value.lvalue.identifier.id, originPlace);
            if (instr.lvalue) {
              innerSetStateBindings.set(instr.lvalue.identifier.id, originPlace);
            }
          }
          break;
        }
        case "CallExpression": {
          const calleeIdentifier = instr.value.callee.identifier;
          if (isSetStateType(calleeIdentifier) || innerSetStateBindings.has(calleeIdentifier.id)) {
            return innerSetStateBindings.get(calleeIdentifier.id) ?? instr.value.callee;
          }
          break;
        }
        case "FunctionExpression":
        case "MethodCall":
        case "PropertyLoad":
        case "ArrayExpression":
        case "ObjectExpression":
        case "Literal":
        case "LoadGlobal":
        case "Identifier":
        case "BinaryExpression":
        case "LogicalExpression":
        case "UnaryExpression":
        case "ConditionalExpression":
        case "JSXExpression":
        case "Unsupported":
          break;
      }
    }
  }

  return null;
};
