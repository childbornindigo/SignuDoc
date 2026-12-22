// What a field box draws on the form itself, and what the Assigned fields
// list says while a signature or initials field is still empty.
//
// A box on the page is small (50A/50B are 66 x 16.5 pt), so a whole sentence
// drawn in it is shrunk past reading. The box shows the short word for its
// type; the full sentence lives in the step card, the Assigned fields list,
// the aria-label and the signing pad.

import type { FieldType } from "./types/domain.ts";

/** The longest sender label still drawn on the form as is. */
export const canvasLabelMaxCharacters = 12;

export function getCanvasFieldLabel(field: {
  label?: string | null;
  type: FieldType;
}): string {
  const label = field.label?.trim();
  if (label && label.length <= canvasLabelMaxCharacters) {
    return label;
  }

  switch (field.type) {
    case "signature":
      return "Sign";
    case "initials":
      return "Initial";
    case "date":
      return "Date";
    case "name":
      return "Name";
    case "text":
      return "Text";
    case "checkbox":
      return "Checkbox";
    case "number":
      return "Number";
    case "dropdown":
      return "Choose";
    case "radio":
      return "Option";
    default:
      return "Field";
  }
}

/** The Assigned fields list's value for an empty signature or initials field. */
export function getEmptySignatureFieldPrompt(type: "initials" | "signature") {
  return type === "initials" ? "Tap to initial" : "Tap to sign";
}
