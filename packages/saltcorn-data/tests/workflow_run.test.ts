import Form from "../models/form.js";
import Field from "../models/field.js";
import WorkflowRun from "../models/workflow_run.js";
import WorkflowStep from "../models/workflow_step.js";
import Trigger from "../models/trigger.js";

import db from "../db/index.js";
import { assertIsSet } from "./assertions.js";
import {
  afterAll,
  describe,
  it,
  expect,
  beforeAll,
  jest,
} from "@saltcorn/db-common/test_expect";
import { GenObj } from "@saltcorn/types/common_types";
import { runWithTenant } from "@saltcorn/db-common/multi-tenant";

import { getState } from "../db/state.js";
import basePluginMod from "../base-plugin/index.js";
import resetSchemaMod from "../db/reset_schema.js";
import fixturesMod from "../db/fixtures.js";
getState()!.registerPlugin("base", basePluginMod);
import * as mocks from "./mocks.js";
import User from "../models/user.js";
import Table from "../models/table.js";
import WorkflowTrace from "../models/workflow_trace.js";
import View from "../models/view.js";
import { sleep } from "../utils.js";
const { mockReqRes } = mocks;

afterAll(db.close);
beforeAll(async () => {
  await resetSchemaMod();
  await fixturesMod();
});

jest.setTimeout(10000);

describe("Workflow run steps", () => {
  it("should create steps", async () => {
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
      action_name: "SetContext",
      initial_step: false,
      configuration: { ctx_values: `{y:await x+1}` },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "third_step",
      next_step: "x>2 ? fifth_step : fourth_step ",
      only_if: "y>4",
      action_name: "run_js_code",
      initial_step: false,
      configuration: { code: `return {x:3}` },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "fourth_step",
      action_name: "run_js_code",
      initial_step: false,
      configuration: { code: `return {last:1}` },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "fifth_step",
      action_name: "run_js_code",
      initial_step: false,
      configuration: { code: `return {last:2}` },
    });
  });
  it("should run", async () => {
    const user = await User.findOne({ id: 1 });
    assertIsSet(user);
    const trigger = Trigger.findOne({ name: "mywf" });
    assertIsSet(trigger);
    const wfrun = await WorkflowRun.create({
      trigger_id: trigger.id!,
    });
    await wfrun.run({ user });
    expect(wfrun.context.x).toBe(1);
    expect(wfrun.context.y).toBe(2);
    expect(wfrun.context.last).toBe(1);
    expect(wfrun.current_step[0]).toBe("fourth_step");
    expect(wfrun.current_step_name).toBe("fourth_step");
  });
  it("should run through trigger", async () => {
    const user = await User.findOne({ id: 1 });
    assertIsSet(user);
    const trigger = Trigger.findOne({ name: "mywf" });
    assertIsSet(trigger);
    const result = await trigger.runWithoutRow({ user });
    expect(result.x).toBe(1);
    expect(result.y).toBe(2);
    expect(result.last).toBe(1);
  });
  it("should run with traces", async () => {
    const user = await User.findOne({ id: 1 });
    assertIsSet(user);
    const trigger0 = Trigger.findOne({ name: "mywf" });

    assertIsSet(trigger0);
    await Trigger.update(trigger0.id!, {
      configuration: { save_traces: true },
    });
    const trigger = Trigger.findOne({ name: "mywf" });
    assertIsSet(trigger);

    const result = await trigger.runWithoutRow({ user });
    expect(result.x).toBe(1);
    expect(result.y).toBe(2);
    expect(result.last).toBe(1);
    const traces = await WorkflowTrace.find({ run_id: result.__wf_run_id });
    expect(traces.length).toBe(3);
  });
});

describe("Workflow run forloop", () => {
  it("should create steps", async () => {
    const trigger = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "wfForLoop",
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "first_step",
      next_step: "second_step",
      action_name: "SetContext",
      initial_step: true,
      configuration: { ctx_values: "{xs: [1,2,3], ys: []}" },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "second_step",
      next_step: "third_step",
      action_name: "ForLoop",
      initial_step: false,
      configuration: {
        array_expression: "xs",
        item_variable: "x",
        loop_body_initial_step: "body0",
      },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "third_step",
      action_name: "SetContext",
      initial_step: false,
      configuration: { ctx_values: `{done:true}` },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "body0",
      next_step: "body1",
      action_name: "run_js_code",
      initial_step: false,
      configuration: { code: `return {ys:[...ys, x+3]}` },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "body1",
      action_name: "run_js_code",
      initial_step: false,
      configuration: { code: `return {inloop: x}` },
    });
  });
  it("should run", async () => {
    const user = await User.findOne({ id: 1 });
    assertIsSet(user);
    const trigger = Trigger.findOne({ name: "wfForLoop" });
    assertIsSet(trigger);
    const wfrun = await WorkflowRun.create({
      trigger_id: trigger.id!,
    });
    await wfrun.run({ user });

    expect(wfrun.context.ys).toStrictEqual([4, 5, 6]);
    //expect(wfrun.context.y).toBe(2);
    //expect(wfrun.context.last).toBe(1);
  });
});

describe("Workflow run error handling", () => {
  it("should create steps", async () => {
    const trigger = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "mywf1",
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "first_step",
      next_step: "second_step",
      action_name: "SetErrorHandler",
      initial_step: true,
      configuration: { error_handling_step: "ehan" },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "second_step",
      next_step: "third_step",
      action_name: "run_js_code",
      initial_step: false,
      configuration: { code: `throw new Error("HAHA")` },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "third_step",
      action_name: "run_js_code",
      initial_step: false,
      configuration: { code: `return {afterCrash:1}` },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "ehan",
      action_name: "run_js_code",
      next_step: "fifth_step",
      initial_step: false,
      configuration: { code: `return {runEhan:1}` },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "fifth_step",
      action_name: "run_js_code",
      initial_step: false,
      configuration: { code: `return {afterEhan:1}` },
    });
  });
  it("should run", async () => {
    const user = await User.findOne({ id: 1 });
    assertIsSet(user);
    const trigger = Trigger.findOne({ name: "mywf1" });
    assertIsSet(trigger);
    const wfrun = await WorkflowRun.create({
      trigger_id: trigger.id!,
    });
    await wfrun.run({ user });

    expect(wfrun.context.afterCrash).toBe(undefined);
    expect(wfrun.context.runEhan).toBe(1);
    expect(wfrun.context.afterEhan).toBe(1);
  });
});
describe("Workflow run error handling with transaction and database ops", () => {
  it("should create steps", async () => {
    const trigger = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "mywferrdb",
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "first_step",
      next_step: "second_step",
      action_name: "SetErrorHandler",
      initial_step: true,
      configuration: { error_handling_step: "ehan" },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "second_step",
      next_step: "third_step",
      action_name: "run_js_code",
      initial_step: false,
      configuration: {
        code: `await Table.findOne("books").insertRow({author:"Simon Marlow", pages: 223, foo:3})`,
      },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "third_step",
      action_name: "run_js_code",
      initial_step: false,
      configuration: { code: `return {afterCrash:1}` },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "ehan",
      action_name: "run_js_code",
      next_step: "fifth_step",
      initial_step: false,
      configuration: { code: `return {runEhan:1}` },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "fifth_step",
      action_name: "run_js_code",
      initial_step: false,
      configuration: {
        code: `await Table.findOne("books").insertRow({author:"Simon Marlow", pages: 234})`,
      },
    });
  });
  it("should run", async () => {
    await runWithTenant(db.getTenantSchema(), async () => {
      await db.withTransaction(async () => {
        const user = await User.findOne({ id: 1 });
        assertIsSet(user);
        const trigger = Trigger.findOne({ name: "mywferrdb" });
        assertIsSet(trigger);
        const wfrun = await WorkflowRun.create({
          trigger_id: trigger.id!,
        });
        await wfrun.run({ user });

        expect(wfrun.context.afterCrash).toBe(undefined);
        expect(wfrun.context.runEhan).toBe(1);
        const books = await Table.findOne("books")?.getRows({
          author: "Simon Marlow",
        });
        expect(books?.length).toBe(1);
        expect(books?.[0].pages).toBe(234);
      });
    });
  });
});

describe("Workflow run subworkflows", () => {
  it("should create steps", async () => {
    const main = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "wfmain",
    });
    const sub = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "wfsub",
    });
    await WorkflowStep.create({
      trigger_id: main.id!,
      name: "first_step",
      next_step: "second_step",
      action_name: "SetContext",
      initial_step: true,
      configuration: { ctx_values: "{foo: {x:1}, bar: {y:2}}" },
    });
    await WorkflowStep.create({
      trigger_id: main.id!,
      name: "second_step",
      next_step: "third_step",
      action_name: "wfsub",
      initial_step: false,
      configuration: { subcontext: "foo" },
    });
    await WorkflowStep.create({
      trigger_id: main.id!,
      name: "third_step",
      next_step: "",
      action_name: "SetContext",
      initial_step: false,
      configuration: { ctx_values: `{done: true}` },
    });
    await WorkflowStep.create({
      trigger_id: sub.id!,
      name: "first_step",
      next_step: "second_step",
      action_name: "run_js_code",
      initial_step: true,
      configuration: { code: `return {w:5+x}` },
    });
    await WorkflowStep.create({
      trigger_id: sub.id!,
      name: "second_step",
      action_name: "run_js_code",
      initial_step: false,
      configuration: { code: `return {z:9}` },
    });
  });
  it("should run", async () => {
    const user = await User.findOne({ id: 1 });
    assertIsSet(user);
    const trigger = Trigger.findOne({ name: "wfmain" });
    assertIsSet(trigger);
    const wfrun = await WorkflowRun.create({
      trigger_id: trigger.id!,
    });
    await wfrun.run({ user });

    //console.log(wfrun.context);

    expect(wfrun.context.done).toBe(true);
    expect(wfrun.context.foo.w).toBe(6);
    expect(wfrun.context.foo.z).toBe(9);
    expect(wfrun.context.bar.y).toBe(2);
    expect(wfrun.context.foo.x).toBe(1);
  });
});
describe("Workflow run actions", () => {
  it("should create steps", async () => {
    const table = Table.findOne({ name: "books" })!;
    assertIsSet(table);

    await Trigger.create({
      action: "run_js_code",
      table_id: table.id,
      name: "InsertBook",
      when_trigger: "Never",
      configuration: {
        code: `await table.insertRow({author: "Mary Contrary", pages: 124, publisher: row.publisher})`,
      },
    });
    const main = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "wfrunaction",
    });
    await WorkflowStep.create({
      trigger_id: main.id!,
      name: "first_step",
      next_step: "second_step",
      action_name: "SetContext",
      initial_step: true,
      configuration: { ctx_values: "{foo: {x:1}}" },
    });
    await WorkflowStep.create({
      trigger_id: main.id!,
      name: "second_step",
      next_step: "third_step",
      action_name: "InsertBook",
      initial_step: false,
      configuration: { row_expr: "{publisher: thepub}" },
    });
    await WorkflowStep.create({
      trigger_id: main.id!,
      name: "third_step",
      next_step: "",
      action_name: "TableQuery",
      initial_step: false,
      configuration: {
        query_table: "books",
        query_object: "{pages: 124}",
        query_variable: "books",
      },
    });
  });
  it("should run", async () => {
    const user = await User.findOne({ id: 1 });
    assertIsSet(user);
    const trigger = Trigger.findOne({ name: "wfrunaction" });
    assertIsSet(trigger);
    const wfrun = await WorkflowRun.create({
      trigger_id: trigger.id!,
      context: { thepub: 2 },
    });
    await wfrun.run({ user });

    expect(wfrun.context.foo.x).toBe(1);
    expect(wfrun.context.books.length).toBe(1);
    expect(wfrun.context.books[0].pages).toBe(124);
    expect(wfrun.context.books[0].author).toBe("Mary Contrary");
    expect(wfrun.context.books[0].publisher).toBe(2);
  });
  it("should dereference key row fields", async () => {
    const user = await User.findOne({ id: 1 });
    assertIsSet(user);
    const table = Table.findOne({ name: "books" })!;
    assertIsSet(table);
    await table.deleteRows({ pages: 124 });
    const trigger = Trigger.findOne({ name: "wfrunaction" });
    assertIsSet(trigger);
    const wfrun = await WorkflowRun.create({
      trigger_id: trigger.id!,
      context: { thepub: "No starch" },
    });
    await wfrun.run({ user });

    expect(wfrun.context.foo.x).toBe(1);
    expect(wfrun.context.books.length).toBe(1);
    expect(wfrun.context.books[0].pages).toBe(124);
    expect(wfrun.context.books[0].author).toBe("Mary Contrary");
    expect(wfrun.context.books[0].publisher).toBe(2);
  });
});

describe("Workflow run userform", () => {
  it("should create steps", async () => {
    const trigger = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "uformwf",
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
      next_step: "third",
      action_name: "UserForm",
      initial_step: false,
      configuration: {
        form_header: "",
        user_id_expression: "",
        user_form_questions: [
          {
            label: "What is your name",
            qtype: "Free text",
            var_name: "name",
          },
        ],
      },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "third",
      next_step: "",
      action_name: "Output",
      initial_step: false,
      configuration: {
        markdown: false,
        output_text: "hello {{name}}",
      },
    });
  });
  it("should run", async () => {
    const user = await User.findOne({ id: 1 });
    assertIsSet(user);
    const trigger = Trigger.findOne({ name: "uformwf" });
    assertIsSet(trigger);
    const wfrun = await WorkflowRun.create({
      trigger_id: trigger.id!,
    });
    await wfrun.run({ user });
    expect(wfrun.context.x).toBe(1);
    expect(wfrun.status).toBe("Waiting");
    expect(wfrun.wait_info).toStrictEqual({ form: true, user_id: 1 });

    await wfrun.provide_form_input({ name: "Tom" });
    await wfrun.run({
      user,
    });
    expect(wfrun.status).toBe("Waiting");
    expect(wfrun.context.name).toBe("Tom");
    expect(wfrun.wait_info.output).toBe("hello Tom");

    await wfrun.provide_form_input({});
    await wfrun.run({
      user,
    });
    expect(wfrun.status).toBe("Finished");
  });
  it("should run interactively", async () => {
    const user = await User.findOne({ id: 1 });
    assertIsSet(user);
    const trigger = Trigger.findOne({ name: "uformwf" });
    assertIsSet(trigger);
    const wfrun = await WorkflowRun.create({
      trigger_id: trigger.id!,
    });
    const runres0 = await wfrun.run({ user, interactive: true });
    expect(runres0.popup).toContain("/actions/fill-workflow-form/");
    expect(runres0.popup).toContain("?resume=");

    expect(wfrun.context.x).toBe(1);
    expect(wfrun.status).toBe("Waiting");
    expect(wfrun.wait_info).toStrictEqual({ form: true, user_id: 1 });

    await wfrun.provide_form_input({ name: "Tom" });
    const runres1 = await wfrun.run({
      user,
      interactive: true,
    });
    expect(runres1.popup).toContain("/actions/fill-workflow-form/");
    expect(runres1.popup).toContain("?resume=");
    expect(wfrun.status).toBe("Waiting");
    expect(wfrun.wait_info.output).toBe("hello Tom");
    expect(wfrun.context.name).toBe("Tom");
    await wfrun.provide_form_input({});
    await wfrun.run({
      user,
    });
    expect(wfrun.status).toBe("Finished");
  });
  it("should skip form on only-if", async () => {
    const trigger = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "uformwf0",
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
      next_step: "third",
      action_name: "UserForm",
      initial_step: false,
      only_if: "x>5",
      configuration: {
        form_header: "",
        user_id_expression: "",
        user_form_questions: [
          {
            label: "What is your name",
            qtype: "Free text",
            var_name: "name",
          },
        ],
      },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "third",
      next_step: "",
      action_name: "run_js_code",
      initial_step: false,
      configuration: { code: `return {x:2}` },
    });
    const user = await User.findOne({ id: 1 });
    assertIsSet(user);
    const wfrun = await WorkflowRun.create({
      trigger_id: trigger.id!,
    });
    await wfrun.run({ user });
    expect(wfrun.context.x).toBe(2);
    expect(wfrun.status).toBe("Finished");
  });
});

describe("Workflow reopen waiting run", () => {
  const getTrigger = () => {
    const trigger = Trigger.findOne({ name: "resumewf" });
    assertIsSet(trigger);
    return trigger;
  };
  const clearRuns = async () =>
    await db.deleteWhere("_sc_workflow_runs", { trigger_id: getTrigger().id });
  const countRuns = async () =>
    await WorkflowRun.count({ trigger_id: getTrigger().id });
  const startRun = async (args: GenObj = {}) => {
    const user = await User.findOne({ id: 1 });
    return await getTrigger().runWithoutRow({
      user,
      interactive: true,
      ...args,
    });
  };
  const setReopen = async (reopen_waiting_run: boolean) =>
    await Trigger.update(getTrigger().id!, {
      configuration: { reopen_waiting_run },
    });

  it("should create workflow", async () => {
    const trigger = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "resumewf",
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "ask",
      next_step: "greet",
      action_name: "UserForm",
      initial_step: true,
      configuration: {
        user_form_questions: [
          { label: "What is your name", qtype: "Free text", var_name: "name" },
        ],
      },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "greet",
      next_step: "",
      action_name: "Output",
      initial_step: false,
      configuration: { output_text: "hello {{name}}" },
    });
  });
  it("should start a new run each time by default", async () => {
    await clearRuns();
    const res1 = await startRun();
    const res2 = await startRun();
    expect(res1.popup).toBe(
      `/actions/fill-workflow-form/${res1.__wf_run_id}?resume=1`
    );
    expect(res2.__wf_run_id).not.toBe(res1.__wf_run_id);
    expect(await countRuns()).toBe(2);
  });
  it("should reopen run waiting on form or output, until finished", async () => {
    await setReopen(true);
    await clearRuns();
    const res1 = await startRun();
    const res2 = await startRun();
    expect(res2.__wf_run_id).toBe(res1.__wf_run_id);
    expect(res2.popup).toBe(
      `/actions/fill-workflow-form/${res1.__wf_run_id}?resume=1`
    );
    expect(await countRuns()).toBe(1);

    // answer the form: run now waits on the output step
    const user = await User.findOne({ id: 1 });
    assertIsSet(user);
    const wfrun = await WorkflowRun.findOne({ id: res1.__wf_run_id });
    await wfrun.provide_form_input({ name: "Tom" });
    await wfrun.run({ user, interactive: true });
    expect(wfrun.wait_info.output).toBe("hello Tom");
    const res3 = await startRun();
    expect(res3.__wf_run_id).toBe(res1.__wf_run_id);

    // finished runs are not reopened
    await wfrun.provide_form_input({});
    await wfrun.run({ user, interactive: true });
    expect(wfrun.status).toBe("Finished");
    const res4 = await startRun();
    expect(res4.__wf_run_id).not.toBe(res1.__wf_run_id);
    expect(await countRuns()).toBe(2);
  });
  it("should only reopen run started on the same row", async () => {
    await clearRuns();
    const resRow1 = await startRun({ row: { id: 1 } });
    const resRow2 = await startRun({ row: { id: 2 } });
    expect(resRow2.__wf_run_id).not.toBe(resRow1.__wf_run_id);
    const resRow1Again = await startRun({ row: { id: "1" } });
    expect(resRow1Again.__wf_run_id).toBe(resRow1.__wf_run_id);
    // no row: latest waiting run of the user
    const resNoRow = await startRun();
    expect(resNoRow.__wf_run_id).toBe(resRow2.__wf_run_id);
    expect(await countRuns()).toBe(2);
  });
  it("should not reopen for other users, anonymous or non-interactive", async () => {
    await clearRuns();
    const res1 = await startRun();
    const otherUser = await User.findOne({ id: 2 });
    assertIsSet(otherUser);
    const resOther = await startRun({ user: otherUser });
    expect(resOther.__wf_run_id).not.toBe(res1.__wf_run_id);
    const resAnon = await startRun({ user: undefined });
    expect(resAnon.__wf_run_id).not.toBe(res1.__wf_run_id);
    await startRun({ interactive: false });
    expect(await countRuns()).toBe(4);
  });
  it("should reopen in workflow room", async () => {
    await clearRuns();
    const view = await View.create({
      name: "resumewfroom",
      viewtemplate: "WorkflowRoom",
      configuration: { workflow: "resumewf" },
      min_role: 100,
    });
    const html1 = await view.run({}, mockReqRes);
    const run = await WorkflowRun.findOne({ trigger_id: getTrigger().id });
    expect(run.status).toBe("Waiting");
    expect(html1).toContain(`id="wfroom-${run.id}"`);
    const html2 = await view.run({}, mockReqRes);
    expect(html2).toContain(`id="wfroom-${run.id}"`);
    expect(await countRuns()).toBe(1);

    await setReopen(false);
    const html3 = await view.run({}, mockReqRes);
    expect(html3).not.toContain(`id="wfroom-${run.id}"`);
    expect(await countRuns()).toBe(2);
  });
});

describe("Workflow with notify in ForLoop", () => {
  it("should create steps", async () => {
    const trigger = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "forloopnotifywf",
    });
    const trigger_id = trigger.id!;
    await WorkflowStep.create({
      trigger_id,
      name: "set_xs",
      next_step: "loop",
      only_if: "",
      action_name: "SetContext",
      initial_step: true,
      configuration: {
        ctx_values: "{xs: [1,2,3,4,5,6,7,8,9]}",
      },
    });
    await WorkflowStep.create({
      trigger_id,
      name: "loop",
      next_step: "step5",
      only_if: "",
      action_name: "ForLoop",
      initial_step: false,
      configuration: {
        item_variable: "x",
        index_variable: "ix",
        array_expression: "xs",
        loop_body_initial_step: "step3",
      },
    });
    await WorkflowStep.create({
      name: "step3",
      trigger_id,
      next_step: "step4",
      only_if: "",
      action_name: "run_js_code",
      initial_step: false,
      configuration: {
        code: "let y = x+ix;\r\n\r\nawait sleep(100+y)",
        run_where: "Server",
      },
    });
    await WorkflowStep.create({
      name: "step4",
      trigger_id,
      next_step: "",
      only_if: "",
      action_name: "toast",
      initial_step: false,
      configuration: {
        text: "{{ix+1}}",
        title: "",
        notify_type: "Notify",
        remove_delay: 1,
      },
    });
    await WorkflowStep.create({
      name: "step5",
      trigger_id,
      next_step: "",
      only_if: "",
      action_name: "run_js_code",
      initial_step: false,
      configuration: {
        code: "1",
        run_where: "Server",
      },
    });
  });

  it("should run interactively", async () => {
    const user = await User.findOne({ id: 1 });
    assertIsSet(user);
    const trigger = Trigger.findOne({ name: "forloopnotifywf" });
    assertIsSet(trigger);
    const wfrun = await WorkflowRun.create({
      trigger_id: trigger.id!,
    });
    const runres0 = await wfrun.run({ user, interactive: true });

    expect(runres0.notify).toBe("1");
    expect(runres0.resume_workflow).toBe(wfrun.id);

    expect(wfrun.context.x).toBe(2);
    const runres1 = await wfrun.run({
      user,
      interactive: true,
    });

    expect(runres1.notify).toBe("2");
    expect(runres1.resume_workflow).toBe(wfrun.id);

    await wfrun.run({
      user,
    });
    expect(wfrun.status).toBe("Finished");
  });
});

describe("Workflow step operations", () => {
  it("should generate a diagram", async () => {
    const trigger = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "diagramTrigger",
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "startStep",
      next_step: "endStep",
      action_name: "SetContext",
      initial_step: true,
      configuration: { ctx_values: "{x: 1}" },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "endStep",
      initial_step: false,
      action_name: "SetContext",
      configuration: { ctx_values: "{y: 2}" },
    });
    const steps = await WorkflowStep.find({ trigger_id: trigger.id! });
    const diagram = WorkflowStep.generate_diagram(steps);
    expect(diagram).toContain("startStep");
    expect(diagram).toContain("endStep");
  });

  it("should handle delete with connect_prev_next", async () => {
    const trigger = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "deleteTrigger",
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "step1",
      next_step: "step2",
      action_name: "SetContext",
      initial_step: true,
      configuration: { ctx_values: "{x: 1}" },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "step2",
      next_step: "step3",
      action_name: "SetContext",
      initial_step: false,
      configuration: { ctx_values: "{y: 2}" },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "step3",
      action_name: "SetContext",
      initial_step: false,
      configuration: { ctx_values: "{z: 3}" },
    });

    const step2 = await WorkflowStep.findOne({ name: "step2" });
    assertIsSet(step2);
    await step2.delete(true);

    const updatedStep1 = await WorkflowStep.findOne({ name: "step1" });
    assertIsSet(updatedStep1);
    expect(updatedStep1.next_step).toBe("step3");
  });

  it("should find steps with specific conditions", async () => {
    const trigger = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "findTrigger",
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "findStep1",
      next_step: "findStep2",
      action_name: "SetContext",
      initial_step: true,
      configuration: { ctx_values: "{x: 1}" },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "findStep2",
      action_name: "SetContext",
      initial_step: false,
      configuration: { ctx_values: "{y: 2}" },
    });

    const steps = await WorkflowStep.find({ trigger_id: trigger.id! });
    expect(steps.length).toBe(2);
    expect(steps[0].name).toBe("findStep1");
    expect(steps[1].name).toBe("findStep2");
  });

  // More tests for update, delete, and 'get diagram loop link backs'
  it("should update a workflow steop", async () => {
    const trigger = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "updateTrigger",
    });
    const step = await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "updateStep",
      next_step: "nextStep",
      action_name: "SetContext",
      initial_step: true,
      configuration: { ctx_values: "{x: 1}" },
    });
    const fetchedStep = await WorkflowStep.findOne({ name: "updateStep" });
    assertIsSet(fetchedStep);
    await fetchedStep.update({
      next_step: "updatedNextStep",
    });
    const updatedStep = await WorkflowStep.findOne({ name: "updateStep" });
    assertIsSet(updatedStep);
    expect(updatedStep.next_step).toBe("updatedNextStep");
  });

  it("should get diagram loop link backs", async () => {
    const trigger = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "loopTrigger",
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "forLoopStep",
      action_name: "ForLoop",
      initial_step: true,
      configuration: {
        loop_body_initial_step: "loopBodyStep",
      },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "loopBodyStep",
      next_step: "endStep",
      action_name: "SetContext",
      initial_step: false,
      configuration: { ctx_values: `return {y: 2}` },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "endStep",
      action_name: "SetContext",
      initial_step: false,
      configuration: { ctx_values: `return {z: 3}` },
    });
    const steps = await WorkflowStep.find({ trigger_id: trigger.id! });
    const loopLinks = WorkflowStep.getDiagramLoopLinkBacks(steps);
    expect(loopLinks["endStep"]).toBe("forLoopStep");
  });

  it("should delet a workflow step and connect previous to next", async () => {
    const trigger = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "deleteConnectTrigger",
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "stepA",
      next_step: "stepB",
      action_name: "SetContext",
      initial_step: true,
      configuration: { ctx_values: "{x: 1}" },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "stepB",
      next_step: "stepC",
      action_name: "SetContext",
      initial_step: false,
      configuration: { ctx_values: "{y: 2}" },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "stepC",
      action_name: "SetContext",
      initial_step: false,
      configuration: { ctx_values: "{z: 3}" },
    });

    const stepB = await WorkflowStep.findOne({ name: "stepB" });
    assertIsSet(stepB);
    await stepB.delete(true);

    const updatedStepA = await WorkflowStep.findOne({ name: "stepA" });
    assertIsSet(updatedStepA);
    expect(updatedStepA.next_step).toBe("stepC");
  });

  it("should handle reserved names in mermaid diagram generation", async () => {
    const trigger = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "reservedNamesTrigger",
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "end",
      next_step: "subgraph",
      action_name: "SetContext",
      initial_step: true,
      configuration: { ctx_values: "{x: 1}" },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "subgraph",
      action_name: "SetContext",
      initial_step: false,
      configuration: { ctx_values: "{y: 2}" },
    });
    const steps = await WorkflowStep.find({ trigger_id: trigger.id! });
    const diagram = WorkflowStep.generate_diagram(steps);
    expect(diagram).toContain("flowchart TD");
    expect(diagram).toContain('_end_["`**end**\n    SetContext`"]:::wfstep');
    expect(diagram).toContain(
      '_subgraph_["`**subgraph**\n    SetContext`"]:::wfstep'
    );
    expect(diagram).toContain("_Start--");
    expect(diagram).toContain("--> _End__subgraph_");
  });
});

describe("Workflow mutex", () => {
  let logTable: Table;

  beforeAll(async () => {
    logTable = await Table.create("wf_mutex_log");
    await Field.create({
      table: logTable,
      name: "case",
      label: "case",
      type: "String",
    });
    await Field.create({
      table: logTable,
      name: "phase",
      label: "phase",
      type: "String",
    });
  });

  const markers = async (caseName: string): Promise<string[]> => {
    const rows = await logTable.getRows({ case: caseName }, { orderBy: "id" });
    return rows.map((r: any) => r.phase);
  };

  const logStepCode = (caseName: string, sleepMs: number) => `
    const table = Table.findOne({name: "wf_mutex_log"});
    await table.insertRow({case: "${caseName}", phase: "start"});
    await sleep(${sleepMs});
    await table.insertRow({case: "${caseName}", phase: "end"});
    return {};
  `;

  // Without the lock, the same setup should overlap instead - proving
  // this test can actually tell locked from unlocked.
  it("without the lock, concurrent runs interleave", async () => {
    const user = await User.findOne({ id: 1 });
    assertIsSet(user);
    const trigger = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "mutex_nolock_wf",
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "unlocked_step",
      action_name: "run_js_code",
      initial_step: true,
      configuration: {
        code: logStepCode("nolock", 300),
        run_where: "Server",
      },
    });

    const run1 = await WorkflowRun.create({ trigger_id: trigger.id! });
    const run2 = await WorkflowRun.create({ trigger_id: trigger.id! });
    await Promise.all([run1.run({ user }), run2.run({ user })]);

    expect(await markers("nolock")).toStrictEqual([
      "start",
      "start",
      "end",
      "end",
    ]);
  });

  it("run-scoped AcquireLock/ReleaseLock keeps concurrent runs from overlapping across steps", async () => {
    const user = await User.findOne({ id: 1 });
    assertIsSet(user);
    const trigger = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "mutex_runlock_wf",
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "acquire",
      action_name: "AcquireLock",
      next_step: "log",
      initial_step: true,
      configuration: { lock_name: `"ts-runlock"` },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "log",
      action_name: "run_js_code",
      next_step: "release",
      initial_step: false,
      configuration: {
        code: logStepCode("runlock", 300),
        run_where: "Server",
      },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "release",
      action_name: "ReleaseLock",
      initial_step: false,
      configuration: { lock_name: `"ts-runlock"` },
    });

    const run1 = await WorkflowRun.create({ trigger_id: trigger.id! });
    const run2 = await WorkflowRun.create({ trigger_id: trigger.id! });
    await Promise.all([run1.run({ user }), run2.run({ user })]);

    expect(await markers("runlock")).toStrictEqual([
      "start",
      "end",
      "start",
      "end",
    ]);
  });

  // First run holds the lock for 1s; the second, started 200ms later with
  // a 300ms timeout, should fail while the first is still holding it.
  it("lock timeout fails a run that can't acquire in time", async () => {
    const user = await User.findOne({ id: 1 });
    assertIsSet(user);
    const trigger = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "mutex_timeout_wf",
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "acquire",
      action_name: "AcquireLock",
      next_step: "log",
      initial_step: true,
      configuration: {
        lock_name: `"ts-timeoutlock"`,
        lock_timeout: 0.3,
      },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "log",
      action_name: "run_js_code",
      next_step: "release",
      initial_step: false,
      configuration: {
        code: logStepCode("timeoutlock", 1000),
        run_where: "Server",
      },
    });
    await WorkflowStep.create({
      trigger_id: trigger.id!,
      name: "release",
      action_name: "ReleaseLock",
      initial_step: false,
      configuration: { lock_name: `"ts-timeoutlock"` },
    });

    const run1 = await WorkflowRun.create({ trigger_id: trigger.id! });
    const run2 = await WorkflowRun.create({ trigger_id: trigger.id! });

    const firstPromise = run1.run({ user });
    await sleep(200); // let run1 acquire the lock and start its 1s sleep
    // markAsError logs the (here, expected) failure to console.error -
    // silence it for just this call so the test output stays clean
    const errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    await run2.run({ user });
    errSpy.mockRestore();
    await firstPromise;

    expect(run2.status).toBe("Error");
    expect(String(run2.error)).toMatch(/lock timeout/i);
    expect(await markers("timeoutlock")).toStrictEqual(["start", "end"]);
  });
});
