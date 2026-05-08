import type { HIRFunction, Instruction, Place } from "./types.js";

// HACK: minimal pretty printer for the HIR. Mirrors the spirit of
// React Compiler's PrintHIR — useful for debugging the lower pass and
// for snapshot tests of validators that want to assert a specific IR
// shape was produced.

const formatPlace = (place: Place): string => {
  const name = place.identifier.name ?? `$${place.identifier.id}`;
  const typeAnnotation = place.identifier.type === "Unknown" ? "" : `:${place.identifier.type}`;
  return `${name}#${place.identifier.id}${typeAnnotation}`;
};

const formatInstruction = (instr: Instruction): string => {
  const lvaluePart = instr.lvalue ? `${formatPlace(instr.lvalue)} = ` : "";
  switch (instr.value.kind) {
    case "LoadLocal":
      return `${lvaluePart}LoadLocal ${formatPlace(instr.value.place)}`;
    case "LoadGlobal":
      return `${lvaluePart}LoadGlobal ${instr.value.name}`;
    case "StoreLocal":
      return `${lvaluePart}StoreLocal ${formatPlace(instr.value.lvalue)} = ${formatPlace(instr.value.value)}`;
    case "CallExpression":
      return `${lvaluePart}Call ${formatPlace(instr.value.callee)}(${instr.value.args.map(formatPlace).join(", ")})`;
    case "MethodCall":
      return `${lvaluePart}MethodCall ${formatPlace(instr.value.receiver)}.${instr.value.propertyName}(${instr.value.args.map(formatPlace).join(", ")})`;
    case "PropertyLoad":
      return `${lvaluePart}PropertyLoad ${formatPlace(instr.value.object)}.${instr.value.property}`;
    case "FunctionExpression":
      return `${lvaluePart}FunctionExpression [captured: ${instr.value.capturedPlaces.map(formatPlace).join(", ")}] (${instr.value.loweredFunc.body.blocks.size} blocks)`;
    case "ArrayExpression":
      return `${lvaluePart}ArrayExpression [${instr.value.elements
        .map((element) => (element ? formatPlace(element) : "<hole>"))
        .join(", ")}]`;
    case "ObjectExpression":
      return `${lvaluePart}ObjectExpression { ${instr.value.properties
        .map((property) => {
          if (property.spread) return `...${formatPlace(property.value)}`;
          return `${property.key ?? "<computed>"}: ${formatPlace(property.value)}`;
        })
        .join(", ")} }`;
    case "Literal":
      return `${lvaluePart}Literal ${JSON.stringify(instr.value.value)}`;
    case "Identifier":
      return `${lvaluePart}Identifier ${formatPlace(instr.value.place)}`;
    case "BinaryExpression":
      return `${lvaluePart}Binary ${formatPlace(instr.value.left)} ${instr.value.operator} ${formatPlace(instr.value.right)}`;
    case "LogicalExpression":
      return `${lvaluePart}Logical ${formatPlace(instr.value.left)} ${instr.value.operator} ${formatPlace(instr.value.right)}`;
    case "UnaryExpression":
      return `${lvaluePart}Unary ${instr.value.operator}${formatPlace(instr.value.argument)}`;
    case "ConditionalExpression":
      return `${lvaluePart}Conditional ${formatPlace(instr.value.test)} ? ${formatPlace(instr.value.consequent)} : ${formatPlace(instr.value.alternate)}`;
    case "JSXExpression":
      return `${lvaluePart}JSX ${formatPlace(instr.value.jsxPlaceholder)}`;
    case "Unsupported":
      return `${lvaluePart}Unsupported(${instr.value.reason})`;
  }
};

export const printHIR = (fn: HIRFunction): string => {
  const lines: Array<string> = [];
  lines.push(`function ${fn.name ?? "<anonymous>"}(${fn.params.map(formatPlace).join(", ")}) {`);
  if (fn.destructuredProps.size > 0) {
    const destructuredEntries: Array<string> = [];
    for (const [name, place] of fn.destructuredProps) {
      destructuredEntries.push(`${name}=${formatPlace(place)}`);
    }
    lines.push(`  // destructured props: ${destructuredEntries.join(", ")}`);
  }
  for (const block of fn.body.blocks.values()) {
    lines.push(`  ${block.id}:`);
    for (const instr of block.instructions) {
      lines.push(`    [${instr.id}] ${formatInstruction(instr)}`);
    }
    lines.push(`    terminal: ${block.terminal.kind}`);
  }
  lines.push("}");
  return lines.join("\n");
};
