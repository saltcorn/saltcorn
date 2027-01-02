import { describe, it, expect, jest } from "@saltcorn/db-common/test_expect";
import React from "react";
import renderer from "react-test-renderer";

jest.mock("@craftjs/core", () => ({
  Element: () => null,
  useEditor: jest.fn(),
  useNode: jest.fn(),
}));

// required after jest.mock so they pick up the mocked @craftjs/core
const { ToolboxEdit } = require("../src/components/Toolbox");
const { default: optionsCtx } = require("../src/components/context");

const renderFieldElem = (fields, field_view_options) => {
  const create = jest.fn();
  require("@craftjs/core").useEditor.mockReturnValue({
    connectors: { create },
  });
  const root = renderer.create(
    <optionsCtx.Provider
      value={{
        fields,
        field_view_options,
        actions: ["Save"],
        images: [],
        views: [],
        parent_field_list: [],
      }}
    >
      <ToolboxEdit expanded={false} />
    </optionsCtx.Provider>,
    { createNodeMock: () => ({}) }
  ).root;
  const elem = root.find(
    (node) => node.type === "div" && node.props.title === "Field"
  );
  const created = create.mock.calls
    .map(([, child]) => child.props)
    .find((props) => "fieldview" in props && "name" in props);
  return { elem, created };
};

describe("edit toolbox", () => {
  it("disables the field element if the table has no fields", () => {
    const { elem, created } = renderFieldElem([], {});
    expect(elem.props.className).toContain("text-muted");
    expect(created).toBe(undefined);
  });

  it("creates the first field", () => {
    const { elem, created } = renderFieldElem([{ name: "title" }], {
      title: ["edit", "textarea"],
    });
    expect(elem.props.className).not.toContain("text-muted");
    expect(created.name).toBe("title");
    expect(created.fieldview).toBe("edit");
  });

  it("creates a key field without a fieldview", () => {
    const { created } = renderFieldElem(
      [{ name: "author", is_fkey: true }],
      {}
    );
    expect(created.name).toBe("author");
    expect(created.fieldview).toBe("");
  });
});
