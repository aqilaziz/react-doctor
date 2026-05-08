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
  // HACK: Place of the actual `setX(...)` call site inside the effect
  // (or, when the effect handler was bound to a const, the const's
  // call-site reference). The runner uses this to anchor the
  // diagnostic at the offending expression — not the surrounding
  // component declaration.
  callSitePlace: Place;
  effectCallPlace: Place;
}

interface InnerSetStateMatch {
  setterPlace: Place;
  callSitePlace: Place;
}

export const validateNoSetStateInEffects = (fn: HIRFunction): Array<SetStateInEffectFinding> => {
  const findings: Array<SetStateInEffectFinding> = [];

  const setStateBindings = new Map<IdentifierId, Place>();
  // HACK: parallel map that remembers the call-site Place for each
  // tracked identifier. When the binding came from a FunctionExpression
  // whose body calls setState, the call site is what should be
  // reported — not the original setter declaration.
  const innerCallSites = new Map<IdentifierId, Place>();

  for (const block of fn.body.blocks.values()) {
    for (const instr of block.instructions) {
      switch (instr.value.kind) {
        case "LoadLocal": {
          const sourceId = instr.value.place.identifier.id;
          if (isSetStateType(instr.value.place.identifier) || setStateBindings.has(sourceId)) {
            const originPlace = setStateBindings.get(sourceId) ?? instr.value.place;
            if (instr.lvalue) {
              setStateBindings.set(instr.lvalue.identifier.id, originPlace);
              const callSite = innerCallSites.get(sourceId);
              if (callSite) innerCallSites.set(instr.lvalue.identifier.id, callSite);
            }
          }
          break;
        }

        case "StoreLocal": {
          const sourceId = instr.value.value.identifier.id;
          if (isSetStateType(instr.value.value.identifier) || setStateBindings.has(sourceId)) {
            const originPlace = setStateBindings.get(sourceId) ?? instr.value.value;
            setStateBindings.set(instr.value.lvalue.identifier.id, originPlace);
            if (instr.lvalue) setStateBindings.set(instr.lvalue.identifier.id, originPlace);
            const callSite = innerCallSites.get(sourceId);
            if (callSite) {
              innerCallSites.set(instr.value.lvalue.identifier.id, callSite);
              if (instr.lvalue) innerCallSites.set(instr.lvalue.identifier.id, callSite);
            }
          }
          break;
        }

        case "FunctionExpression": {
          const innerMatch = findTopLevelSetStateCall(instr.value.loweredFunc, setStateBindings);
          if (innerMatch && instr.lvalue) {
            setStateBindings.set(instr.lvalue.identifier.id, innerMatch.setterPlace);
            innerCallSites.set(instr.lvalue.identifier.id, innerMatch.callSitePlace);
          }
          break;
        }

        case "CallExpression": {
          const callee = instr.value.callee;

          if (isUseEffectEventType(callee.identifier)) {
            const firstArgument = instr.value.args[0];
            if (firstArgument) {
              const originPlace = setStateBindings.get(firstArgument.identifier.id);
              if (originPlace && instr.lvalue) {
                setStateBindings.set(instr.lvalue.identifier.id, originPlace);
                const callSite = innerCallSites.get(firstArgument.identifier.id);
                if (callSite) innerCallSites.set(instr.lvalue.identifier.id, callSite);
              }
            }
            break;
          }

          if (isUseEffectHookType(callee.identifier)) {
            const callbackArgument = instr.value.args[0];
            if (callbackArgument) {
              const setterOrigin = setStateBindings.get(callbackArgument.identifier.id);
              if (setterOrigin) {
                const callSite =
                  innerCallSites.get(callbackArgument.identifier.id) ?? callbackArgument;
                findings.push({
                  setterPlace: setterOrigin,
                  callSitePlace: callSite,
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
// useEffect) and returns the original setState Place + call-site Place
// if the function synchronously calls one at the top level. Mirrors
// `getSetStateCall` from the upstream validator, but without the
// ref-derived exception.
const findTopLevelSetStateCall = (
  fn: HIRFunction,
  outerSetStateBindings: Map<IdentifierId, Place>,
): InnerSetStateMatch | null => {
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
            const setterPlace =
              innerSetStateBindings.get(calleeIdentifier.id) ?? instr.value.callee;
            // The instr.lvalue is the synthetic temp for the call's
            // result; its originNode points at the full `setX(...)`
            // CallExpression node (set by lower.ts via the `node`
            // arg to emitTemporary). That's the right anchor for
            // diagnostics.
            const callSitePlace = instr.lvalue ?? instr.value.callee;
            return { setterPlace, callSitePlace };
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
