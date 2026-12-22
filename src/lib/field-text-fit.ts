// Text inside a field box on the page scales with the box's size on screen,
// so a small box still shows its label or value instead of hiding it.

// An average character in the app's fonts, with a little room to spare.
const AVERAGE_CHARACTER_WIDTH_EM = 0.64;

/**
 * The CSS font size for text in a field-box element: as tall as the box
 * allows, but never wider than byWidth. With minPixels, a very short box does
 * not shrink the text below that size; the text then stands taller than it.
 */
export function fieldTextSize({
  byWidth,
  maxPixels,
  minPixels,
}: {
  byWidth: string;
  maxPixels: number;
  minPixels?: number;
}): string {
  const byHeight =
    minPixels === undefined ? "70cqh" : `max(${String(minPixels)}px, 70cqh)`;

  return `min(${String(maxPixels)}px, ${byHeight}, ${byWidth})`;
}

/**
 * A CSS font size that fits text on one line inside an element with the
 * field-box class, never larger than maxPixels.
 */
export function fitFieldTextSize(
  text: string,
  maxPixels: number,
  minPixels?: number,
): string {
  const byWidth = 100 / (AVERAGE_CHARACTER_WIDTH_EM * Math.max(1, text.length));

  return fieldTextSize({
    byWidth: `${byWidth.toFixed(2)}cqw`,
    maxPixels,
    minPixels,
  });
}
