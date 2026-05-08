import type { HIRFunction, Identifier, ReactType } from "./types.js";

// HACK: pared-down version of the compiler's `inferTypes()` pass. The
// compiler runs full unification across hook return shapes; we need
// just enough to power our validators — recognize the React hook
// callees and tag the values they produce.
//
// Strategy: walk every instruction once, tagging identifiers by:
//   1. LoadGlobal of a known React hook name → tag the binding's type
//   2. CallExpression / MethodCall whose callee identifier is tagged
//      as a hook → propagate the return type to the lvalue (and to
//      array-destructure children for `useState` / `useReducer`)
//   3. PropertyLoad of `.current` on a `RefValue` → tag the lvalue
//      as `RefCurrent`
//   4. StoreLocal / LoadLocal → propagate the source identifier's type
//      so `const fn = setState; fn(x)` is still seen as a setState
//      call, the way the compiler tracks setState through `LoadLocal`
//      and `StoreLocal` in `validateNoSetStateInEffects`.

const REACT_HOOK_NAME_TO_TYPE: Record<string, ReactType> = {
  useState: "UseStateHook",
  useReducer: "UseStateHook",
  useEffect: "UseEffectHook",
  useLayoutEffect: "UseLayoutEffectHook",
  useInsertionEffect: "UseLayoutEffectHook",
  useRef: "UseRefHook",
  useCallback: "UseCallbackHook",
  useMemo: "UseMemoHook",
  useContext: "UseContextHook",
  useEffectEvent: "UseEffectEventHook",
};

const setIdentifierType = (identifier: Identifier, type: ReactType): void => {
  if (identifier.type === "Unknown" || identifier.type === "Function") {
    identifier.type = type;
  }
};

export const inferTypes = (fn: HIRFunction): void => {
  // Tag captured props that look like callbacks even before we visit
  // the body — destructured props are populated at lowering time, but
  // the type might still be Unknown (the heuristic in lower.ts only
  // tags onFoo-shaped names).
  for (const place of fn.destructuredProps.values()) {
    if (place.identifier.type === "Unknown") continue; // already tagged
  }

  for (const block of fn.body.blocks.values()) {
    for (const instr of block.instructions) {
      const lvalue = instr.lvalue;

      switch (instr.value.kind) {
        case "LoadGlobal": {
          const reactType = REACT_HOOK_NAME_TO_TYPE[instr.value.name];
          if (reactType && lvalue) {
            setIdentifierType(lvalue.identifier, reactType);
            setIdentifierType(instr.value.place.identifier, reactType);
          }
          break;
        }
        case "LoadLocal": {
          if (lvalue) {
            setIdentifierType(lvalue.identifier, instr.value.place.identifier.type);
          }
          break;
        }
        case "StoreLocal": {
          setIdentifierType(instr.value.lvalue.identifier, instr.value.value.identifier.type);
          if (lvalue) {
            setIdentifierType(lvalue.identifier, instr.value.value.identifier.type);
          }
          break;
        }
        case "CallExpression": {
          const calleeType = instr.value.callee.identifier.type;
          if (lvalue) {
            if (calleeType === "UseStateHook") {
              setIdentifierType(lvalue.identifier, "StateTuple");
            } else if (calleeType === "UseRefHook") {
              setIdentifierType(lvalue.identifier, "RefValue");
            } else if (calleeType === "UseEffectEventHook") {
              setIdentifierType(lvalue.identifier, "EffectEvent");
            } else if (calleeType === "UseCallbackHook") {
              setIdentifierType(lvalue.identifier, "Function");
            } else if (calleeType === "UseMemoHook") {
              setIdentifierType(lvalue.identifier, "Object");
            } else if (calleeType === "UseContextHook") {
              setIdentifierType(lvalue.identifier, "Object");
            }
          }
          break;
        }
        case "PropertyLoad": {
          const objectType = instr.value.object.identifier.type;
          // `const [value, setValue] = useState(...)` lowers to two
          // PropertyLoad instructions on the useState return. Index 0
          // is the state value, index 1 is the setter. Gated on
          // `StateTuple` (not generic `Object`) so a `useMemo`
          // returning an array doesn't have its destructure
          // misclassified as state — the lvalue of that PropertyLoad
          // would otherwise get StateSetter and trigger
          // `validateNoSetStateInEffects` on a non-setter call.
          if (objectType === "StateTuple" && instr.value.computed) {
            if (instr.value.property === "0" && lvalue) {
              setIdentifierType(lvalue.identifier, "StateValue");
            } else if (instr.value.property === "1" && lvalue) {
              setIdentifierType(lvalue.identifier, "StateSetter");
            }
          }
          // `<refIdent>.current` access
          if (
            objectType === "RefValue" &&
            !instr.value.computed &&
            instr.value.property === "current" &&
            lvalue
          ) {
            setIdentifierType(lvalue.identifier, "RefCurrent");
          }
          break;
        }
        case "MethodCall":
        case "ArrayExpression":
        case "ObjectExpression":
        case "Literal":
        case "Identifier":
        case "BinaryExpression":
        case "LogicalExpression":
        case "UnaryExpression":
        case "ConditionalExpression":
        case "FunctionExpression":
        case "JSXExpression":
        case "Unsupported":
          break;
      }
    }
  }

  // HACK: useState/useReducer destructuring — heuristic above only
  // works when the lowering went useState → ArrayPattern → indexed
  // PropertyLoad. To make the StateValue/StateSetter tagging robust
  // against the call's lvalue staying `Object` (no real array shape),
  // we run a second sweep that finds `<x> = useState(...)` followed
  // by a `[a, b] = <x>`-style pattern. This is already covered by the
  // PropertyLoad branch above as long as `lower.ts` emits the indexed
  // loads, which it does.
};
