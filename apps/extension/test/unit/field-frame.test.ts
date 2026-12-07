import { describe, expect, it } from "vitest";
import { chooseFieldFrame, type FrameCandidate, type Rect } from "../../src/autofill/field-frame.ts";

function el(rect: Rect, overrides: Partial<FrameCandidate> = {}): FrameCandidate {
  return {
    rect,
    tag: "DIV",
    paddingTop: 0,
    paddingBottom: 0,
    marginTop: 0,
    marginBottom: 0,
    borders: 0,
    shadow: false,
    filled: false,
    hasText: false,
    childRects: [rect],
    ...overrides,
  };
}

/** A bare 20px input, like Miles & More's (no border, background or padding). */
const thinInput = el({ left: 357, top: 364, width: 431, height: 20 }, { tag: "INPUT" });

/** Miles & More's grey box: padding for its floating label, the input, label and × stacked inside. */
const greyBox = el(
  { left: 345, top: 347, width: 458, height: 52 },
  {
    filled: true,
    paddingTop: 17,
    childRects: [
      thinInput.rect,
      { left: 357, top: 350, width: 80, height: 14 },
      { left: 760, top: 361, width: 36, height: 24 },
    ],
  },
);

describe("chooseFieldFrame", () => {
  it("takes the box drawn around a bare input (a floating label's field)", () => {
    expect(chooseFieldFrame(thinInput, [greyBox])).toBe(0);
  });

  it("keeps an input that draws its own box (Airbnb's: a border)", () => {
    const bordered = el({ left: 380, top: 381, width: 432, height: 55 }, { tag: "INPUT", borders: 4 });
    expect(chooseFieldFrame(bordered, [el(bordered.rect, { filled: true })])).toBe(-1);
    // an underline only, or a background, is a box of its own too
    expect(chooseFieldFrame({ ...thinInput, borders: 1 }, [greyBox])).toBe(-1);
    expect(chooseFieldFrame({ ...thinInput, filled: true }, [greyBox])).toBe(-1);
  });

  it("takes a bordered or shadowed parent", () => {
    const outlined = el({ left: 345, top: 354, width: 458, height: 40 }, { borders: 4 });
    expect(chooseFieldFrame(thinInput, [outlined])).toBe(0);
    expect(chooseFieldFrame(thinInput, [{ ...outlined, borders: 0, shadow: true }])).toBe(0);
    // a bottom border alone doesn't draw a box
    expect(chooseFieldFrame(thinInput, [{ ...outlined, borders: 1 }])).toBe(-1);
  });

  it("climbs through plain wrappers that hold only the input", () => {
    const plain = el({ left: 357, top: 364, width: 431, height: 20 });
    expect(chooseFieldFrame(thinInput, [plain, greyBox])).toBe(1);
  });

  it("never settles on a wrapper that draws nothing", () => {
    const plain = el({ left: 357, top: 364, width: 431, height: 20 });
    expect(chooseFieldFrame(thinInput, [plain, plain])).toBe(-1);
  });

  it("stops at a wrapper that holds other things beside the input", () => {
    const row = el(
      { left: 345, top: 347, width: 458, height: 52 },
      { childRects: [thinInput.rect, { left: 345, top: 390, width: 200, height: 9 }] },
    );
    expect(chooseFieldFrame(thinInput, [row, greyBox])).toBe(-1);
  });

  it("stops where the box holds more than the field", () => {
    // too wide: a card around the form
    expect(chooseFieldFrame(thinInput, [{ ...greyBox, rect: { ...greyBox.rect, width: 700 } }])).toBe(-1);
    // too tall: the field and its error message, or several fields
    expect(chooseFieldFrame(thinInput, [{ ...greyBox, rect: { ...greyBox.rect, height: 120 } }])).toBe(-1);
    // its own text: a container with a heading or a hint
    expect(chooseFieldFrame(thinInput, [{ ...greyBox, hasText: true }])).toBe(-1);
    // a table cell, a form
    for (const tag of ["TD", "FORM", "FIELDSET"]) expect(chooseFieldFrame(thinInput, [{ ...greyBox, tag }])).toBe(-1);
  });

  it("stops at a margin between the input and the box", () => {
    expect(chooseFieldFrame({ ...thinInput, marginTop: 8 }, [greyBox])).toBe(-1);
  });

  it("allows one level of vertical padding, not two", () => {
    const padded = el({ left: 357, top: 360, width: 431, height: 28 }, { paddingTop: 4, paddingBottom: 4 });
    expect(chooseFieldFrame(thinInput, [padded, greyBox])).toBe(-1);
    // the input's own padding counts as the one
    expect(chooseFieldFrame({ ...thinInput, paddingTop: 10 }, [greyBox])).toBe(-1);
  });

  it("never takes a box whose middle is off the input (the icon's clicks must reach it)", () => {
    // a 10px input at the bottom of a 52px box: the box's middle is above it
    const low = el({ left: 357, top: 385, width: 431, height: 10 }, { tag: "INPUT" });
    expect(chooseFieldFrame(low, [greyBox])).toBe(-1);
  });
});
