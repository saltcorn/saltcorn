import Table from "../models/table.js";
import View from "../models/view.js";
import Trigger from "../models/trigger.js";
import Crash from "../models/crash.js";
import Library from "../models/library.js";
import db from "../db/index.js";
import * as mocks from "./mocks.js";
import { getState } from "../db/state.js";
import basePluginMod from "../base-plugin/index.js";
import resetSchemaMod from "../db/reset_schema.js";
import fixturesMod from "../db/fixtures.js";
import { check_layout_role, run_action_column } from "../plugin-helper.js";
import { layoutSegmentAccess } from "../models/layout.js";
import {
  afterAll,
  beforeAll,
  describe,
  it,
  expect,
} from "@saltcorn/db-common/test_expect";
const { mockReqRes } = mocks;

getState()!.registerPlugin("base", basePluginMod);

const denied = { error: "Not authorized" };
const ran = { success: "ok", notify: "ran" };
const staff = { id: 2, role_id: 40 };
const admin = { id: 1, role_id: 1 };

let nviews = 0;

const actionCol = (extra: any = {}) => ({
  type: "Action",
  rndid: "a1b2c3",
  minRole: 1,
  action_name: "run_js_code",
  action_style: "btn-primary",
  configuration: { code: 'return {notify: "ran"}', run_where: "Server" },
  ...extra,
});

const mkView = async (
  viewtemplate: string,
  columns: any[],
  segment: any,
  extra: any = {}
) => {
  const { table = "books", ...cfg } = extra;
  return await View.create({
    viewtemplate,
    name: `minrole${viewtemplate}${nviews++}`,
    table_id: Table.findOne(table)!.id,
    min_role: 100,
    configuration: {
      columns,
      layout:
        viewtemplate === "List"
          ? { list_columns: true, besides: [{ contents: segment }] }
          : { above: [segment] },
      ...cfg,
    },
  } as any);
};

const mkActionView = (viewtemplate: string, col: any) =>
  mkView(viewtemplate, [col], { ...col, type: "action" });

const runAction = async (view: View, user: any, body: any) => {
  mockReqRes.reset();
  await view.runRoute(
    "run_action",
    body,
    mockReqRes.res,
    { req: { ...mockReqRes.req, user, body } as any, res: mockReqRes.res },
    false
  );
  return mockReqRes.getStored().json;
};

const restricted = (contents: any, extra: any = {}) => ({
  type: "container",
  showForRole: { 1: true, 40: false, 80: false, 100: false },
  contents,
  ...extra,
});

afterAll(db.close);
beforeAll(async () => {
  await resetSchemaMod();
  await fixturesMod();
  await Table.findOne("books")!.update({ min_role_read: 100 });
  await Trigger.create({
    name: "minroletrigger",
    action: "run_js_code",
    when_trigger: "Never",
    configuration: { code: 'return {notify: "ran"}' },
  } as any);
  await getState()!.refresh_triggers(false);
});

describe("action minimum role", () => {
  for (const vt of ["List", "Show", "Edit", "Filter"]) {
    it(`is enforced by ${vt} run_action`, async () => {
      const view = await mkActionView(vt, actionCol());
      const body = { rndid: "a1b2c3", id: "1" };
      const ncrashes = (await Crash.find({})).length;
      expect(await runAction(view, undefined, body)).toEqual(denied);
      expect(await runAction(view, staff, body)).toEqual(denied);
      // a denied request must not fill the crash log
      expect((await Crash.find({})).length).toBe(ncrashes);
      expect(await runAction(view, admin, body)).toEqual(ran);
    });
    it(`allows sufficient roles in ${vt}`, async () => {
      const view = await mkActionView(vt, actionCol({ minRole: 40 }));
      const body = { rndid: "a1b2c3", id: "1" };
      expect(await runAction(view, undefined, body)).toEqual(denied);
      expect(await runAction(view, staff, body)).toEqual(ran);
    });
    it(`rejects unknown actions in ${vt}`, async () => {
      const view = await mkActionView(vt, actionCol());
      expect(await runAction(view, admin, { id: "1" })).toEqual({
        error: "Action not found",
      });
    });
  }
  it("is enforced by run_action_column", async () => {
    let message;
    try {
      await run_action_column({ col: actionCol(), req: {} });
    } catch (e: any) {
      message = e.message;
    }
    expect(message).toBe("Not authorized");
  });
  it("is enforced in List when selecting by action_name", async () => {
    const view = await mkActionView("List", actionCol());
    const body = { action_name: "run_js_code", id: "1" };
    expect(await runAction(view, undefined, body)).toEqual(denied);
    expect(await runAction(view, admin, body)).toEqual(ran);
  });
  it("does not select List columns without rndid by default", async () => {
    const view = await mkActionView(
      "List",
      actionCol({ rndid: undefined, minRole: 100 })
    );
    expect(await runAction(view, undefined, { id: "1" })).toEqual({
      error: "Action not found",
    });
    expect(
      await runAction(view, undefined, { id: "1", action_name: "run_js_code" })
    ).toEqual(ran);
  });
  it("does not restrict a List row click action without a role", async () => {
    const col = actionCol({ action_name: "minroletrigger" });
    const view = await mkView("List", [col], { ...col, type: "action" }, {
      default_state: {
        _row_click_type: "Action",
        _row_click_action: "minroletrigger",
      },
    });
    expect(
      await runAction(view, undefined, {
        action_name: "minroletrigger",
        id: "1",
      })
    ).toEqual(ran);
    expect(
      await runAction(view, undefined, { rndid: "a1b2c3", id: "1" })
    ).toEqual(denied);
  });
});

describe("List row click minimum role", () => {
  const mkRowClickView = async (min_role?: any, columns: any[] = []) =>
    await mkView(
      "List",
      [{ type: "Field", field_name: "author", fieldview: "as_text" }, ...columns],
      { type: "field", field_name: "author", fieldview: "as_text" },
      {
        default_state: {
          _row_click_type: "Action",
          _row_click_action: "minroletrigger",
          ...(min_role ? { _row_click_min_role: min_role } : {}),
        },
      }
    );
  const body = { action_name: "minroletrigger", id: "1" };
  const render = async (view: View, user: any) =>
    await view.run({}, {
      req: { ...mockReqRes.req, user },
      res: mockReqRes.res,
    } as any);

  it("is enforced when running and rendering", async () => {
    // select values are submitted as strings
    for (const min_role of [40, "40"]) {
      const view = await mkRowClickView(min_role);
      const publicUser = { role_id: 100 };
      expect(await runAction(view, undefined, body)).toEqual(denied);
      expect(await runAction(view, { id: 3, role_id: 80 }, body)).toEqual(
        denied
      );
      expect(await runAction(view, staff, body)).toEqual(ran);
      expect(await render(view, publicUser)).not.toContain("minroletrigger");
      expect(await render(view, staff)).toContain("minroletrigger");
    }
  });
  it("defaults to no restriction", async () => {
    const view = await mkRowClickView();
    expect(await runAction(view, undefined, body)).toEqual(ran);
    expect(await render(view, { role_id: 100 })).toContain("minroletrigger");
  });
  it("is enforced when a button has the same action", async () => {
    const button = actionCol({ action_name: "minroletrigger" });
    const view = await mkRowClickView(40, [button]);
    expect(await runAction(view, undefined, body)).toEqual(denied);
    expect(await runAction(view, staff, body)).toEqual(ran);
  });
  it("is offered in configuration, public if not set", async () => {
    const vt: any = getState()!.viewtemplates.List;
    const wf = vt.configuration_workflow(mockReqRes.req);
    const step = wf.steps.find((s: any) => s.name === "Options");
    const context = {
      table_id: Table.findOne("books")!.id,
      columns: [],
      default_state: { _row_click_type: "Action" } as any,
    };
    const form = await step.form(context);
    const fld = form.fields.find((f: any) => f.name === "_row_click_min_role");
    expect(fld.options.map((o: any) => o.value)).toContain(100);
    expect(fld.default).toBe(100);
    expect(context.default_state._row_click_min_role).toBe(100);
    form.validate({
      _row_click_type: "Action",
      _row_click_action: "minroletrigger",
      _row_click_min_role: "40",
    });
    expect(+form.values._row_click_min_role).toBe(40);
  });
});

describe("container role settings", () => {
  const col = actionCol({ minRole: 100 });
  const segment = { ...col, type: "action" };
  const body = { rndid: "a1b2c3", id: "1" };

  for (const vt of ["List", "Show", "Edit", "Filter"]) {
    it(`apply to nested actions in ${vt}`, async () => {
      const view = await mkView(
        vt,
        [col],
        restricted({ above: [{ type: "card", contents: segment }] })
      );
      expect(await runAction(view, undefined, body)).toEqual(denied);
      expect(await runAction(view, staff, body)).toEqual(denied);
      expect(await runAction(view, admin, body)).toEqual(ran);
    });
  }
  for (const vt of ["Show", "Edit"]) {
    it(`apply to click actions in ${vt}`, async () => {
      const click = { click_action: "minroletrigger", id: "1" };
      const hidden = restricted("foo", { click_action: "minroletrigger" });
      const view = await mkView(vt, [], hidden);
      expect(await runAction(view, undefined, click)).toEqual(denied);
      expect(await runAction(view, admin, click)).toEqual(ran);
      // allowed if any container with this action is shown
      const view2 = await mkView(vt, [], {
        above: [
          hidden,
          {
            type: "container",
            contents: "bar",
            click_action: "minroletrigger",
          },
        ],
      });
      expect(await runAction(view2, undefined, click)).toEqual(ran);
    });
  }
  it("apply to field change actions in Edit", async () => {
    const field = {
      field_name: "author",
      fieldview: "edit",
      onchange_action: "minroletrigger",
    };
    const view = await mkView(
      "Edit",
      [{ type: "Field", ...field }],
      restricted({ type: "field", ...field })
    );
    const change = {
      onchange_action: "minroletrigger",
      onchange_field: "author",
      id: "1",
    };
    expect(await runAction(view, undefined, change)).toEqual(denied);
    expect(await runAction(view, admin, change)).toEqual(ran);
  });
  it("apply to containers in library elements", async () => {
    const library_id = await Library.create({
      name: "restrictedlib",
      icon: "",
      layout: restricted(segment),
    } as any);
    const view = await mkView("Show", [col], { type: "library", library_id });
    expect(await runAction(view, undefined, body)).toEqual(denied);
    expect(await runAction(view, admin, body)).toEqual(ran);
  });
  it("make an exception for owners, using the stored row", async () => {
    const table = await Table.create("minroleowned", { min_role_read: 100 } as any);
    const { default: Field } = await import("../models/field.js");
    const owner = await Field.create({
      table,
      name: "owner",
      label: "Owner",
      type: "Key to users",
      attributes: { summary_field: "email" },
    } as any);
    await table.update({ ownership_field_id: owner.id } as any);
    const t = Table.findOne("minroleowned")!;
    const mine = await t.insertRow({ owner: 2 });
    const other = await t.insertRow({ owner: 1 });
    for (const vt of ["Show", "Edit"]) {
      const view = await mkView(
        vt,
        [col],
        restricted(segment, { show_for_owner: true }),
        { table: "minroleowned" }
      );
      const run = (id: any, extra = {}) =>
        runAction(view, staff, { rndid: "a1b2c3", id: `${id}`, ...extra });
      expect(await run(mine)).toEqual(ran);
      expect(await run(other)).toEqual(denied);
      expect(await run(other, { owner: "2" })).toEqual(denied);
    }
  });
});

describe("layout role check coverage", () => {
  const segment = { type: "action", rndid: "a1b2c3" };
  const isAction = (s: any) => s.type === "action" && s.rndid === "a1b2c3";
  const access = (layout: any, role: number) =>
    layoutSegmentAccess(layout, isAction, role);

  // every way a layout can nest other segments
  const nestings: Record<string, (inner: any) => any> = {
    above: (inner) => ({ above: [null, inner] }),
    besides: (inner) => ({ besides: [null, inner] }),
    array: (inner) => [inner],
    container: (inner) => ({ type: "container", contents: inner }),
    card: (inner) => ({ type: "card", contents: inner }),
    "card footer": (inner) => ({
      type: "card",
      contents: "body",
      footer: inner,
    }),
    "card title right": (inner) => ({
      type: "card",
      contents: "body",
      titleRight: inner,
    }),
    tabs: (inner) => ({
      type: "tabs",
      titles: ["A", "B"],
      contents: ["first", inner],
    }),
    table: (inner) => ({
      type: "table",
      rows: 2,
      columns: 2,
      contents: [
        ["a", "b"],
        ["c", inner],
      ],
    }),
    "dropdown menu": (inner) => ({ type: "dropdown_menu", contents: inner }),
    "search bar": (inner) => ({ type: "search_bar", contents: inner }),
    "library slot": (inner) => ({
      type: "library-slot",
      kind: "container",
      contents: inner,
    }),
    "list column": (inner) => ({
      list_columns: true,
      besides: [{ contents: inner }],
    }),
  };

  for (const [name, nest] of Object.entries(nestings)) {
    it(`finds segments in ${name}`, () => {
      expect(access(nest(segment), 100)).toBe("shown");
      for (const layout of [
        nest(restricted(segment)),
        restricted(nest(segment)),
      ]) {
        expect(access(layout, 100)).toBe("hidden");
        expect(access(layout, 1)).toBe("shown");
      }
      expect(access(nest("text"), 100)).toBe("absent");
    });
  }

  it("needs only one visible match", () => {
    for (const above of [
      [restricted(segment), segment],
      [segment, restricted(segment)],
    ])
      expect(access({ above }, 100)).toBe("shown");
  });

  it("resolves library components, their slots and nested components", async () => {
    const mkLibrary = (name: string, layout: any) =>
      Library.create({ name, icon: "", layout });
    const ref = (library_id: number, extra: any = {}) => ({
      type: "library",
      library_id,
      ...extra,
    });
    const slot = { type: "library-slot", kind: "container", name: "main" };
    const slots = [{ name: "main", kind: "container", contents: segment }];

    const open = await mkLibrary("coverage open", segment);
    const hidden = await mkLibrary("coverage hidden", restricted(segment));
    const nested = await mkLibrary("coverage nested", { above: [ref(hidden)] });
    const openSlot = await mkLibrary("coverage open slot", { above: [slot] });
    const hiddenSlot = await mkLibrary("coverage slot", restricted(slot));

    const check = (layout: any, user?: any) =>
      check_layout_role(layout, isAction, { user } as any);

    for (const layout of [ref(open), ref(openSlot, { slots })])
      await check({ above: [layout] });

    for (const layout of [
      restricted(ref(open)),
      ref(hidden),
      ref(nested),
      ref(hiddenSlot, { slots }),
    ]) {
      const stored = JSON.stringify(layout);
      await expect(check(layout)).rejects.toThrow("Not authorized");
      await check(layout, admin);
      // the stored layout must keep its library references
      expect(JSON.stringify(layout)).toBe(stored);
    }
  });
});
