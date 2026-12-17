import db from "@saltcorn/data/db/index";
import pack from "../models/pack.js";
const {
  table_pack,
  view_pack,
  plugin_pack,
  page_pack,
  page_group_pack,
  library_pack,
  trigger_pack,
  role_pack,
  tag_pack,
  model_pack,
  model_instance_pack,
  fetch_available_packs,
  fetch_pack_by_name,
  install_pack,
  can_install_pack,
  uninstall_pack,
  create_pack_from_tag,
} = pack;
import * as utils from "@saltcorn/data/utils";
const { isStale } = utils;
import { getState } from "@saltcorn/data/db/state";
import basePlugin from "@saltcorn/data/base-plugin";
import reset from "@saltcorn/data/db/reset_schema";
import fixtures from "@saltcorn/data/db/fixtures";
import Table from "@saltcorn/data/models/table";
import Field from "@saltcorn/data/models/field";
import Tag from "@saltcorn/data/models/tag";
import backup from "../models/backup.js";
import { Pack } from "@saltcorn/types/base_types";
import {
  afterAll,
  describe,
  it,
  expect,
  beforeAll,
  jest,
} from "@saltcorn/db-common/test_expect";
import Trigger from "@saltcorn/data/models/trigger";
import PageGroup from "@saltcorn/data/models/page_group";
import WorkflowStep from "@saltcorn/data/models/workflow_step";
import { assertIsSet } from "@saltcorn/data/tests/assertions";
import View from "@saltcorn/data/models/view";
import { instanceOfType } from "@saltcorn/types/common_types";

//import Trigger from "@saltcorn/data/models/trigger";

getState()!.registerPlugin("base", basePlugin);

beforeAll(async () => {
  await reset();
  await fixtures();
});

afterAll(async () => {
  await reset();
  await fixtures();

  await db.close();
});
jest.setTimeout(30000);

describe("pack create", () => {
  // table packs
  it("creates table pack", async () => {
    const tpack = await table_pack("patients");
    expect(tpack.fields!.length > 1).toBe(true);
    expect(tpack.name).toBe("patients");
  });

  it("creates table pack for patients 2", async () => {
    const table = Table.findOne({ name: "patients" });
    expect(table !== null).toBe(true);
    const tpack = await table_pack(table !== null ? table : "patients");
    expect(tpack.fields!.length > 1).toBe(true);
    expect(tpack.name).toBe("patients");
  });

  it("creates table pack for users", async () => {
    const tpack = await table_pack("users");
    expect(tpack.fields!.length > 1).toBe(true);
    expect(tpack.name).toBe("users");
  });

  it("creates table pack for non existing table", async () => {
    try {
      await table_pack("nonexist_table");
    } catch (error: any) {
      expect(error.message).toMatch("Unable to find table 'nonexist_table'");
    }
  });

  // view packs
  it("creates view pack", async () => {
    const vpack = await view_pack("authorlist");
    expect(vpack).toEqual({
      attributes: null,
      configuration: {
        columns: [
          { field_name: "author", state_field: "on", type: "Field" },
          { type: "ViewLink", view: "Own:authorshow" },
          { action_name: "Delete", type: "Action" },
          {
            agg_field: "name",
            agg_relation: "patients.favbook",
            stat: "Count",
            type: "Aggregation",
          },
        ],
      },
      exttable_name: null,
      min_role: 100,
      name: "authorlist",
      description: "",
      menu_label: undefined,
      slug: null,
      table: "books",
      viewtemplate: "List",
      default_render_page: null,
    });
  });

  it("creates view pack for non existing view", async () => {
    try {
      await view_pack("nonexist_view");
    } catch (error: any) {
      expect(error.message).toMatch("Unable to find view 'nonexist_view'");
    }
  });

  // plugin packs
  it("creates plugin pack", async () => {
    const ppack = await plugin_pack("base");
    expect(ppack).toStrictEqual({
      configuration: null,
      location: "@saltcorn/base-plugin",
      name: "base",
      deploy_private_key: null,
      source: "npm",
      version: "latest",
    });
  });

  it("creates plugin pack for non existing plugin", async () => {
    try {
      await plugin_pack("nonexist_plugin");
    } catch (error: any) {
      expect(error.message).toMatch("Unable to find plugin 'nonexist_plugin'");
    }
  });

  // page packs
  it("creates page pack", async () => {
    const ppack = await page_pack("a_page");
    expect(ppack).toEqual({
      name: "a_page",
      title: "grgw",
      attributes: null,
      description: "rgerg",
      menu_label: undefined,
      min_role: 100,
      layout: {
        above: [
          {
            type: "blank",
            block: false,
            contents: "Hello world",
            textStyle: "",
          },
          { type: "line_break" },
          { type: "blank", isHTML: true, contents: "<h1> foo</h1>" },
          {
            url: "https://saltcorn.com/",
            text: "Click here",
            type: "link",
            block: false,
            textStyle: "",
          },
          {
            type: "card",
            title: "header",
            contents: {
              above: [
                null,
                {
                  aligns: ["left", "left"],
                  widths: [6, 6],
                  besides: [
                    {
                      above: [
                        null,
                        {
                          type: "blank",
                          block: false,
                          contents: "Hello world",
                          textStyle: "",
                        },
                      ],
                    },
                    {
                      above: [
                        null,
                        {
                          type: "blank",
                          block: false,
                          contents: "Bye bye",
                          textStyle: "",
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        ],
      },
      fixed_states: {},
      root_page_for_roles: [],
    });
  });

  it("creates page pack for non existing page", async () => {
    try {
      await page_pack("nonexist_page");
    } catch (error: any) {
      expect(error.message).toMatch("Unable to find page 'nonexist_page'");
    }
  });

  it("creates page group pack", async () => {
    const groupPack = await page_group_pack("page_group");
    expect(groupPack).toEqual({
      name: "page_group",
      description: null,
      min_role: 100,
      random_allocation: false,
      members: [
        {
          page_name: "iPhone SE",
          description: null,
          sequence: 1,
          eligible_formula:
            "width < 380 && height < 670 && user.id === 1 && locale === 'en'",
        },
        {
          page_name: "iPhone XR",
          description: null,
          sequence: 2,
          eligible_formula:
            "width < 415 && height < 900 && user.id === 1 && locale === 'en'",
        },
        {
          page_name: "Surface Pro 7",
          description: null,
          sequence: 3,
          eligible_formula:
            "width < 915 && height < 1370 && user.id === 1 && locale === 'en'",
        },
        {
          page_name: "Laptop",
          description: null,
          sequence: 4,
          eligible_formula:
            "width <= 1920 && height <= 1000 && user.id === 1 && locale === 'en'",
        },
      ],
    });
  });

  it("creates page pack for non existing page group", async () => {
    try {
      await page_group_pack("nonexist_page_group");
    } catch (error: any) {
      expect(error.message).toMatch(
        "Unable to find page group 'nonexist_page_group'"
      );
    }
  });

  // todo library packs - needs to add library to fixture
  // trigger packs
  it("creates trigger pack", async () => {
    // triggers
    await Trigger.create({
      name: "NeverActionTrigger",
      action: "webhook",
      description: "This is test trigger1",
      //table_id: null
      when_trigger: "Never",
      configuration: {
        // from https://requestbin.com/
        // to inspect https://pipedream.com/sources/dc_jku44wk
        url: "https://b6af540a71dce96ec130de5a0c47ada6.m.pipedream.net",
      },
    });

    const trpack = await trigger_pack("NeverActionTrigger");
    //expect(trpack.name ).toBe(true);
    expect(trpack.when_trigger).toBe("Never");
  });

  it("creates trigger pack", async () => {
    const trigger = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "mywf",
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "first_step",
      next_step: "second_step",
      action_name: "run_js_code",
      initial_step: true,
      configuration: { code: `return {x:1}` },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "second_step",
      next_step: "third_step",
      action_name: "run_js_code",
      initial_step: false,
      configuration: { code: `return {y:x+1}` },
    });

    const trpack = await trigger_pack("mywf");
    //expect(trpack.name ).toBe(true);
    expect(trpack.when_trigger).toBe("Never");
    expect(trpack.steps?.map((s) => s.name)).toContain("second_step");
  });

  // role packs
  it("creates roles pack", async () => {
    const rpack = await role_pack("admin");
    expect(rpack.id === 1).toBe(true);
    expect(rpack.role).toBe("admin");
  });

  // tag packs
  it("creates tags pack", async () => {
    const tpack = await tag_pack("tag1");
    expect(tpack).toEqual({
      name: "tag1",
      entries: [
        { table_name: "books" },
        { view_name: "authorlist" },
        { view_name: "authorshow" },
        { view_name: "authoredit" },
      ],
    });
    await expect((async () => await tag_pack("tag0"))()).rejects.toThrow();
  });

  // model packs
  it("creates model pack", async () => {
    const mpack = await model_pack("regression_model", "books");
    expect(mpack).toEqual({
      name: "regression_model",
      table_name: "books",
      modelpattern: "regression",
      configuration: { numcluster: 2 },
    });
    await expect(
      (async () => await model_pack("invalid_model", "books"))()
    ).rejects.toThrow();
    await expect(
      (async () => await model_pack("regression_model", "invalid_table"))()
    ).rejects.toThrow();
  });

  // model instance pack
  it("creates model instance pack", async () => {
    const mipack = await model_instance_pack(
      "regression_model_instance",
      "regression_model",
      "books"
    );
    expect(mipack).toEqual({
      name: "regression_model_instance",
      table_name: "books",
      state: {},
      hyperparameters: { numcluster: 2 },
      parameters: {},
      metric_values: {},
      trained_on: new Date("2019-11-11T10:34:00.000Z"),
      fit_object: Buffer.from("foo"),
      is_default: false,
      report: "report",
      model_name: "regression_model",
    });
    await expect(
      (async () =>
        await model_instance_pack(
          "invalid_model_instance",
          "regression_model",
          "books"
        ))()
    ).rejects.toThrow();
    await expect(
      (async () =>
        await model_instance_pack(
          "regression_model_instance",
          "invalid_model",
          "books"
        ))()
    ).rejects.toThrow();
    await expect(
      (async () =>
        await model_instance_pack(
          "regression_model_instance",
          "regression_model",
          "invalid_table"
        ))()
    ).rejects.toThrow();
  });
  it("creates pack from tag", async () => {
    const tag = await Tag.findOne({ name: "tag1" });
    const pack = await create_pack_from_tag(tag);
    expect(pack.tables.length).toBe(1);
    expect(pack.tags.length).toBe(1);
    expect(pack.tags[0].name).toBe("tag1");
  });
});

// pack store
describe("pack store", () => {
  let packs = new Array<{ name: string }>();
  it("reset the pack store cache", async () => {
    await getState()!.deleteConfig("available_packs");
    await getState()!.deleteConfig("available_packs_fetched_at");
  });
  it("fetches the pack store", async () => {
    packs = await fetch_available_packs();
    expect(packs.length > 0).toBe(true);
    const cache = getState()!.getConfig("available_packs", false);
    expect(packs).toStrictEqual(cache);
  });
  it("fetches packs from the pack store", async () => {
    const pack = await fetch_pack_by_name(packs[0].name);
    // todo expect
    // todo more cases
  });
  it("tries to fetch dummy pack from the pack store", async () => {
    const nopack = await fetch_pack_by_name("nosuchpack");
    expect(nopack).toBe(null);
  });
  it("caches the pack store", async () => {
    const stored_at = getState()!.getConfig(
      "available_packs_fetched_at",
      false
    );
    expect(isStale(stored_at)).toBe(false);
    await getState()!.setConfig("available_packs", []);
    const packs1 = await fetch_available_packs();
    expect(packs1).toEqual([]);
  });
  it("reset the pack store cache", async () => {
    await getState()!.deleteConfig("available_packs");
    await getState()!.deleteConfig("available_packs_fetched_at");
  });
});

const todoPack: Pack = {
  views: [
    {
      name: "EditTodo",
      table: "TodoItems",
      on_menu: false,
      min_role: 100,
      viewtemplate: "Edit",
      configuration: {
        fixed: { done: false },
        layout: {
          above: [
            {
              aligns: ["left", "left"],
              widths: [2, 10],
              besides: [
                {
                  above: [
                    null,
                    {
                      type: "blank",
                      block: false,
                      contents: "Description",
                      textStyle: "",
                    },
                  ],
                },
                {
                  above: [
                    null,
                    {
                      type: "field",
                      block: false,
                      fieldview: "edit",
                      textStyle: "",
                      field_name: "description",
                    },
                  ],
                },
              ],
            },
            { type: "line_break" },
            { type: "action", block: false, minRole: 100, action_name: "Save" },
          ],
        },
        columns: [
          { type: "Field", fieldview: "edit", field_name: "description" },
          { type: "Action", minRole: 100, action_name: "Save" },
        ],
        viewname: "EditTodo",
        view_when_done: "List Todos",
      },
    },
    {
      name: "List Todos",
      table: "TodoItems",
      min_role: 100,
      menu_label: "List",
      viewtemplate: "List",
      configuration: {
        columns: [
          {
            stat: "Count",
            type: "Field",
            view: "Own:EditTodo",
            fieldview: "as_text",
            field_name: "description",
            join_field: "",
            action_name: "Delete",
            state_field: "on",
            agg_relation: "",
          },
          {
            stat: "Count",
            type: "Field",
            view: "Own:EditTodo",
            fieldview: "show",
            field_name: "done",
            join_field: "",
            action_name: "Delete",
            state_field: "on",
            agg_relation: "",
          },
          {
            stat: "Count",
            type: "Action",
            view: "Own:EditTodo",
            fieldview: "as_text",
            field_name: "description",
            join_field: "",
            action_name: "Toggle done",
            state_field: "on",
            agg_relation: "",
          },
        ],
        viewname: "List Todos",
        default_state: { done: false, description: "" },
        view_to_create: "EditTodo",
      },
    },
  ],
  tables: [
    {
      name: "TodoItems",
      fields: [
        {
          name: "description",
          type: "String",
          label: "Description",
          required: true,
          is_unique: false,
          attributes: { options: "" },
        },
        {
          name: "done",
          type: "Bool",
          label: "Done",
          required: true,
          is_unique: false,
          attributes: {},
        },
      ],
      min_role_read: 1,
      min_role_write: 1,
    },
  ],
  pages: [
    {
      name: "FooPage",
      menu_label: "FooPage",
      title: "Foo",
      description: "Foo",
      layout: {},
      min_role: 100,
      root_page_for_roles: ["public"],
    },
  ],
  page_groups: [
    {
      name: "FooPageGroup",
      description: "Foo",
      min_role: 100,
      random_allocation: false,
      members: [
        {
          page_name: "FooPage",
          description: "Foo",
          eligible_formula: "width < 380 && height < 670 && user.id === 1",
        },
      ],
    },
  ],
  plugins: [],
  roles: [],
  library: [],
  triggers: [],
  tags: [],
  models: [],
  model_instances: [],
};

describe("pack install", () => {
  it("installs pack", async () => {
    const can = await can_install_pack(todoPack);
    expect(can).toBe(true);
    const logMsgs: string[] = [];
    await install_pack(todoPack, "Todo list", () => {}, undefined, (msg) =>
      logMsgs.push(msg)
    );
    // one line per entity type that's actually in the pack...
    expect(logMsgs).toContain("Restoring table definitions");
    expect(logMsgs).toContain("Restoring views");
    expect(logMsgs).toContain("Restoring pages");
    expect(logMsgs).toContain("Restoring page groups");
    // ...and nothing for the empty sections
    expect(logMsgs).not.toContain("Restoring triggers");
    expect(logMsgs).not.toContain("Restoring tags");
    expect(logMsgs).not.toContain("Restoring models");
    expect(logMsgs).not.toContain("Restoring roles");
    const tbl = Table.findOne({ name: "TodoItems" });
    expect(!!tbl).toBe(true);
    const menu = getState()!.getConfig("menu_items", []);
    expect(menu).toContainEqual({
      label: "List",
      type: "View",
      viewname: "List Todos",
      min_role: 100,
    });
    expect(menu).toContainEqual({
      label: "FooPage",
      pagename: "FooPage",
      type: "Page",
      min_role: 100,
    });
    const pubhome = getState()!.getConfig("public_home", []);
    expect(pubhome).toBe("FooPage");
    const group = PageGroup.findOne({ name: "FooPageGroup" });
    assertIsSet(group);
    expect(group.members.length).toBe(1);
    expect(group.members[0]).toEqual({
      id: 5,
      page_group_id: 2,
      page_id: 8,
      sequence: 1,
      eligible_formula: "width < 380 && height < 670 && user.id === 1",
      description: "Foo",
    });
  });

  it("installs pack again", async () => {
    await install_pack(todoPack, "Todo list", () => {});
  });
  it("uninstalls pack", async () => {
    // todo make pack with trigger to cover all logic!
    await uninstall_pack(todoPack, "Todo list");
    const tbl = Table.findOne({ name: "TodoItems" });
    expect(!!tbl).toBe(false);
  });
  it("installs pack updates view", async () => {
    const newpack = JSON.parse(JSON.stringify(todoPack));
    newpack.views[0].configuration.fixed.done = true;
    const can = await can_install_pack(newpack);
    expect(can).toBe(true);
    await install_pack(newpack, "Todo list", () => {});
    const view = View.findOne({ name: "EditTodo" });
    expect(view?.configuration.fixed.done).toBe(true);
  });
  it("installs pack adds table field", async () => {
    const newpack = JSON.parse(JSON.stringify(todoPack));
    newpack.tables[0].fields.push({
      name: "important",
      label: "Important",
      type: "Bool",
    });
    const can = await can_install_pack(newpack);
    expect(can).toBe(true);
    await install_pack(newpack, "Todo list", () => {});
    const table = Table.findOne({ name: "TodoItems" });
    assertIsSet(table);
    const fimp = table.getField("important");
    expect(instanceOfType(fimp?.type) && fimp?.type?.name).toBe("Bool");
  });
  it("uninstalls rls tables before rls pack tests", async () => {
    for (const name of ["rls_field_owner_table", "rls_formula_owner_table"]) {
      const t = Table.findOne({ name });
      if (t) await t.delete();
    }
  });
  it("warns on clashing types", async () => {
    const newpack = JSON.parse(JSON.stringify(todoPack));
    newpack.tables[0].fields.push({
      name: "important",
      label: "Important",
      type: "String",
    });
    const can = await can_install_pack(newpack);
    expect(can).toStrictEqual({
      warning: "Clashing field types for important on table TodoItems",
    });
    await install_pack(newpack, "Todo list", () => {});
    const table = Table.findOne({ name: "TodoItems" });
    assertIsSet(table);
    const fimp = table.getField("important");
    expect(instanceOfType(fimp?.type) && fimp?.type?.name).toBe("String");
  });
});

// Two minimal pack fixtures used by the RLS tests below.
const rlsFieldOwnerPack: Pack = {
  tables: [
    {
      name: "rls_field_owner_table",
      fields: [
        {
          name: "title",
          label: "Title",
          type: "String",
          required: false,
          attributes: {},
        },
        {
          name: "owner_id",
          label: "Owner",
          type: "Integer",
          required: false,
          attributes: {},
        },
      ],
      min_role_read: 80,
      min_role_write: 80,
      rls_enabled: true,
      ownership_field_name: "owner_id",
    },
  ],
  views: [],
  pages: [],
  page_groups: [],
  plugins: [],
  roles: [],
  library: [],
  triggers: [],
  tags: [],
  models: [],
  model_instances: [],
};

const rlsFormulaOwnerPack: Pack = {
  tables: [
    {
      name: "rls_formula_owner_table",
      fields: [
        {
          name: "title",
          label: "Title",
          type: "String",
          required: false,
          attributes: {},
        },
        {
          name: "owner_id",
          label: "Owner",
          type: "Integer",
          required: false,
          attributes: {},
        },
      ],
      min_role_read: 80,
      min_role_write: 80,
      rls_enabled: true,
      ownership_formula: "user.id == row.owner_id",
    },
  ],
  views: [],
  pages: [],
  page_groups: [],
  plugins: [],
  roles: [],
  library: [],
  triggers: [],
  tags: [],
  models: [],
  model_instances: [],
};

describe("rls_enabled in packs", () => {
  afterAll(async () => {
    for (const name of ["rls_field_owner_table", "rls_formula_owner_table"]) {
      const t = Table.findOne({ name });
      if (t) await t.delete();
    }
  });

  it("table_pack serializes rls_enabled=false for a regular table", async () => {
    const tpack = await table_pack("books");
    expect(tpack.rls_enabled).toBeFalsy();
  });

  it("installs field-based RLS pack and sets rls_enabled=true with ownership_field_id", async () => {
    await install_pack(rlsFieldOwnerPack, "RLS field owner test", () => {});
    const table = Table.findOne({ name: "rls_field_owner_table" });
    assertIsSet(table);
    expect(table.rls_enabled).toBe(true);
    expect(table.ownership_field_id).toBeTruthy();
  });

  it("table_pack round-trips rls_enabled=true with field-based ownership", async () => {
    const tpack = await table_pack("rls_field_owner_table");
    expect(tpack.rls_enabled).toBe(true);
    expect(tpack.ownership_field_name).toBe("owner_id");
  });

  it("field-based RLS pack install enables RLS in PostgreSQL", async () => {
    if (!db.supports_row_level_security) return;
    const schema = db.getTenantSchema();
    const cls = await db.query(
      `SELECT relrowsecurity, relforcerowsecurity
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relname = $1 AND n.nspname = $2`,
      ["rls_field_owner_table", schema]
    );
    expect(cls.rows[0]?.relrowsecurity).toBe(true);
    expect(cls.rows[0]?.relforcerowsecurity).toBe(true);
    const polRes = await db.query(
      `SELECT policyname FROM pg_catalog.pg_policies
       WHERE schemaname = $1 AND tablename = $2`,
      [schema, "rls_field_owner_table"]
    );
    expect(polRes.rows.length).toBeGreaterThan(0);
  });

  it("installs formula-only RLS pack and sets rls_enabled=true with ownership_formula", async () => {
    await install_pack(rlsFormulaOwnerPack, "RLS formula owner test", () => {});
    const table = Table.findOne({ name: "rls_formula_owner_table" });
    assertIsSet(table);
    expect(table.rls_enabled).toBe(true);
    expect(table.ownership_formula).toBe("user.id == row.owner_id");
    expect(table.ownership_field_id).toBeFalsy();
  });

  it("table_pack round-trips rls_enabled=true with formula-only ownership", async () => {
    const tpack = await table_pack("rls_formula_owner_table");
    expect(tpack.rls_enabled).toBe(true);
    expect(tpack.ownership_formula).toBe("user.id == row.owner_id");
    expect(tpack.ownership_field_name).toBeFalsy();
  });

  it("formula-only RLS pack install enables RLS in PostgreSQL", async () => {
    if (!db.supports_row_level_security) return;
    const schema = db.getTenantSchema();
    const cls = await db.query(
      `SELECT relrowsecurity, relforcerowsecurity
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relname = $1 AND n.nspname = $2`,
      ["rls_formula_owner_table", schema]
    );
    expect(cls.rows[0]?.relrowsecurity).toBe(true);
    expect(cls.rows[0]?.relforcerowsecurity).toBe(true);
    const polRes = await db.query(
      `SELECT policyname FROM pg_catalog.pg_policies
       WHERE schemaname = $1 AND tablename = $2`,
      [schema, "rls_formula_owner_table"]
    );
    expect(polRes.rows.length).toBeGreaterThan(0);
  });
});

const minimalPack = (tables: any[]): Pack => ({
  tables,
  views: [],
  plugins: [],
  pages: [],
  page_groups: [],
  roles: [],
  library: [],
  triggers: [],
  tags: [],
  models: [],
  model_instances: [],
});

describe("system_rows tables in snapshots", () => {
  const tname = "sysrows_test_table";

  afterAll(async () => {
    const t = Table.findOne({ name: tname });
    if (t) await t.delete();
  });

  it("includes rows of system_rows tables only in snapshot packs", async () => {
    const table = await Table.create(tname, { system_rows: true } as any);
    await Field.create({
      table,
      name: "name",
      label: "Name",
      type: "String",
    });
    const t = Table.findOne({ name: tname });
    assertIsSet(t);
    expect(t.system_rows).toBe(true);
    await t.insertRow({ name: "Open" });
    await t.insertRow({ name: "Closed" });

    const snapPack: any = await backup.create_pack_json(false, true);
    const tspec = snapPack.tables.find((tp: any) => tp.name === tname);
    expect(tspec.system_rows).toBe(true);
    expect(tspec.rows.map((r: any) => r.name)).toEqual(["Open", "Closed"]);
    const books = snapPack.tables.find((tp: any) => tp.name === "books");
    expect(books.rows).toBeUndefined();

    const backupPack: any = await backup.create_pack_json(false, false);
    const btspec = backupPack.tables.find((tp: any) => tp.name === tname);
    expect(btspec.rows).toBeUndefined();
  });

  it("upserts system rows on restore and keeps rows not in the pack", async () => {
    // round-trip through JSON as a stored/uploaded snapshot would be
    const snapPack: any = JSON.parse(
      JSON.stringify(await backup.create_pack_json(false, true))
    );
    const tspec = snapPack.tables.find((tp: any) => tp.name === tname);

    const t = Table.findOne({ name: tname });
    assertIsSet(t);
    const open = await t.getRow({ name: "Open" });
    assertIsSet(open);
    await t.updateRow({ name: "Changed" }, open.id);
    await t.deleteRows({ name: "Closed" });
    await t.insertRow({ name: "Prod only" });

    await install_pack(minimalPack([tspec]), undefined, () => {});

    const rows = await t.getRows({}, { orderBy: "id" });
    expect(rows.map((r) => r.name)).toEqual(["Open", "Closed", "Prod only"]);
    // sequence was reset past the restored ids
    const newId = await t.insertRow({ name: "After restore" });
    expect(newId).toBeGreaterThan(Math.max(...rows.map((r) => r.id)));
  });

  it("filter_pack strips system rows when not selected", async () => {
    const snapPack: any = await backup.create_pack_json(false, true);
    pack.filter_pack(snapPack, {
      configuration: true,
      site_name: true,
      base_url: true,
      email_settings: true,
      ssl_settings: true,
      modules: true,
      system_rows: false,
    });
    const tspec = snapPack.tables.find((tp: any) => tp.name === tname);
    expect(tspec.rows).toBeUndefined();
  });
});

describe("users Key field with a default in a snapshot", () => {
  const email = "new_store_user@example.com";

  afterAll(async () => {
    await db.deleteWhere("users", { email });
    const field = Table.findOne({ name: "users" })?.getField("store");
    if (field) await field.delete();
    const stores = Table.findOne({ name: "stores" });
    if (stores) await stores.delete();
  });

  it("restores without filling existing users with the default", async () => {
    const stores = await Table.create("stores");
    await Field.create({
      table: stores,
      name: "name",
      label: "Name",
      type: "String",
    });
    const storeId = await stores.insertRow({ name: "Main store" });
    const users = Table.findOne({ name: "users" });
    assertIsSet(users);
    // users has rows, so a required field needs a default (as in the field wizard)
    await Field.create({
      table: users,
      name: "store",
      label: "Store",
      type: "Key to stores",
      required: true,
      attributes: { default: storeId },
    });
    // round-trip through JSON as a downloaded snapshot would be
    const tables = JSON.parse(
      JSON.stringify([await table_pack("stores"), await table_pack("users")])
    );

    // a fresh install has users (the admin) but not the field or the stores table
    await Table.findOne({ name: "users" })?.getField("store")?.delete();
    await Table.findOne({ name: "stores" })?.delete();

    await install_pack(minimalPack(tables), undefined, () => {});

    const field = Table.findOne({ name: "users" })?.getField("store");
    assertIsSet(field);
    expect(field.attributes.default).toBe(storeId);
    const rows = await db.select("users", {});
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((r: any) => r.store !== null)).toEqual([]);
  });

  it("gives new users the default", async () => {
    // backends without setColumnDefault keep the default in the field only
    if (!db.setColumnDefault) return;
    const field = Table.findOne({ name: "users" })?.getField("store");
    assertIsSet(field);
    const stores = Table.findOne({ name: "stores" });
    assertIsSet(stores);
    await stores.insertRow({ id: field.attributes.default, name: "Main store" });
    await db.insert("users", { email, role_id: 80 });
    const user = await db.selectOne("users", { email });
    expect(user.store).toBe(field.attributes.default);
  });
});
