import { request } from "../auth/testhelp.js";
import getApp from "../app.js";
import {
  getAdminLoginCookie,
  itShouldRedirectUnauthToLogin,
  toInclude,
  toNotInclude,
  resetToFixtures,
} from "../auth/testhelp.js";
import db from "@saltcorn/data/db";
import { getState } from "@saltcorn/data/db/state";
import Trigger from "@saltcorn/data/models/trigger";
import WorkflowRun from "@saltcorn/data/models/workflow_run";

let run;

beforeAll(async () => {
  await resetToFixtures();
  const trigger = await Trigger.create({
    action: "Workflow",
    when_trigger: "Never",
    name: "live_refresh_wf",
  });
  run = await WorkflowRun.create({
    trigger_id: trigger.id,
    status: "Running",
    context: { counter: 1 },
  });
});

afterAll(db.close);

describe("Workflow runs live refresh", () => {
  itShouldRedirectUnauthToLogin("/actions/runs?fragment=1");
  itShouldRedirectUnauthToLogin("/actions/run/1?fragment=1");

  it("puts the refresh script on the runs list", async () => {
    const app = await getApp({ disableCsrf: true });
    const loginCookie = await getAdminLoginCookie();
    await request(app)
      .get("/actions/runs")
      .set("Cookie", loginCookie)
      .expect(toInclude(`id="wf-runs-list"`))
      .expect(toInclude(`searchParams.set("fragment", "1")`));
  });

  it("returns only the list as a fragment, active while a run is going", async () => {
    const app = await getApp({ disableCsrf: true });
    const loginCookie = await getAdminLoginCookie();
    await request(app)
      .get("/actions/runs?fragment=1")
      .set("Cookie", loginCookie)
      .expect(toInclude(`<div id="wf-runs-list" data-active="true">`))
      .expect(toInclude("live_refresh_wf"))
      .expect(toNotInclude("<html"));
  });

  it("shows Stopping once a running run is asked to stop", async () => {
    const app = await getApp({ disableCsrf: true });
    const loginCookie = await getAdminLoginCookie();
    await run.stop();
    await request(app)
      .get("/actions/runs?fragment=1")
      .set("Cookie", loginCookie)
      .expect(toInclude("Stopping"));
    await request(app)
      .get(`/actions/run/${run.id}?fragment=1`)
      .set("Cookie", loginCookie)
      .expect(toInclude("Stopping"));
    await getState().setConfig("workflow_runs_to_stop", []);
  });

  it("returns the run details and traces as a fragment", async () => {
    const app = await getApp({ disableCsrf: true });
    const loginCookie = await getAdminLoginCookie();
    await request(app)
      .get(`/actions/run/${run.id}?fragment=1`)
      .set("Cookie", loginCookie)
      .expect(toInclude(`<div id="wf-run-details" data-active="true">`))
      .expect(toInclude(`<div id="wf-run-traces">`))
      .expect(toInclude("counter"))
      .expect(toNotInclude("<html"));
    await request(app)
      .get(`/actions/run/${run.id}`)
      .set("Cookie", loginCookie)
      .expect(toInclude(`["wf-run-details","wf-run-traces"]`));
  });

  it("is not active once no run is going", async () => {
    const app = await getApp({ disableCsrf: true });
    const loginCookie = await getAdminLoginCookie();
    await run.update({ status: "Finished" });
    await request(app)
      .get("/actions/runs?fragment=1")
      .set("Cookie", loginCookie)
      .expect(toInclude(`<div id="wf-runs-list" data-active="false">`));
    await request(app)
      .get(`/actions/run/${run.id}?fragment=1`)
      .set("Cookie", loginCookie)
      .expect(toInclude(`<div id="wf-run-details" data-active="false">`));
  });
});
