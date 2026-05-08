import type { EsTreeNode } from "../types.js";

// HACK: Mirrors the structure of React Compiler's HIR but heavily
// simplified for react-doctor's needs:
//   - operates on ESTree nodes (oxlint plugin AST), not Babel
//   - no SSA / phi nodes (uses a mutable name → Place binding map)
//   - single block per function (no if/loop terminals modeled in v1)
//   - 13 instruction kinds (vs the compiler's 30+)
//
// What's preserved:
//   - data model (HIRFunction → blocks → instructions → places)
//   - SSA-flavored "lvalue / value-place / operand-place" shape so
//     validators are written like the compiler's: iterate blocks →
//     instructions → switch on `instr.value.kind`
//   - type inference layer (`isSetStateType`, `isUseEffectHookType`,
//     etc.) so detection is type-driven rather than name-matching
//   - source location threaded through every Place / Instruction so
//     diagnostics keep their report site

export type IdentifierId = number;
export type InstructionId = number;
export type BlockId = string;

export type ReactType =
  | "Unknown"
  | "Primitive"
  | "Function"
  | "Object"
  | "UseStateHook"
  | "UseEffectHook"
  | "UseLayoutEffectHook"
  | "UseRefHook"
  | "UseCallbackHook"
  | "UseMemoHook"
  | "UseContextHook"
  | "UseEffectEventHook"
  // HACK: `[value, setter]` tuple returned by useState/useReducer.
  // Distinct from `"Object"` so the indexed-PropertyLoad type tagging
  // (which produces StateValue / StateSetter) doesn't fire on
  // unrelated tuple-returning hooks like useMemo or arbitrary
  // user-defined hooks that happen to return arrays.
  | "StateTuple"
  | "StateValue"
  | "StateSetter"
  | "RefValue"
  | "RefCurrent"
  | "EffectEvent"
  | "PropCallback";

export type EffectKind = "Read" | "Mutate" | "Capture" | "Store" | "Freeze" | "Unknown";

export interface SourceLocation {
  start: { line: number; column: number };
  end: { line: number; column: number };
}

export interface Identifier {
  id: IdentifierId;
  name: string | null;
  type: ReactType;
  origin: "module" | "prop" | "destructured-prop" | "param" | "local" | "synthetic";
}

export interface Place {
  identifier: Identifier;
  effect: EffectKind;
  loc: SourceLocation;
  // HACK: the original ESTree node a Place was lowered from (or
  // null for synthetic temporaries). Validators read this to report
  // at the offending source location instead of the surrounding
  // component. Mirrors the way the React Compiler threads loc info
  // through Place but uses an actual node reference instead of a
  // separate location → node lookup table.
  originNode: EsTreeNode | null;
}

export type InstructionValue =
  | { kind: "LoadLocal"; place: Place }
  | { kind: "LoadGlobal"; name: string; place: Place }
  | { kind: "StoreLocal"; lvalue: Place; value: Place }
  | { kind: "CallExpression"; callee: Place; args: Array<Place> }
  | {
      kind: "MethodCall";
      receiver: Place;
      property: Place;
      propertyName: string;
      args: Array<Place>;
    }
  | { kind: "PropertyLoad"; object: Place; property: string; computed: boolean }
  | { kind: "FunctionExpression"; loweredFunc: HIRFunction; capturedPlaces: Array<Place> }
  | { kind: "ArrayExpression"; elements: Array<Place | null> }
  | {
      kind: "ObjectExpression";
      properties: Array<{ key: string | null; value: Place; spread: boolean }>;
    }
  | { kind: "Literal"; value: unknown; raw: string }
  | { kind: "Identifier"; place: Place }
  | { kind: "BinaryExpression"; left: Place; operator: string; right: Place }
  | { kind: "LogicalExpression"; left: Place; operator: string; right: Place }
  | { kind: "UnaryExpression"; operator: string; argument: Place }
  | { kind: "ConditionalExpression"; test: Place; consequent: Place; alternate: Place }
  | { kind: "JSXExpression"; jsxPlaceholder: Place }
  | { kind: "Unsupported"; reason: string };

export type Terminal =
  | { kind: "return"; value: Place | null; id: InstructionId; loc: SourceLocation }
  | { kind: "unsupported"; reason: string; id: InstructionId; loc: SourceLocation };

export interface Instruction {
  id: InstructionId;
  lvalue: Place | null;
  value: InstructionValue;
  loc: SourceLocation;
}

export interface BasicBlock {
  id: BlockId;
  instructions: Array<Instruction>;
  terminal: Terminal;
  preds: Set<BlockId>;
}

export interface HIRFunction {
  name: string | null;
  params: Array<Place>;
  destructuredProps: Map<string, Place>;
  body: HIR;
}

export interface HIR {
  entry: BlockId;
  blocks: Map<BlockId, BasicBlock>;
}

export const isSetStateType = (identifier: Identifier): boolean =>
  identifier.type === "StateSetter";

export const isStateValueType = (identifier: Identifier): boolean =>
  identifier.type === "StateValue";

export const isUseStateHookType = (identifier: Identifier): boolean =>
  identifier.type === "UseStateHook";

export const isUseEffectHookType = (identifier: Identifier): boolean =>
  identifier.type === "UseEffectHook" || identifier.type === "UseLayoutEffectHook";

export const isUseRefType = (identifier: Identifier): boolean => identifier.type === "UseRefHook";

export const isRefValueType = (identifier: Identifier): boolean => identifier.type === "RefValue";

export const isUseEffectEventType = (identifier: Identifier): boolean =>
  identifier.type === "UseEffectEventHook";

export const isEffectEventType = (identifier: Identifier): boolean =>
  identifier.type === "EffectEvent";

export const isPropCallbackType = (identifier: Identifier): boolean =>
  identifier.type === "PropCallback";
