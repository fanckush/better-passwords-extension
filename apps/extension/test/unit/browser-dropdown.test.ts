import { beforeEach, describe, expect, it } from "vitest";
import { BrowserDropdown } from "../../src/autofill/browser-dropdown.ts";

describe("BrowserDropdown", () => {
  let field: HTMLInputElement;
  let other: HTMLInputElement;
  let events: string[];
  const click = { trusted: true, button: 0 };

  beforeEach(() => {
    document.body.innerHTML = '<input id="field" /><input id="other" />';
    field = document.querySelector("#field") as HTMLInputElement;
    other = document.querySelector("#other") as HTMLInputElement;
    events = [];
    for (const type of ["blur", "focus"]) field.addEventListener(type, () => events.push(type));
  });

  it("closes the list on a field clicked while focused: focus goes off it and straight back", () => {
    const dropdown = new BrowserDropdown();
    field.focus();
    events = [];
    dropdown.pressed(field, click);
    expect(dropdown.close(field)).toBe(true);
    expect(events).toEqual(["blur", "focus"]);
    expect(document.activeElement).toBe(field);
  });

  it("leaves a field alone that wasn't clicked (focused by Tab or by script): no list there", () => {
    const dropdown = new BrowserDropdown();
    field.focus();
    events = [];
    expect(dropdown.close(field)).toBe(false);
    expect(events).toEqual([]);
  });

  it("only counts a real left press", () => {
    const dropdown = new BrowserDropdown();
    field.focus();
    dropdown.pressed(field, { trusted: false, button: 0 });
    dropdown.pressed(field, { trusted: true, button: 2 });
    expect(dropdown.close(field)).toBe(false);
  });

  it("forgets the click once the field loses focus (the browser closed its list then)", () => {
    const dropdown = new BrowserDropdown();
    field.focus();
    dropdown.pressed(field, click);
    other.focus();
    dropdown.left(field);
    field.focus();
    expect(dropdown.close(field)).toBe(false);
  });

  it("does nothing for a field without focus, or another field than the one clicked", () => {
    const dropdown = new BrowserDropdown();
    dropdown.pressed(field, click);
    expect(dropdown.close(field)).toBe(false);
    other.focus();
    expect(dropdown.close(other)).toBe(false);
    expect(document.activeElement).toBe(other);
  });
});
