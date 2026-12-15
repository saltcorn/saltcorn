import Table from "../models/table.js";
import Field from "../models/field.js";
import db from "../db/index.js";
import { getState } from "../db/state.js";
import basePluginMod from "../base-plugin/index.js";
import resetSchemaMod from "../db/reset_schema.js";
import fixturesMod from "../db/fixtures.js";
import { assertIsSet } from "./assertions.js";
import {
  afterAll,
  describe,
  it,
  expect,
  beforeAll,
} from "@saltcorn/db-common/test_expect";
import { add_free_variables_to_joinfields } from "../plugin-helper.js";
import * as expressionModule from "../models/expression.js";
const { freeVariables, recalculate_for_stored } = expressionModule;
getState()!.registerPlugin("base", basePluginMod);

// Joins from a database table onto a table provider's table are resolved
// with lookupFunction (not SQL joins), and must then be renamed into nested
// objects by joinfield_renamer for dot-notation expressions.

const people = [
  { id: 1, name: "Alice", favbook: 1 },
  { id: 2, name: "Bob", favbook: 2 },
];

const provider_plugin = {
  sc_plugin_api_version: 1,
  table_providers: {
    provpeople: {
      configuration_workflow: () => null,
      fields: () => [
        {
          name: "id",
          label: "ID",
          type: "Integer",
          primary_key: true,
          is_unique: true,
        },
        { name: "name", label: "Name", type: "String" },
        {
          name: "favbook",
          label: "Favourite book",
          type: "Key",
          reftable_name: "books",
        },
      ],
      get_table: () => ({ getRows: async () => people.map((p) => ({ ...p })) }),
    },
  },
};

afterAll(db.close);
beforeAll(async () => {
  await resetSchemaMod();
  await fixturesMod();
  getState()!.registerPlugin("provider_plugin", provider_plugin as any);
  await Table.create("ProvPeople", { provider_name: "provpeople" });
  const addr = await Table.create("ProvAddress");
  await Field.create({
    table: addr,
    name: "street",
    label: "Street",
    type: "String",
  });
  await Field.create({
    table: addr,
    name: "owner",
    label: "Owner",
    type: "Key to ProvPeople",
  });
  await getState()!.refresh_tables();
});

const addrTable = () => {
  const t = Table.findOne({ name: "ProvAddress" });
  assertIsSet(t);
  return t;
};

const joinFieldsFor = (expression: string) => {
  const joinFields: any = {};
  add_free_variables_to_joinfields(
    freeVariables(expression),
    joinFields,
    addrTable().fields
  );
  return joinFields;
};

describe("getJoinedRows onto provider table", () => {
  it("inserts a row", async () => {
    await addrTable().insertRow({ street: "Elm St", owner: 1 });
  });
  it("looks up explicit joinfield", async () => {
    const rows = await addrTable().getJoinedRows({
      joinFields: { owner_name: { ref: "owner", target: "name" } },
    });
    expect(rows.length).toBe(1);
    expect(rows[0].owner_name).toBe("Alice");
    expect(rows[0].owner).toBe(1);
  });
  it("looks up dot notation joinfield", async () => {
    const joinFields = joinFieldsFor("owner.name");
    expect(joinFields.owner_name.rename_object).toEqual(["owner", "name"]);
    const rows = await addrTable().getJoinedRows({ joinFields });
    expect(rows.length).toBe(1);
    expect(rows[0].owner.name).toBe("Alice");
    expect(rows[0].owner.id).toBe(1);
  });
  it("looks up half-h notation joinfield", async () => {
    const rows = await addrTable().getJoinedRows({
      joinFields: joinFieldsFor("ownerⱵname"),
    });
    expect(rows.length).toBe(1);
    expect(rows[0]["ownerⱵname"]).toBe("Alice");
    expect(rows[0].owner).toBe(1);
  });
  it("looks up dot notation through joinfield", async () => {
    const rows = await addrTable().getJoinedRows({
      joinFields: joinFieldsFor("owner.favbook.author"),
    });
    expect(rows.length).toBe(1);
    expect(rows[0].owner.favbook.author).toBe("Herman Melville");
    expect(rows[0].owner.id).toBe(1);
  });
  it("looks up half-h notation through joinfield", async () => {
    const rows = await addrTable().getJoinedRows({
      joinFields: joinFieldsFor("ownerⱵfavbookⱵauthor"),
    });
    expect(rows.length).toBe(1);
    expect(rows[0]["ownerⱵfavbookⱵauthor"]).toBe("Herman Melville");
  });
  it("looks up dot and half-h notation together", async () => {
    const rows = await addrTable().getJoinedRows({
      joinFields: {
        ...joinFieldsFor("owner.name"),
        ...joinFieldsFor("ownerⱵfavbookⱵauthor"),
      },
    });
    expect(rows[0].owner.name).toBe("Alice");
    expect(rows[0]["ownerⱵfavbookⱵauthor"]).toBe("Herman Melville");
  });
  it("returns null for missing key", async () => {
    const id = await addrTable().insertRow({ street: "Nowhere" });
    const rows = await addrTable().getJoinedRows({
      where: { id },
      joinFields: {
        ...joinFieldsFor("owner.name"),
        ...joinFieldsFor("ownerⱵname"),
      },
    });
    expect(rows[0].owner.name).toBeFalsy();
    expect(rows[0]["ownerⱵname"]).toBeFalsy();
    await addrTable().deleteRows({ id });
  });
});

describe("stored calculated fields onto provider table", () => {
  const calcFields: [string, string][] = [
    ["owner_name_dot", "owner.name"],
    ["owner_name_h", "ownerⱵname"],
    ["owner_author_dot", "owner.favbook.author"],
    ["owner_author_h", "ownerⱵfavbookⱵauthor"],
  ];
  it("creates fields and recalculates existing rows", async () => {
    for (const [name, expression] of calcFields)
      await Field.create({
        table: addrTable(),
        name,
        label: name,
        type: "String",
        calculated: true,
        stored: true,
        expression,
      });
    await getState()!.refresh_tables();
    await recalculate_for_stored(addrTable());
    const rows = await addrTable().getRows({ street: "Elm St" });
    expect(rows.length).toBe(1);
    expect(rows[0].owner_name_dot).toBe("Alice");
    expect(rows[0].owner_name_h).toBe("Alice");
    expect(rows[0].owner_author_dot).toBe("Herman Melville");
    expect(rows[0].owner_author_h).toBe("Herman Melville");
  });
  it("calculates on insert", async () => {
    const id = await addrTable().insertRow({ street: "Oak St", owner: 2 });
    const row = await addrTable().getRow({ id });
    expect(row?.owner_name_dot).toBe("Bob");
    expect(row?.owner_name_h).toBe("Bob");
    expect(row?.owner_author_dot).toBe("Leo Tolstoy");
    expect(row?.owner_author_h).toBe("Leo Tolstoy");
  });
  it("recalculates on update of key", async () => {
    const t = addrTable();
    const row0 = await t.getRow({ street: "Oak St" });
    assertIsSet(row0);
    await t.updateRow({ owner: 1 }, row0.id);
    const row = await t.getRow({ id: row0.id });
    expect(row?.owner_name_dot).toBe("Alice");
    expect(row?.owner_name_h).toBe("Alice");
    expect(row?.owner_author_dot).toBe("Herman Melville");
    expect(row?.owner_author_h).toBe("Herman Melville");
  });
});

// Keys to a provider table have no foreign key constraint, so changing a
// field's type to or from one must not add or replace a constraint on it.
describe("changing field type to and from key to provider table", () => {
  const tcTable = () => {
    const t = Table.findOne({ name: "ProvTypeChange" });
    assertIsSet(t);
    return t;
  };
  // as routes/fields.ts calls it: "Key to X" becomes {type: "Key", reftable_name}
  const changeType = async (
    name: string,
    type: string,
    reftable_name?: string
  ) => {
    const field = tcTable().getField(name);
    assertIsSet(field);
    await field.update(reftable_name ? { type, reftable_name } : { type });
    await getState()!.refresh_tables();
    const changed = tcTable().getField(name);
    assertIsSet(changed);
    return changed;
  };
  const lookup = async (ref: string, target: string) => {
    const rows = await tcTable().getJoinedRows({
      where: { id: 1 },
      joinFields: { jv: { ref, target } },
    });
    return rows[0]?.jv;
  };
  it("creates table", async () => {
    const tc = await Table.create("ProvTypeChange");
    await Field.create({
      table: tc,
      name: "int_to_key",
      label: "I",
      type: "Integer",
    });
    await Field.create({
      table: tc,
      name: "book_to_prov",
      label: "B",
      type: "Key to books",
    });
    await Field.create({
      table: tc,
      name: "prov_to_book",
      label: "P",
      type: "Key to ProvPeople",
    });
    await Field.create({
      table: tc,
      name: "prov_to_int",
      label: "Q",
      type: "Key to ProvPeople",
    });
    await getState()!.refresh_tables();
    await tcTable().insertRow({
      int_to_key: 1,
      book_to_prov: 2,
      prov_to_book: 1,
      prov_to_int: 2,
    });
  });
  it("changes Integer to key to provider table", async () => {
    const f = await changeType("int_to_key", "Key", "ProvPeople");
    expect(f.is_fkey).toBe(true);
    expect(f.reftable_name).toBe("ProvPeople");
    expect(await lookup("int_to_key", "name")).toBe("Alice");
  });
  it("changes key to table to key to provider table", async () => {
    const f = await changeType("book_to_prov", "Key", "ProvPeople");
    expect(f.reftable_name).toBe("ProvPeople");
    expect(await lookup("book_to_prov", "name")).toBe("Bob");
    // the books constraint is gone: no book has id 99
    if (!db.isSQLite) {
      const id = await tcTable().insertRow({ book_to_prov: 99 });
      await tcTable().deleteRows({ id });
    }
  });
  it("changes key to provider table to key to table", async () => {
    const f = await changeType("prov_to_book", "Key", "books");
    expect(f.reftable_name).toBe("books");
    expect(await lookup("prov_to_book", "author")).toBe("Herman Melville");
    // the books constraint is in place: no book has id 99
    if (!db.isSQLite)
      await expect(tcTable().insertRow({ prov_to_book: 99 })).rejects.toThrow();
  });
  it("changes key to provider table to Integer", async () => {
    const f = await changeType("prov_to_int", "Integer");
    expect(f.is_fkey).toBe(false);
    const row = await tcTable().getRow({ id: 1 });
    expect(row?.prov_to_int).toBe(2);
  });
  it("enables fkey constraints on a table with a key to provider table", async () => {
    await addrTable().enable_fkey_constraints();
  });
});

// From a database table through another database table onto a provider
// table: SQL can't join the provider table, so the whole path is looked up.
describe("joins onto provider table through a database table", () => {
  const letterTable = () => {
    const t = Table.findOne({ name: "ProvLetter" });
    assertIsSet(t);
    return t;
  };
  const letterJoinFields = (expression: string) => {
    const joinFields: any = {};
    add_free_variables_to_joinfields(
      freeVariables(expression),
      joinFields,
      letterTable().fields
    );
    return joinFields;
  };
  it("creates table", async () => {
    const letter = await Table.create("ProvLetter");
    await Field.create({
      table: letter,
      name: "subject",
      label: "Subject",
      type: "String",
    });
    await Field.create({
      table: letter,
      name: "addr",
      label: "Address",
      type: "Key to ProvAddress",
    });
    await getState()!.refresh_tables();
    const elm = await addrTable().getRow({ street: "Elm St" });
    assertIsSet(elm);
    expect(elm.owner).toBe(1);
    await letterTable().insertRow({ subject: "Hi", addr: elm.id });
  });
  it("looks up explicit through joinfield", async () => {
    const rows = await letterTable().getJoinedRows({
      joinFields: {
        owner_name: { ref: "addr", through: "owner", target: "name" },
      },
    });
    expect(rows[0].owner_name).toBe("Alice");
  });
  it("looks up dot notation joinfield", async () => {
    const rows = await letterTable().getJoinedRows({
      joinFields: letterJoinFields("addr.owner.name"),
    });
    expect(rows[0].addr.owner.name).toBe("Alice");
  });
  it("looks up half-h notation joinfield", async () => {
    const rows = await letterTable().getJoinedRows({
      joinFields: letterJoinFields("addrⱵownerⱵname"),
    });
    expect(rows[0]["addrⱵownerⱵname"]).toBe("Alice");
  });
  it("looks up three hops", async () => {
    const rows = await letterTable().getJoinedRows({
      joinFields: letterJoinFields("addr.owner.favbook.author"),
    });
    expect(rows[0].addr.owner.favbook.author).toBe("Herman Melville");
  });
  it("calculates stored field and recalculates when the address changes owner", async () => {
    await Field.create({
      table: letterTable(),
      name: "owner_name",
      label: "Owner name",
      type: "String",
      calculated: true,
      stored: true,
      expression: "addr.owner.name",
    });
    await getState()!.refresh_tables();
    const letter = await letterTable().getRow({ subject: "Hi" });
    expect(letter?.owner_name).toBe("Alice");
    await addrTable().updateRow({ owner: 2 }, letter?.addr);
    const letter1 = await letterTable().getRow({ subject: "Hi" });
    expect(letter1?.owner_name).toBe("Bob");
  });
});
