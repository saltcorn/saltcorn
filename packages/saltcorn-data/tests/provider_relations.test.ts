import Table from "../models/table.js";
import Field from "../models/field.js";
import View from "../models/view.js";
import db from "../db/index.js";
import * as mocks from "./mocks.js";
import { getState } from "../db/state.js";
import basePluginMod from "../base-plugin/index.js";
import resetSchemaMod from "../db/reset_schema.js";
import { assertIsSet } from "./assertions.js";
import {
  afterAll,
  describe,
  it,
  expect,
  beforeAll,
} from "@saltcorn/db-common/test_expect";
const { mockReqRes } = mocks;
getState()!.registerPlugin("base", basePluginMod);

// A view embedded through a relation is filtered with an SQL subquery along the
// relation path. When a provider table is on that path, or is the embedded
// view's table, the path is looked up instead.

const people = [
  { id: 1, name: "Alice" },
  { id: 2, name: "Bob" },
  { id: 3, name: "Carol" },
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
      ],
      get_table: () => ({ getRows: async () => people.map((p) => ({ ...p })) }),
    },
  },
};

const T = (name: string) => {
  const t = Table.findOne({ name });
  assertIsSet(t);
  return t;
};
const ids: { [nm: string]: number } = {};

afterAll(db.close);
beforeAll(async () => {
  await resetSchemaMod();
  getState()!.registerPlugin("provider_plugin", provider_plugin as any);
  await Table.create("RelPeople", { provider_name: "provpeople" });
  const account = await Table.create("RelAccount");
  await Field.create({
    table: account,
    name: "name",
    label: "Name",
    type: "String",
  });
  await Field.create({
    table: account,
    name: "holder",
    label: "Holder",
    type: "Key to RelPeople",
    attributes: { summary_field: "name" },
  });
  await getState()!.refresh_tables();
  const ledger = await Table.create("RelLedger");
  await Field.create({
    table: ledger,
    name: "account",
    label: "Account",
    type: "Key to RelAccount",
  });
  await Field.create({
    table: ledger,
    name: "payee",
    label: "Payee",
    type: "Key to RelPeople",
    attributes: { summary_field: "name" },
  });
  await Field.create({
    table: ledger,
    name: "amount",
    label: "Amount",
    type: "Integer",
  });
  await getState()!.refresh_tables();
  for (const [name, holder] of [
    ["Savings", 1],
    ["Checking", 1],
    ["Travel", 2],
  ] as const)
    ids[name] = await T("RelAccount").insertRow({ name, holder });
  for (const [nm, account, payee, amount] of [
    ["L100", "Savings", 2, 100],
    ["L50", "Savings", 3, 50],
    ["L20", "Travel", 2, 20],
    ["L5", "Travel", null, 5],
  ] as const)
    ids[nm] = await T("RelLedger").insertRow({
      account: ids[account],
      payee,
      amount,
    });
  await View.create({
    name: "RelShowPerson",
    table_id: T("RelPeople").id,
    viewtemplate: "Show",
    min_role: 100,
    configuration: {
      layout: {
        above: [
          { type: "blank", contents: "PERSON:" },
          { type: "field", field_name: "name", fieldview: "as_text" },
        ],
      },
      columns: [{ type: "Field", field_name: "name", fieldview: "as_text" }],
    },
  });
  for (const [name, tname, field_name] of [
    ["RelListAccounts", "RelAccount", "name"],
    ["RelListLedger", "RelLedger", "amount"],
  ])
    await View.create({
      name,
      table_id: T(tname).id,
      viewtemplate: "List",
      min_role: 100,
      configuration: {
        columns: [{ type: "Field", field_name, fieldview: "show" }],
      },
    });
});

let viewCount = 0;
// a Show view of host embedding view through relation, run for row id
const embed = async (
  host: string,
  view: string,
  relation: string,
  id: number
) => {
  const hostView = await View.create({
    name: `RelHost${viewCount++}`,
    table_id: T(host).id,
    viewtemplate: "Show",
    min_role: 100,
    configuration: {
      layout: {
        above: [{ type: "view", name: "e", view, state: "shared", relation }],
      },
      columns: [],
    },
  });
  return await hostView.run({ id }, mockReqRes);
};
const cells = (html: string) =>
  [...html.matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((m) => m[1]).sort();
const totalRows = (html: string) =>
  html.match(/data-sc-total-rows="(\d+)"/)?.[1];

describe("view relations onto a provider table", () => {
  it("shows the provider row through two keys", async () => {
    // L100 -> Savings -> Alice
    const html = await embed(
      "RelLedger",
      "RelShowPerson",
      ".RelLedger.account.holder",
      ids.L100
    );
    expect(html).toContain("PERSON:Alice");
  });
  it("shows the provider row through one key", async () => {
    const html = await embed(
      "RelAccount",
      "RelShowPerson",
      ".RelAccount.holder",
      ids.Travel
    );
    expect(html).toContain("PERSON:Bob");
  });
  it("lists children of a provider row", async () => {
    const html = await embed(
      "RelPeople",
      "RelListAccounts",
      ".RelPeople.RelAccount$holder",
      2
    );
    expect(cells(html)).toEqual(["Travel"]);
  });
});

describe("view relations through a provider table", () => {
  it("lists rows with the same provider key", async () => {
    // payee of L100 is Bob: L100 and L20
    const html = await embed(
      "RelLedger",
      "RelListLedger",
      ".RelLedger.payee.RelLedger$payee",
      ids.L100
    );
    expect(cells(html)).toEqual(["100", "20"]);
    expect(totalRows(html)).toBe("2");
  });
  it("lists rows of another table with the same provider key", async () => {
    // payee of L100 is Bob, who holds Travel
    const html = await embed(
      "RelLedger",
      "RelListAccounts",
      ".RelLedger.payee.RelAccount$holder",
      ids.L100
    );
    expect(cells(html)).toEqual(["Travel"]);
  });
  it("lists rows through a key and the provider table", async () => {
    // L100 -> Savings -> Alice, who holds Savings and Checking
    const html = await embed(
      "RelLedger",
      "RelListAccounts",
      ".RelLedger.account.holder.RelAccount$holder",
      ids.L100
    );
    expect(cells(html)).toEqual(["Checking", "Savings"]);
    expect(totalRows(html)).toBe("2");
  });
  it("lists nothing when the path ends without a key", async () => {
    // L5 has no payee
    const html = await embed(
      "RelLedger",
      "RelListAccounts",
      ".RelLedger.payee.RelAccount$holder",
      ids.L5
    );
    expect(cells(html)).toEqual([]);
    expect(totalRows(html)).toBe("0");
  });
});
