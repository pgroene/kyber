/**
 * Markdown tables in AI answers become real tables. The renderer knew no
 * tables, so every row ended up in one paragraph, glued together by spaces.
 */

import { makePanel } from "../helpers.js";
import { splitInlineTable, tableCells } from "kyber-www/src/ai-mixin.js";

const TABLE = [
  "Last month:",
  "",
  "| Source | kWh total | kWh/day |",
  "|--------|-----------:|:-------:|",
  "| Grid | 412.50 | **13.75** |",
  "| Solar | 655.20 | 21.84 |",
  "",
  "Text after.",
].join("\n");

function render(text) {
  const { element } = makePanel();
  const box = document.createElement("div");
  element._renderMarkdown(text, box, () => {});
  return box;
}

const rows = (table) => [...table.querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => c.textContent));

describe("markdown tables", () => {
  it("renders header, rows and the text around them", () => {
    const box = render(TABLE);
    const table = box.querySelector(".md-table-wrap > table.md-table");
    expect(rows(table)).toEqual([
      ["Source", "kWh total", "kWh/day"],
      ["Grid", "412.50", "13.75"],
      ["Solar", "655.20", "21.84"],
    ]);
    expect(table.querySelectorAll("thead th")).toHaveLength(3);
    expect([...box.querySelectorAll("p")].map((p) => p.textContent.trim())).toEqual(["Last month:", "Text after."]);
  });

  it("takes the column alignment from the separator line", () => {
    const cells = render(TABLE).querySelectorAll("tbody tr:first-child td");
    expect([...cells].map((c) => c.style.textAlign)).toEqual(["", "right", "center"]);
  });

  it("bold in a cell is bold text, not a choice button", () => {
    const box = render(TABLE);
    expect(box.querySelector("td strong").textContent).toBe("13.75");
    expect(box.querySelector(".inline-choice")).toBeNull();
  });

  it("a table squeezed into one line is split into its rows", () => {
    const line = "| Source | kWh | |--------|-----| | Grid | 412.50 | | Total | 1067.70 |";
    expect(splitInlineTable(line)).toEqual([
      "| Source | kWh |", "| --------|----- |", "| Grid | 412.50 |", "| Total | 1067.70 |",
    ]);
    expect(rows(render(line).querySelector("table"))).toEqual([
      ["Source", "kWh"], ["Grid", "412.50"], ["Total", "1067.70"],
    ]);
  });

  it("short rows are padded, long rows cut to the header", () => {
    const table = render("| a | b |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |").querySelector("table");
    expect(rows(table)).toEqual([["a", "b"], ["1", ""], ["1", "2"]]);
  });

  it("pipes without a separator line stay text", () => {
    const box = render("Value | Unit\n| only | one line |");
    expect(box.querySelector("table")).toBeNull();
    expect(box.textContent).toContain("| only | one line |");
  });

  it("tableCells drops the outer pipes", () => {
    expect(tableCells("| a | b |")).toEqual(["a", "b"]);
  });
});
