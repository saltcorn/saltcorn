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

// A table provider's rows are not in SQL, so aggregations over their database
// child rows, and array_agg of keys to them, can't use SQL subqueries or joins.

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

afterAll(db.close);
beforeAll(async () => {
  await resetSchemaMod();
  getState()!.registerPlugin("provider_plugin", provider_plugin as any);
  await Table.create("AggPeople", { provider_name: "provpeople" });
  const addr = await Table.create("AggAddress");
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
    type: "Key to AggPeople",
    attributes: { summary_field: "name" },
  });
  const team = await Table.create("AggTeam");
  await Field.create({
    table: team,
    name: "tname",
    label: "Team",
    type: "String",
  });
  await getState()!.refresh_tables();
  const member = await Table.create("AggMember");
  await Field.create({
    table: member,
    name: "team",
    label: "Team",
    type: "Key to AggTeam",
  });
  await Field.create({
    table: member,
    name: "person",
    label: "Person",
    type: "Key to AggPeople",
    attributes: { summary_field: "name" },
  });
  await getState()!.refresh_tables();
  await T("AggAddress").insertRow({ street: "Elm St", owner: 1 });
  await T("AggAddress").insertRow({ street: "Oak St", owner: 1 });
  await T("AggAddress").insertRow({ street: "Pine St", owner: 2 });
  await T("AggTeam").insertRow({ tname: "Reds" });
  await T("AggTeam").insertRow({ tname: "Blues" });
  await T("AggMember").insertRow({ team: 1, person: 1 });
  await T("AggMember").insertRow({ team: 1, person: 2 });
  await T("AggMember").insertRow({ team: 1 });
});

const byName = (rows: any[], key: string) =>
  Object.fromEntries(rows.map((r) => [r.name, r[key]]));

describe("aggregations on a provider table", () => {
  it("counts database child rows", async () => {
    const rows = await T("AggPeople").getJoinedRows({
      aggregations: {
        n: {
          table: "AggAddress",
          ref: "owner",
          field: "id",
          aggregate: "Count",
        },
      },
    });
    const counts = byName(rows, "n");
    expect(Number(counts.Alice)).toBe(2);
    expect(Number(counts.Bob)).toBe(1);
    expect(Number(counts.Carol)).toBe(0);
  });
  it("applies the aggregation where", async () => {
    const rows = await T("AggPeople").getJoinedRows({
      aggregations: {
        n: {
          table: "AggAddress",
          ref: "owner",
          field: "id",
          aggregate: "Count",
          where: { street: "Elm St" },
        },
      },
    });
    const counts = byName(rows, "n");
    expect(Number(counts.Alice)).toBe(1);
    expect(Number(counts.Bob)).toBe(0);
  });
  it("collects child values with array_agg", async () => {
    const rows = await T("AggPeople").getJoinedRows({
      aggregations: {
        streets: {
          table: "AggAddress",
          ref: "owner",
          field: "street",
          aggregate: "array_agg",
        },
      },
    });
    const streets = byName(rows, "streets");
    expect([...streets.Alice].sort()).toEqual(["Elm St", "Oak St"]);
    expect(streets.Carol).toBe(null);
  });
  it("shows the count in a list view", async () => {
    const view = await View.create({
      name: "AggPeopleList",
      table_id: T("AggPeople").id,
      viewtemplate: "List",
      min_role: 100,
      configuration: {
        columns: [
          { type: "Field", field_name: "name", fieldview: "as_text" },
          {
            type: "Aggregation",
            agg_relation: "AggAddress.owner",
            agg_field: "id",
            stat: "Count",
            aggwhere: "",
          },
        ],
      },
    });
    const html = await view.run({}, mockReqRes);
    expect(html).toMatch(/Alice<\/td><td>2<\/td>/);
    expect(html).toMatch(/Carol<\/td><td>0<\/td>/);
  });
  it("shows the count in a show view", async () => {
    const view = await View.create({
      name: "AggPeopleShow",
      table_id: T("AggPeople").id,
      viewtemplate: "Show",
      min_role: 100,
      configuration: {
        layout: {
          above: [
            { type: "blank", contents: "addresses:" },
            {
              type: "aggregation",
              agg_relation: "AggAddress.owner",
              agg_field: "id",
              stat: "Count",
            },
          ],
        },
        columns: [
          {
            type: "Aggregation",
            agg_relation: "AggAddress.owner",
            agg_field: "id",
            stat: "Count",
          },
        ],
      },
    });
    const html = await view.run({ id: 1 }, mockReqRes);
    expect(html.replace(/<[^>]+>/g, "")).toContain("addresses:2");
  });
});

describe("array_agg of a key to a provider table", () => {
  it("collects the summary field", async () => {
    const rows = await T("AggTeam").getJoinedRows({
      aggregations: {
        names: {
          table: "AggMember",
          ref: "team",
          field: "person",
          aggregate: "array_agg",
        },
      },
      orderBy: "id",
    });
    expect([...rows[0].names].sort()).toEqual(["Alice", "Bob"]);
    expect(rows[1].names).toBe(null);
  });
  it("still counts the keys", async () => {
    const rows = await T("AggTeam").getJoinedRows({
      aggregations: {
        n: {
          table: "AggMember",
          ref: "team",
          field: "person",
          aggregate: "Count",
        },
      },
      orderBy: "id",
    });
    expect(Number(rows[0].n)).toBe(2);
  });
});
