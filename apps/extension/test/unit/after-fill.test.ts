import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { watchFill } from "../../src/report/after-fill.ts";
import type { AfterFill } from "../../src/report/types.ts";

beforeEach(() => {
  document.body.innerHTML = '<input id="user"><input id="pass" type="password">';
});
afterEach(() => {
  document.body.replaceChildren();
});

const set = (id: string, value: string) => {
  (document.getElementById(id) as HTMLInputElement).value = value;
};
const fill = () => {
  set("user", "jane");
  set("pass", "secret");
  return "filled";
};

/** What's told of `fill` after the page did `then`. */
function after(then: () => void, how: () => string = fill): AfterFill[] {
  const told: AfterFill[] = [];
  let check: (() => void) | undefined;
  watchFill(
    how,
    (what) => told.push(what),
    (later) => {
      check = later;
    },
  );
  expect(told).toEqual([]);
  then();
  check?.();
  return told;
}

describe("the values a fill left", () => {
  it("are kept, emptied, changed, or gone with their fields", () => {
    expect(after(() => {})).toEqual(["kept"]);
    expect(after(() => set("pass", ""))).toEqual(["cleared"]);
    expect(after(() => set("pass", "other"))).toEqual(["changed"]);
    expect(after(() => document.getElementById("pass")?.remove())).toEqual(["gone"]);
  });

  it("were there already, or never stayed at all", () => {
    fill();
    expect(after(() => {})).toEqual(["kept"]);
    set("user", "");
    set("pass", "");
    expect(
      after(
        () => {},
        () => "filled",
      ),
    ).toEqual(["cleared"]);
  });

  it("are nothing to follow when nothing was filled", () => {
    expect(
      after(
        () => {},
        () => "no-fields",
      ),
    ).toEqual([]);
  });
});
