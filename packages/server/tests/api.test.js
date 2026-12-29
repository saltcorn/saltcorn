import { request as request } from "../auth/testhelp.js";
import getApp from "../app.js";
import Table from "@saltcorn/data/models/table";
import Trigger from "@saltcorn/data/models/trigger";
import File from "@saltcorn/data/models/file";
import Field from "@saltcorn/data/models/field";
import User from "@saltcorn/data/models/user";
import { getState } from "@saltcorn/data/db/state";

import { promises as fs } from "fs";
import fsSync from "fs";
import path from "path";
import { tmpdir } from "os";

import {
  getStaffLoginCookie,
  getAdminLoginCookie,
  getUserLoginCookie,
  resetToFixtures,
  respondJsonWith,
  succeedJsonWith,
  notAuthorized,
  toRedirect,
  toInclude,
  succeedJsonWithWholeBody,
  toSucceed,
} from "../auth/testhelp.js";
import db from "@saltcorn/data/db";
import { sleep } from "@saltcorn/data/tests/mocks";

beforeAll(async () => {
  await resetToFixtures();
  await File.ensure_file_store();
  await File.from_req_files(
    {
      mimetype: "image/png",
      name: "rick1.png",
      mv: async (fnm) => {
        await fs.writeFile(fnm, "nevergonnagiveyouup");
      },
      size: 245752,
    },
    1,
    80
  );
});
afterAll(db.close);

describe("API read", () => {
  it("should get books for public simple", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/books/")
      .expect(
        succeedJsonWith(
          (rows) =>
            rows.length == 2 &&
            rows[0].author === "Herman Melville" &&
            rows[0].pages === 967
        )
      );
  });
  it("should get books for public fts", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/books/?_fts=Herman")
      .expect(
        succeedJsonWith(
          (rows) =>
            rows.length == 1 &&
            rows[0].author === "Herman Melville" &&
            rows[0].pages === 967
        )
      );
  });
  it("should get books for public with only some fields", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/books/?fields=author")
      .expect(
        succeedJsonWith(
          (rows) =>
            rows.length == 2 &&
            rows[0].author === "Herman Melville" &&
            !rows[0].pages
        )
      );
  });
  it("should get books for public with two fields", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/books/?fields=author%2Cpages")
      .expect(
        succeedJsonWith(
          (rows) =>
            rows.length == 2 &&
            rows[0].author === "Herman Melville" &&
            rows[0].pages
        )
      );
  });
  it("should get books for public with search", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/books/?pages=967")
      .expect(
        succeedJsonWith(
          (rows) =>
            rows.length == 1 &&
            rows[0].author === "Herman Melville" &&
            rows[0].pages === 967
        )
      );
  });
  it("should get books limit", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/books/?limit=1&offset=1&sortBy=pages")
      .expect(
        succeedJsonWith(
          (rows) =>
            rows.length == 1 &&
            rows[0].author === "Herman Melville" &&
            rows[0].pages === 967
        )
      );
  });
  it("should get books limit with offset 0", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/books/?limit=1&offset=0&sortBy=pages")
      .expect(succeedJsonWith((rows) => rows.length == 1));
  });

  it("should handle fkey args ", async () => {
    const loginCookie = await getAdminLoginCookie();
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/patients/?favbook=1")
      .set("Cookie", loginCookie)
      .expect(succeedJsonWith((rows) => rows.length == 1));
  });
  it("should handle fkey args with no value", async () => {
    const loginCookie = await getAdminLoginCookie();
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/patients/?favbook=")
      .set("Cookie", loginCookie)
      .expect(succeedJsonWith((rows) => rows.length == 0));
  });

  it("should get books for public with search and one field", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/books/?fields=author&pages=967")
      .expect(
        succeedJsonWith(
          (rows) =>
            rows.length == 1 &&
            rows[0].author === "Herman Melville" &&
            !rows[0].pages
        )
      );
  });
  it("should not allow public access to patients", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app).get("/api/patients/").expect(notAuthorized);
  });
  it("should allow staff access to patients", async () => {
    const loginCookie = await getStaffLoginCookie();

    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/patients/")
      .set("Cookie", loginCookie)
      .expect(succeedJsonWith((rows) => rows.length == 2));
  });
  it("should dereference", async () => {
    const loginCookie = await getStaffLoginCookie();

    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/patients/?dereference=favbook")
      .set("Cookie", loginCookie)
      .expect(
        succeedJsonWith(
          (rows) =>
            rows.length == 2 &&
            rows.find((r) => r.favbook === 1).favbook_author ==
              "Herman Melville"
        )
      );
  });
  it("should add version counts", async () => {
    const patients = Table.findOne({ name: "patients" });
    await patients.update({ versioned: true });

    const loginCookie = await getStaffLoginCookie();

    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/patients/?versioncount=on")
      .set("Cookie", loginCookie)
      .expect(
        succeedJsonWith((rows) => rows.length == 2 && +rows[0]._versions === 0)
      );
  });
  it("should get distinct authors for public", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/books/distinct/author")
      .expect(
        succeedJsonWith((vals) => {
          return vals.length == 2 && vals.includes("Herman Melville");
        })
      );
  });
  it("should not allow public access to distinct patients", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app).get("/api/patients/distinct/name").expect(notAuthorized);
  });
  it("should allow staff access to distinct patients", async () => {
    const loginCookie = await getStaffLoginCookie();

    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/patients/distinct/name")
      .set("Cookie", loginCookie)
      .expect(
        succeedJsonWith(
          (rows) => rows.length == 2 && rows.includes("Kirk Douglas")
        )
      );
  });
});
describe("API count", () => {
  it("should count books for public simple", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/books/count")
      .expect(succeedJsonWith((count) => count === 2));
  });

  // it("should count books for public fts", async () => {

  it("should count books for public with search", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/books/count?pages=967")
      .expect(succeedJsonWith((count) => count === 1));
  });
  it("should count with fkey args ", async () => {
    const loginCookie = await getAdminLoginCookie();
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/patients/count/?favbook=1")
      .set("Cookie", loginCookie)
      .expect(succeedJsonWith((count) => count === 1));
  });
  it("should count with fkey args with no value", async () => {
    const loginCookie = await getAdminLoginCookie();
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/patients/count/?favbook=")
      .set("Cookie", loginCookie)
      .expect(succeedJsonWith((count) => count === 0));
  });
  it("should count books for public with search and one field", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/books/count/?fields=author&pages=967")
      .expect(succeedJsonWith((count) => count === 1));
  });
  it("should not allow public count access to patients", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app).get("/api/patients/count").expect(notAuthorized);
  });
  it("should allow staff count access to patients", async () => {
    const loginCookie = await getStaffLoginCookie();
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/patients/count")
      .set("Cookie", loginCookie)
      .expect(succeedJsonWith((count) => count === 2));
  });
});
describe("API post", () => {
  it("should post books", async () => {
    const loginCookie = await getAdminLoginCookie();

    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/books/")
      .set("Cookie", loginCookie)
      .send({
        author: "Karl Marx",
        pages: 1285,
        irrelevant: "bar",
      })
      .set("Content-Type", "application/json")
      .set("Accept", "application/json")
      .expect(succeedJsonWith((resp) => resp && typeof resp === "number"));
  });
  it("should not post books as staff", async () => {
    const loginCookie = await getStaffLoginCookie();

    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/books/")
      .set("Cookie", loginCookie)
      .send({
        author: "Karl Marx",
        pages: 1285,
      })
      .set("Content-Type", "application/json")
      .set("Accept", "application/json")
      .expect(notAuthorized);
  });
  it("should post with missing required fields", async () => {
    const loginCookie = await getAdminLoginCookie();

    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/books/")
      .set("Cookie", loginCookie)
      .send({
        author: "Rosa Luxembourgh",
      })
      .set("Content-Type", "application/json")
      .set("Accept", "application/json")
      .expect(
        respondJsonWith(
          400,
          (resp) => resp.error && resp.error.includes("pages")
        )
      );
  });
  it("should post with invalid field", async () => {
    const loginCookie = await getAdminLoginCookie();

    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/books/")
      .set("Cookie", loginCookie)
      .send({
        author: "Simone Weil",
        pages: -10,
      })
      .set("Content-Type", "application/json")
      .set("Accept", "application/json")
      .expect(
        respondJsonWith(
          400,
          (resp) => resp.error == "pages: Must be 0 or higher"
        )
      );
  });

  it("should edit books", async () => {
    const loginCookie = await getAdminLoginCookie();

    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/books/3")
      .set("Cookie", loginCookie)
      .send({
        author: "Karl Marx",
        pages: 1286,
      })
      .set("Content-Type", "application/json")
      .set("Accept", "application/json")
      .expect(succeedJsonWith((resp) => resp === true));
  });
  it("should edit books with just one field", async () => {
    const loginCookie = await getAdminLoginCookie();

    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/books/3")
      .set("Cookie", loginCookie)
      .send({
        author: "Also Engels",
        irrelevant: "foo",
      })
      .set("Content-Type", "application/json")
      .set("Accept", "application/json")
      .expect(succeedJsonWith((resp) => resp === true));
  });
  it("should not edit books with invalid field", async () => {
    const loginCookie = await getAdminLoginCookie();

    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/books/3")
      .set("Cookie", loginCookie)
      .send({
        pages: -45,
      })
      .set("Content-Type", "application/json")
      .set("Accept", "application/json")
      .expect(
        respondJsonWith(
          400,
          (resp) => resp.error == "pages: Must be 0 or higher"
        )
      );
  });
  it("should delete books", async () => {
    const loginCookie = await getAdminLoginCookie();

    const app = await getApp({ disableCsrf: true });
    await request(app)
      .delete("/api/books/3")
      .set("Cookie", loginCookie)

      .set("Content-Type", "application/json")
      .set("Accept", "application/json")
      .expect(succeedJsonWith((resp) => resp === true));
  });
});
describe("API authentication", () => {
  it("should generate token", async () => {
    const app = await getApp({ disableCsrf: true });
    const loginCookie = await getAdminLoginCookie();
    await request(app)
      .post("/useradmin/gen-api-token/1")
      .set("Cookie", loginCookie)
      .expect(toRedirect("/useradmin/1"));
    const u = await User.findOne({ id: 1 });
    const tokens = await u.listApiTokens();
    expect(tokens.length).toBeGreaterThan(0);
  });
  it("should allow access to patients with query string ", async () => {
    const app = await getApp();
    const u = await User.findOne({ id: 1 });
    const tokens = await u.listApiTokens();
    const token = tokens[0] ? tokens[0].token : u.api_token;
    const url = "/api/patients/?access_token=" + token;
    await request(app)
      .get(url)
      .expect(succeedJsonWith((rows) => rows.length == 2));
  });
  it("should allow access to patients with bearer token", async () => {
    const app = await getApp();
    const u = await User.findOne({ id: 1 });
    const tokens = await u.listApiTokens();
    const token = tokens[0] ? tokens[0].token : u.api_token;
    const url = "/api/patients/";
    await request(app)
      .get(url)
      .set("Authorization", "Bearer " + token)
      .expect(succeedJsonWith((rows) => rows.length == 2));
  });
  it("should not show file to public", async () => {
    const app = await getApp();
    await request(app)
      .get("/api/serve-files/rick1.png")
      .expect(respondJsonWith(404, (b) => b.error === "Not found"));
  });
  it("should show file to user", async () => {
    const app = await getApp();
    const u = await User.findOne({ id: 1 });
    const tokens = await u.listApiTokens();
    const token = tokens[0] ? tokens[0].token : u.api_token;
    await request(app)
      .get("/api/serve-files/rick1.png")
      .set("Authorization", "Bearer " + token)
      .expect(200);
  });
  describe("action authentication", () => {
    let adminToken, staffToken;

    beforeAll(async () => {
      await Trigger.create({
        action: "run_js_code",
        when_trigger: "API call",
        name: "apicalladmin",
        min_role: 1,
        configuration: {
          code: `return {area: 1}`,
        },
      });
      await Trigger.create({
        action: "run_js_code",
        when_trigger: "API call",
        name: "apicallstaff",
        min_role: 40,
        configuration: {
          code: `return {area: 40}`,
        },
      });
      await Trigger.create({
        action: "run_js_code",
        when_trigger: "API call",
        name: "apicallpublic",
        min_role: 100,
        configuration: {
          code: `return {area: 100}`,
        },
      });

      const admin = await User.findOne({ email: "admin@foo.com" });
      const staff = await User.findOne({ email: "staff@foo.com" });
      adminToken = await admin.getNewAPIToken();
      staffToken = await staff.getNewAPIToken();
    });

    it("should POST to trigger with admin token", async () => {
      const app = await getApp({ disableCsrf: true });
      for (const { triggerName, expectedArea } of [
        { triggerName: "apicalladmin", expectedArea: 1 },
        { triggerName: "apicallstaff", expectedArea: 40 },
        { triggerName: "apicallpublic", expectedArea: 100 },
      ]) {
        await request(app)
          .post(`/api/action/${triggerName}`)
          .set("Authorization", "Bearer " + adminToken)
          .set("Content-Type", "application/json")
          .set("Accept", "application/json")
          .expect(
            succeedJsonWithWholeBody(
              (resp) =>
                resp?.data?.area === expectedArea && resp.success === true
            )
          );
      }
    });

    it("should POST to trigger with admin session", async () => {
      const app = await getApp({ disableCsrf: true });
      const loginCookie = await getAdminLoginCookie();
      for (const { triggerName, expectedArea } of [
        { triggerName: "apicalladmin", expectedArea: 1 },
        { triggerName: "apicallstaff", expectedArea: 40 },
        { triggerName: "apicallpublic", expectedArea: 100 },
      ]) {
        await request(app)
          .post(`/api/action/${triggerName}`)
          .set("Cookie", loginCookie)
          .set("Content-Type", "application/json")
          .set("Accept", "application/json")
          .expect(
            succeedJsonWithWholeBody(
              (resp) =>
                resp?.data?.area === expectedArea && resp.success === true
            )
          );
      }
    });

    it("should POST to trigger with staff token", async () => {
      const app = await getApp({ disableCsrf: true });
      for (const { triggerName, expectedArea } of [
        { triggerName: "apicallstaff", expectedArea: 40 },
        { triggerName: "apicallpublic", expectedArea: 100 },
      ]) {
        await request(app)
          .post(`/api/action/${triggerName}`)
          .set("Authorization", "Bearer " + staffToken)
          .set("Content-Type", "application/json")
          .set("Accept", "application/json")
          .expect(
            succeedJsonWithWholeBody(
              (resp) =>
                resp?.data?.area === expectedArea && resp.success === true
            )
          );
      }
    });

    it("should POST to trigger with staff session", async () => {
      const app = await getApp({ disableCsrf: true });
      const loginCookie = await getStaffLoginCookie();
      for (const { triggerName, expectedArea } of [
        { triggerName: "apicallstaff", expectedArea: 40 },
        { triggerName: "apicallpublic", expectedArea: 100 },
      ]) {
        await request(app)
          .post(`/api/action/${triggerName}`)
          .set("Cookie", loginCookie)
          .set("Content-Type", "application/json")
          .set("Accept", "application/json")
          .expect(
            succeedJsonWithWholeBody(
              (resp) =>
                resp?.data?.area === expectedArea && resp.success === true
            )
          );
      }
    });

    it("should POST to trigger as public", async () => {
      const app = await getApp({ disableCsrf: true });
      await request(app)
        .post("/api/action/apicallpublic")
        .set("Content-Type", "application/json")
        .set("Accept", "application/json")
        .expect(
          succeedJsonWithWholeBody(
            (resp) => resp?.data?.area === 100 && resp.success === true
          )
        );
    });

    it("should not POST to trigger with staff token", async () => {
      const app = await getApp({ disableCsrf: true });
      await request(app)
        .post("/api/action/apicalladmin")
        .set("Authorization", "Bearer " + staffToken)
        .set("Content-Type", "application/json")
        .set("Accept", "application/json")
        .expect(notAuthorized);
    });

    it("should not Post to trigger with staff session", async () => {
      const app = await getApp({ disableCsrf: true });
      await request(app)
        .post("/api/action/apicalladmin")
        .set("Cookie", await getStaffLoginCookie())
        .set("Content-Type", "application/json")
        .set("Accept", "application/json")
        .expect(notAuthorized);
    });

    it("should not POST to trigger without any authentication", async () => {
      const app = await getApp({ disableCsrf: true });
      for (const triggerName of ["apicalladmin", "apicallstaff"]) {
        await request(app)
          .post(`/api/action/${triggerName}`)
          .set("Content-Type", "application/json")
          .set("Accept", "application/json")
          .expect(notAuthorized);
      }
    });
  });
});

describe("API action", () => {
  it("should set up trigger", async () => {
    const table = await Table.create("triggercounter");
    await Field.create({
      table,
      name: "thing",
      label: "TheThing",
      type: "String",
    });
    await Trigger.create({
      action: "run_js_code",
      when_trigger: "API call",
      name: "mywebhook",
      min_role: 100,
      configuration: {
        code: `
        const table = Table.findOne({ name: "triggercounter" });
        await table.insertRow({ thing: row?.thing || "no body" });
        return {studio: 54}
      `,
      },
    });
    await Trigger.create({
      action: "run_js_code",
      when_trigger: "API call",
      name: "apicallraw",
      min_role: 100,
      configuration: {
        code: `return {studio: 54}`,
        _raw_output: true,
      },
    });
    await Trigger.create({
      action: "run_js_code",
      when_trigger: "API call",
      name: "apicallerror",
      min_role: 100,
      configuration: {
        code: `return {error: "bad"}`,
      },
    });
    await Trigger.create({
      action: "run_js_code",
      when_trigger: "API call",
      name: "apicallundef",
      min_role: 100,
      configuration: {
        code: `return;`,
      },
    });
  });
  it("should POST to trigger", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/action/mywebhook")
      .send({
        thing: "inthebody",
      })
      .set("Content-Type", "application/json")
      .set("Accept", "application/json")
      .expect(
        succeedJsonWithWholeBody(
          (resp) => resp?.data?.studio === 54 && resp.success === true
        )
      );
    const table = Table.findOne({ name: "triggercounter" });
    const counts = await table.getRows({});
    expect(counts.map((c) => c.thing)).toContain("inthebody");
    expect(counts.map((c) => c.thing)).not.toContain("no body");
  });
  it("should POST to raw trigger", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/action/apicallraw")
      .set("Content-Type", "application/json")
      .set("Accept", "application/json")
      .expect(succeedJsonWithWholeBody((resp) => resp?.studio === 54));
  });
  it("should POST to raw trigger", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/action/apicallerror")
      .set("Content-Type", "application/json")
      .set("Accept", "application/json")
      .expect(
        succeedJsonWithWholeBody(
          (resp) => resp?.error === "bad" && resp.success === false
        )
      );
  });
  it("should POST to undefiend trigger", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/action/apicallundef")
      .set("Content-Type", "application/json")
      .set("Accept", "application/json")
      .expect(succeedJsonWithWholeBody((resp) => resp.success === true));
  });
  it("should GET with query to trigger", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/action/mywebhook?thing=inthequery")
      .set("Content-Type", "application/json")
      .set("Accept", "application/json")
      .expect(succeedJsonWithWholeBody((resp) => resp?.data?.studio === 54));
    const table = Table.findOne({ name: "triggercounter" });
    const counts = await table.getRows({});
    expect(counts.map((c) => c.thing)).toContain("inthequery");
    expect(counts.map((c) => c.thing)).not.toContain("no body");
  });
  it("should GET to trigger", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/api/action/mywebhook")
      .set("Content-Type", "application/json")
      .set("Accept", "application/json")
      .expect(succeedJsonWithWholeBody((resp) => resp?.data?.studio === 54));
    const table = Table.findOne({ name: "triggercounter" });
    const counts = await table.getRows({});
    expect(counts.map((c) => c.thing)).toContain("no body");
  });
});

describe("API emit", () => {
  it("emits an event via POST with a session", async () => {
    const app = await getApp({ disableCsrf: true });
    const cookie = await getAdminLoginCookie();
    await request(app)
      .post("/api/emit-event/ReceiveMobileShareData")
      .set("Cookie", cookie)
      .send({ payload: { latitude: 20, longitude: 30 } })
      .expect(succeedJsonWith((success) => success === true));
    await sleep(200);
  });

  it("denies an event without a session", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/emit-event/ReceiveMobileShareData")
      .send({ payload: { latitude: 20, longitude: 30 } })
      .expect(notAuthorized);
  });
});

describe("API emit-event access control", () => {
  let adminCookie;
  beforeAll(async () => {
    adminCookie = await getAdminLoginCookie();
  });

  afterEach(async () => {
    await getState().setConfig("mobile_emit_allowed_events", []);
    await getState().setConfig("mobile_emit_public_events", []);
  });

  // --- authenticated user ---

  it("allows authenticated user to emit ReceiveMobileShareData by default", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/emit-event/ReceiveMobileShareData")
      .set("Cookie", adminCookie)
      .send({ payload: {} })
      .expect(succeedJsonWith((success) => success === true));
  });

  it("blocks authenticated user from emitting other events by default", async () => {
    const app = await getApp({ disableCsrf: true });
    for (const eventName of [
      "AppChange",
      "Login",
      "Error",
      "Startup",
      "UserVerified",
    ]) {
      await request(app)
        .post(`/api/emit-event/${eventName}`)
        .set("Cookie", adminCookie)
        .send({ payload: {} })
        .expect(
          respondJsonWith(
            403,
            (resp) => resp.error === "Event type not allowed"
          )
        );
    }
  });

  it("allows authenticated user to emit event listed in mobile_emit_allowed_events config", async () => {
    await getState().setConfig("mobile_emit_allowed_events", ["AppChange"]);
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/emit-event/AppChange")
      .set("Cookie", adminCookie)
      .send({ payload: {} })
      .expect(succeedJsonWith((success) => success === true));
  });

  it("blocks authenticated user from emitting event not listed in mobile_emit_allowed_events config", async () => {
    await getState().setConfig("mobile_emit_allowed_events", ["AppChange"]);
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/emit-event/Login")
      .set("Cookie", adminCookie)
      .send({ payload: {} })
      .expect(
        respondJsonWith(403, (resp) => resp.error === "Event type not allowed")
      );
  });

  // --- public user (no session at all) ---

  it("blocks public user from emitting any event by default", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/emit-event/ReceiveMobileShareData")
      .send({ payload: {} })
      .expect(notAuthorized);
  });

  it("allows public user to emit event listed in mobile_emit_public_events config", async () => {
    await getState().setConfig("mobile_emit_public_events", [
      "CustomerEnquiry",
    ]);
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/emit-event/CustomerEnquiry")
      .send({ payload: {} })
      .expect(succeedJsonWith((success) => success === true));
  });

  it("blocks public user from emitting event not listed in mobile_emit_public_events config", async () => {
    await getState().setConfig("mobile_emit_public_events", [
      "CustomerEnquiry",
    ]);
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/emit-event/OtherEvent")
      .send({ payload: {} })
      .expect(notAuthorized);
  });
});

describe("test share handler", () => {
  beforeAll(async () => {
    const sharedData = await Table.create("shared_data");
    await Field.create({
      table: sharedData,
      name: "title",
      label: "Title",
      type: "String",
    });
    await Field.create({
      table: sharedData,
      name: "user",
      label: "user",
      type: "String",
    });
    await Trigger.create({
      action: "run_js_code",
      when_trigger: "ReceiveMobileShareData",
      name: "my_receive_share",
      min_role: 100,
      configuration: {
        code: `
        const sharedData = Table.findOne({ name: "shared_data" });
        await sharedData.insertRow({
          title: row.title, user: JSON.stringify(user)
        });`,
      },
    });
  });

  it("shares as admin", async () => {
    const app = await getApp({ disableCsrf: true });
    const loginCookie = await getAdminLoginCookie();
    await request(app)
      .post("/notifications/share-handler")
      .set("Cookie", loginCookie)
      .send({ title: "share_as_admin" })
      .expect(toRedirect("/"));
    await sleep(1000);
    const sharedData = Table.findOne({ name: "shared_data" });
    const rows = await sharedData.getRows({});
    const row = rows.find((r) => {
      if (r.title !== "share_as_admin") return false;
      // the stored user carries the tenant (= db schema); match the rest of
      // the user rather than a fixed tenant name, since tests may run under a
      // per-process schema
      const u = typeof r.user === "string" ? JSON.parse(r.user) : r.user;
      return u && u.email === "admin@foo.com" && u.id === 1 && u.role_id === 1;
    });
    expect(row).toBeDefined();
  });

  it("does not share as public", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/notifications/share-handler")
      .send({ title: "does_not_share_as_public" })
      .expect(toRedirect("/auth/login"));
    await sleep(1000);
    const sharedData = Table.findOne({ name: "shared_data" });
    const rows = await sharedData.getRows({});
    const row = rows.find((r) => r.title === "does_not_share_as_public");
    expect(row).toBeUndefined();
  });
});

describe("API upload-files", () => {
  let adminToken;
  beforeAll(async () => {
    const admin = await User.findOne({ email: "admin@foo.com" });
    adminToken = await admin.getNewAPIToken();
  });

  it("should upload file with bearer token", async () => {
    const app = await getApp({ disableCsrf: true });
    const res = await request(app)
      .post("/api/upload-files")
      .set("Authorization", "Bearer " + adminToken)
      .field("min_role_read", "80")
      .field("folder", "apitests")
      .attach("file", Buffer.from("helloiamasmallfile", "utf-8"), "file.txt")
      .expect(200);
    const body = res.body;
    expect(body.success).toBeDefined();
    expect(body.success.filename).toBe("file.txt");
    // location may have a numeric suffix if file already exists
    expect(body.success.location).toMatch(/^apitests\/file(_\d+)?\.txt$/);
    expect(body.success.url).toBe("/files/serve/" + body.success.location);
    const f = await File.findOne(body.success.location);
    expect(f).toBeDefined();
    expect(f.min_role_read).toBe(80);
    expect(f.user_id).toBe(1);
  });

  it("should not allow public upload", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/upload-files")
      .attach("file", Buffer.from("hellopublic", "utf-8"), "publicupload.txt")
      .expect(notAuthorized);
  });

  it("should reject missing file", async () => {
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/api/upload-files")
      .set("Authorization", "Bearer " + adminToken)
      .field("min_role_read", "80")
      .expect(respondJsonWith(400, (resp) => resp.error === "No file found"));
  });
});

describe("API cross-table sub-select access control", () => {
  it("should not allow probing restricted tables via sub-select query syntax", async () => {
    const app = await getApp({ disableCsrf: true });
    // The patients table has min_role_read=40 (staff).
    // A public user should not be able to learn anything about patients data.
    // The books table is public (min_role_read=100).
    // The sub-select syntax (e.g. ?id.patients->name=Kirk) constructs:
    //   WHERE id IN (SELECT id FROM patients WHERE name ILIKE '%Kirk%')
    // This leaks whether a patient named "Kirk" exists by observing
    // whether any books are returned.
    const patients = Table.findOne({ name: "patients" });
    expect(patients.min_role_read).toBe(40);

    // Query WITH a name that exists in patients ("Kirk Douglas", id=1)
    const resp1 = await request(app)
      .get("/api/books/?id.patients->name=Kirk")
      .expect(200);

    // Query with a name that does NOT exist in patients
    const resp2 = await request(app)
      .get("/api/books/?id.patients->name=ZZZNONEXISTENT")
      .expect(200);

    // If the sub-select is allowed, resp1 returns books (because patient
    // "Kirk Douglas" has id=1 which matches book id=1) while resp2
    // returns nothing. The difference reveals that "Kirk" exists in the
    // restricted patients table.
    //
    // The secure behavior is that both queries return the same results
    // (the sub-select against a restricted table is ignored or blocked),
    // OR the query with the sub-select is rejected entirely.
    const rows1 = resp1.body.success || [];
    const rows2 = resp2.body.success || [];
    expect(rows1.length).toBe(rows2.length);
  });

  it("should not allow probing restricted tables via or parameter with inSelect", async () => {
    const app = await getApp({ disableCsrf: true });
    // The patients table has min_role_read=40 (staff).
    // The books table is public (min_role_read=100).
    //
    // The 'or' query parameter is passed directly through stateFieldsToWhere
    // into the db where-clause without access control checks. An attacker
    // can embed an inSelect subquery in 'or' to probe restricted tables:
    //   ?or[0][id][inSelect][table]=patients&or[0][id][inSelect][field]=favbook
    //    &or[0][id][inSelect][where][name]=Kirk Douglas
    // This generates: WHERE (id IN (SELECT favbook FROM patients WHERE name='Kirk Douglas'))
    // By observing which books are returned, the attacker can determine
    // whether a patient with a given name exists — leaking data from the
    // restricted patients table.
    const patients = Table.findOne({ name: "patients" });
    expect(patients.min_role_read).toBe(40);

    // Kirk Douglas exists in patients with favbook=1 (Herman Melville)
    const resp1 = await request(app)
      .get("/api/books/")
      .query({
        "or[0][id][inSelect][table]": "patients",
        "or[0][id][inSelect][field]": "favbook",
        "or[0][id][inSelect][where][name]": "Kirk Douglas",
      })
      .expect(200);

    // Non-existent patient
    const resp2 = await request(app)
      .get("/api/books/")
      .query({
        "or[0][id][inSelect][table]": "patients",
        "or[0][id][inSelect][field]": "favbook",
        "or[0][id][inSelect][where][name]": "ZZZNONEXISTENT",
      })
      .expect(200);

    // If the or+inSelect bypass works, resp1 returns only book id=1
    // (Kirk Douglas's favbook) while resp2 returns nothing.
    // Secure behavior: both return the same results (all books or error).
    const rows1 = resp1.body.success || [];
    const rows2 = resp2.body.success || [];
    expect(rows1.length).toBe(rows2.length);
  });

  it("should not allow probing restricted tables via field object with inSelect", async () => {
    const app = await getApp({ disableCsrf: true });
    // When a field value is an object, stateFieldsToWhere passes it through
    // directly. An attacker can embed inSelect in a known field name:
    //   ?id[inSelect][table]=patients&id[inSelect][field]=favbook&...
    const patients = Table.findOne({ name: "patients" });
    expect(patients.min_role_read).toBe(40);

    const resp1 = await request(app)
      .get("/api/books/")
      .query({
        "id[inSelect][table]": "patients",
        "id[inSelect][field]": "favbook",
        "id[inSelect][where][name]": "Kirk Douglas",
      })
      .expect(200);

    const resp2 = await request(app)
      .get("/api/books/")
      .query({
        "id[inSelect][table]": "patients",
        "id[inSelect][field]": "favbook",
        "id[inSelect][where][name]": "ZZZNONEXISTENT",
      })
      .expect(200);

    const rows1 = resp1.body.success || [];
    const rows2 = resp2.body.success || [];
    expect(rows1.length).toBe(rows2.length);
  });

  it("should not allow probing restricted tables via _not_ prefix with inSelect", async () => {
    const app = await getApp({ disableCsrf: true });
    // The _not_ prefix passes user values into qstate.not[field].
    // An attacker can embed inSelect to leak data:
    //   ?_not_id[inSelect][table]=patients&_not_id[inSelect][field]=favbook&...
    const patients = Table.findOne({ name: "patients" });
    expect(patients.min_role_read).toBe(40);

    const resp1 = await request(app)
      .get("/api/books/")
      .query({
        "_not_id[inSelect][table]": "patients",
        "_not_id[inSelect][field]": "favbook",
        "_not_id[inSelect][where][name]": "Kirk Douglas",
      })
      .expect(200);

    const resp2 = await request(app)
      .get("/api/books/")
      .query({
        "_not_id[inSelect][table]": "patients",
        "_not_id[inSelect][field]": "favbook",
        "_not_id[inSelect][where][name]": "ZZZNONEXISTENT",
      })
      .expect(200);

    const rows1 = resp1.body.success || [];
    const rows2 = resp2.body.success || [];
    expect(rows1.length).toBe(rows2.length);
  });

  it("should not allow probing restricted tables via _relation_path_ parameter", async () => {
    const app = await getApp({ disableCsrf: true });
    // The _relation_path_ query parameter accepts JSON that specifies a
    // relation path through arbitrary tables. handleRelationPath() constructs
    // an inSelectWithLevels subquery with NO authorization checks.
    //
    // Attack: query the public books table with a _relation_path_ that
    // traverses the restricted patients table (min_role_read=40):
    //   ?_relation_path_={"relation":".books.patients$name","srcId":"Kirk Douglas"}
    // This generates:
    //   WHERE id IN (SELECT id FROM patients WHERE name = 'Kirk Douglas')
    // A public user can determine whether a patient with a given name exists
    // by observing which books are returned.
    const patients = Table.findOne({ name: "patients" });
    expect(patients.min_role_read).toBe(40);

    // srcId matching an existing patient name
    const resp1 = await request(app)
      .get("/api/books/")
      .query({
        _relation_path_: JSON.stringify({
          relation: ".books.patients$name",
          srcId: "Kirk Douglas",
        }),
      })
      .expect(200);

    // srcId with a non-existent patient name
    const resp2 = await request(app)
      .get("/api/books/")
      .query({
        _relation_path_: JSON.stringify({
          relation: ".books.patients$name",
          srcId: "ZZZNONEXISTENT",
        }),
      })
      .expect(200);

    // If the relation_path is allowed without authorization, resp1 returns
    // book id=1 (because patient "Kirk Douglas" has id=1) while resp2
    // returns nothing. The difference reveals that "Kirk Douglas" exists
    // in the restricted patients table.
    //
    // Secure behavior: both queries return the same results (the subquery
    // against the restricted table is blocked or ignored), OR the query
    // is rejected.
    const rows1 = resp1.body.success || [];
    const rows2 = resp2.body.success || [];
    expect(rows1.length).toBe(rows2.length);
  });

  it("should not allow probing restricted tables via dot-prefix relation path", async () => {
    const app = await getApp({ disableCsrf: true });
    // The dot-prefix syntax (e.g. ?.books.patients$name=value) is another
    // way to invoke handleRelationPath, which has no authorization checks.
    // This constructs the same inSelectWithLevels subquery.
    const patients = Table.findOne({ name: "patients" });
    expect(patients.min_role_read).toBe(40);

    const resp1 = await request(app)
      .get("/api/books/")
      .query({ ".books.patients$name": "Kirk Douglas" })
      .expect(200);

    const resp2 = await request(app)
      .get("/api/books/")
      .query({ ".books.patients$name": "ZZZNONEXISTENT" })
      .expect(200);

    const rows1 = resp1.body.success || [];
    const rows2 = resp2.body.success || [];
    expect(rows1.length).toBe(rows2.length);
  });

  it("should not allow probing a restricted parent table via forward-key relation path (ISSUE3)", async () => {
    const app = await getApp({ disableCsrf: true });
    // the forward foreign-key branch of handleRelationPath() checks the
    // requesting user's role against the SOURCE table twice, instead of against
    // the referenced (destination) table on the second check. A public user who
    // can read `books` (min_role_read=100) can therefore traverse the FK
    // `books.publisher` into the admin-only `publisher` table (min_role_read=1)
    // and use the empty-vs-nonempty result set as an oracle to enumerate which
    // publisher primary keys exist.
    const books = Table.findOne({ name: "books" });
    const publisher = Table.findOne({ name: "publisher" });
    expect(books.min_role_read).toBe(100); // publicly readable
    expect(publisher.min_role_read).toBe(1); // admin only

    // Direct access to the restricted table is correctly blocked for the public.
    await request(app).get("/api/publisher/").expect(notAuthorized);

    // Find a publisher id that is actually referenced by a book, so a leaking
    // query would return a non-empty result.
    const referencingBook = await books.getRow({ publisher: { gt: 0 } });
    const existingPublisherId = referencingBook.publisher;
    expect(existingPublisherId).toBeGreaterThan(0);
    const nonExistentPublisherId = 999999;

    // Probe with an existing publisher id vs a non-existent one, unauthenticated.
    const resp1 = await request(app)
      .get("/api/books/")
      .query({
        _relation_path_: JSON.stringify({
          relation: ".books.publisher",
          srcId: `${existingPublisherId}`,
        }),
      })
      .expect(200);
    const resp2 = await request(app)
      .get("/api/books/")
      .query({
        _relation_path_: JSON.stringify({
          relation: ".books.publisher",
          srcId: `${nonExistentPublisherId}`,
        }),
      })
      .expect(200);

    // Secure behavior: the traversal into the admin-only publisher table is
    // blocked/ignored, so the two probes are indistinguishable (both same
    // count). If vulnerable, the existing-id probe leaks the referencing book
    // while the non-existent-id probe returns nothing.
    const rows1 = resp1.body.success || [];
    const rows2 = resp2.body.success || [];
    expect(rows1.length).toBe(rows2.length);
  });

  it("ownership on the destination table must not reopen the relation-path oracle (ISSUE3)", async () => {
    // Guards against a future well-meaning change that allows relation-path
    // traversal when the user *owns* rows in the restricted destination table
    // (e.g. `role_id <= min_role_read || is_owner`). That would let an owner
    // filter by any destination primary key — not just owned rows — because the
    // subquery filters by raw pk and does NOT apply the destination's
    // ownership_formula_where. The security invariant: a user who does not meet
    // the destination table's min_role_read cannot distinguish existing from
    // non-existing destination pks, EVEN IF they own rows in that table.
    const books = Table.findOne({ name: "books" });
    const publisher = Table.findOne({ name: "publisher" });
    expect(publisher.min_role_read).toBe(1); // admin only

    // Find a publisher id that is referenced by a book (so a leaking traversal
    // would return that book).
    const referencingBook = await books.getRow({ publisher: { gt: 0 } });
    const existingPublisherId = referencingBook.publisher;
    const nonExistentPublisherId = 999999;

    // Make user@foo.com (id 3, role 80) an owner of publisher rows.
    const originalFormula = publisher.ownership_formula;
    try {
      await publisher.update({ ownership_formula: "user.id === 3" });
      const reloaded = Table.findOne({ name: "publisher" });
      const somePublisher = await reloaded.getRow({ id: existingPublisherId });
      // Sanity: the user genuinely owns the referenced destination row.
      expect(reloaded.is_owner({ id: 3, role_id: 80 }, somePublisher)).toBe(
        true
      );

      const user = await User.findOne({ email: "user@foo.com" });
      expect(user.role_id).toBe(80); // does NOT meet publisher.min_role_read=1
      const userToken = await user.getNewAPIToken();
      const app = await getApp({ disableCsrf: true });

      const respOwned = await request(app)
        .get("/api/books/")
        .set("Authorization", "Bearer " + userToken)
        .query({
          _relation_path_: JSON.stringify({
            relation: ".books.publisher",
            srcId: `${existingPublisherId}`,
          }),
        })
        .expect(200);
      const respMissing = await request(app)
        .get("/api/books/")
        .set("Authorization", "Bearer " + userToken)
        .query({
          _relation_path_: JSON.stringify({
            relation: ".books.publisher",
            srcId: `${nonExistentPublisherId}`,
          }),
        })
        .expect(200);

      // Even though the user owns publisher rows, probing an existing (owned,
      // referenced) publisher pk must be indistinguishable from probing a
      // missing pk — the role gate blocks the traversal before ownership is
      // ever consulted.
      const ownedRows = respOwned.body.success || [];
      const missingRows = respMissing.body.success || [];
      expect(ownedRows.length).toBe(missingRows.length);
    } finally {
      await publisher.update({ ownership_formula: originalFormula || null });
    }
  });
});

describe("API action expression injection", () => {
  it("must not execute JavaScript from request body keys of a table-less webhook", async () => {
    // isValidJsIdentifier() accepts any string that forms a valid `let`
    // binding tail (e.g. `pwn=<expr>`), not just identifiers. For a table-less
    // "API call" webhook trigger, the field names used to build the generated
    // expression function come straight from the request body keys
    // (Object.keys(row)). A crafted key like `pwn=(()=>{throw ...})()` is joined
    // into a destructuring-default parameter and its default expression EXECUTES
    // during parameter binding. Since an "API call" trigger defaults to
    // min_role=100 (public), this is unauthenticated code injection.
    const marker = "SC_INJECT_MARKER_ISSUE4_" + Date.now();
    const trigger = await Trigger.create({
      name: "issue4_pwnhook",
      when_trigger: "API call",
      action: "webhook",
      min_role: 100, // public / unauthenticated
      configuration: {
        url: "http://127.0.0.1:9/nowhere",
        method: "POST",
        body: "{ok: 1}",
      },
    });
    try {
      const app = await getApp({ disableCsrf: true });
      const craftedKey = `pwn=(()=>{throw new Error(${JSON.stringify(
        marker
      )})})()`;
      const resp = await request(app)
        .post("/api/action/issue4_pwnhook")
        .set("Content-Type", "application/json")
        .send({ [craftedKey]: 1, realfield: 42 });

      // Sanity: the request actually reached the public action (not 404/401).
      expect(resp.body.success).toBe(false);

      // The crafted body key must be treated as inert data. If the injected
      // code ran, its unique marker surfaces as the thrown error message.
      expect(JSON.stringify(resp.body)).not.toContain(marker);
    } finally {
      await trigger.delete();
    }
  });
});

describe("API insert with ownership_formula", () => {
 
  const tableName = "issue1_private_notes";

  const makeTable = async () => {
    const notes = await Table.create(tableName, {
      min_role_write: 1, // admin only by role
      min_role_read: 1,
    });
    await Field.create({ table: notes, name: "author_id", type: "Integer" });
    await Field.create({ table: notes, name: "content", type: "String" });
    // Formula-only ownership: a user owns a row iff its author_id is their id.
    await notes.update({
      ownership_formula: "user.id === author_id",
      ownership_field_id: null,
    });
    return Table.findOne({ name: tableName });
  };

  it("blocks a non-owner (role 80) from forging ownership via POST /api/<table>/", async () => {
    const notes = await makeTable();
    try {
      const user = await User.findOne({ email: "user@foo.com" });
      expect(user.role_id).toBe(80); // greater than min_role_write=1
      const userToken = await user.getNewAPIToken();
      const app = await getApp({ disableCsrf: true });

      // Attack: insert a row attributed to a different user (id 999).
      const resp = await request(app)
        .post(`/api/${tableName}/`)
        .set("Authorization", "Bearer " + userToken)
        .set("Content-Type", "application/json")
        .send({ author_id: 999, content: "injected by attacker" });

      // Must NOT succeed, and no row may persist.
      expect(resp.body.success).toBeUndefined();
      expect(resp.body.error).toBeTruthy();
      expect(await notes.getRow({ content: "injected by attacker" })).toBe(null);

      // Also cannot forge a row attributed to the admin (id 1).
      const resp2 = await request(app)
        .post(`/api/${tableName}/`)
        .set("Authorization", "Bearer " + userToken)
        .set("Content-Type", "application/json")
        .send({ author_id: 1, content: "spam as admin" });
      expect(resp2.body.success).toBeUndefined();
      expect(await notes.getRow({ content: "spam as admin" })).toBe(null);
    } finally {
      await notes.delete();
    }
  });

  it("allows a user to insert a row they actually own via the API", async () => {
    const notes = await makeTable();
    try {
      const user = await User.findOne({ email: "user@foo.com" });
      const userToken = await user.getNewAPIToken();
      const app = await getApp({ disableCsrf: true });

      // author_id === own id -> the user owns the row -> allowed.
      const resp = await request(app)
        .post(`/api/${tableName}/`)
        .set("Authorization", "Bearer " + userToken)
        .set("Content-Type", "application/json")
        .send({ author_id: user.id, content: "mine" });

      expect(resp.body.success).toBeDefined();
      const row = await notes.getRow({ content: "mine" });
      expect(row).not.toBe(null);
      expect(row.author_id).toBe(user.id);
    } finally {
      await notes.delete();
    }
  });
});

describe("API delete with ownership at the min_role_write boundary", () => {
  // attacker role 80 == min_role_write but > min_role_read (40): may only
  // delete rows they own.
  const setup = async (tableName, useFormula) => {
    const tbl = await Table.create(tableName, {
      min_role_read: 40,
      min_role_write: 80,
    });
    await Field.create({ table: tbl, name: "name", type: "String" });
    if (useFormula) {
      await Field.create({ table: tbl, name: "author_id", type: "Integer" });
      await tbl.update({ ownership_formula: "user.id === author_id" });
    } else {
      const ofield = await Field.create({
        table: tbl,
        name: "owner",
        type: "Key to users",
      });
      await tbl.update({ ownership_field_id: ofield.id });
    }
    const t = Table.findOne({ name: tableName });
    const attacker = await User.findOne({ email: "user@foo.com" });
    const victim = await User.findOne({ email: "staff@foo.com" });
    expect(attacker.role_id).toBe(80);
    const ownerKey = useFormula ? "author_id" : "owner";
    const victimId = await t.insertRow({
      name: "victim",
      [ownerKey]: victim.id,
    });
    const ownId = await t.insertRow({ name: "own", [ownerKey]: attacker.id });
    const token = await attacker.getNewAPIToken();
    const app = await getApp({ disableCsrf: true });
    return { t, victimId, ownId, token, app };
  };

  it("POST delete cannot remove another user's row (ownership field)", async () => {
    const { t, victimId, ownId, token, app } = await setup(
      "api_del_boundary_field",
      false
    );
    try {
      await request(app)
        .post(`/api/api_del_boundary_field/delete/${victimId}`)
        .set("Authorization", "Bearer " + token);
      expect((await t.getRow({ id: victimId }))?.name).toBe("victim");

      await request(app)
        .post(`/api/api_del_boundary_field/delete/${ownId}`)
        .set("Authorization", "Bearer " + token)
        .expect(succeedJsonWith((r) => r === true));
      expect(await t.getRow({ id: ownId })).toBe(null);
    } finally {
      await t.delete();
    }
  });

  it("DELETE cannot remove another user's row (ownership formula)", async () => {
    const { t, victimId, ownId, token, app } = await setup(
      "api_del_boundary_formula",
      true
    );
    try {
      await request(app)
        .delete(`/api/api_del_boundary_formula/${victimId}`)
        .set("Authorization", "Bearer " + token);
      expect((await t.getRow({ id: victimId }))?.name).toBe("victim");

      await request(app)
        .delete(`/api/api_del_boundary_formula/${ownId}`)
        .set("Authorization", "Bearer " + token)
        .expect(succeedJsonWith((r) => r === true));
      expect(await t.getRow({ id: ownId })).toBe(null);
    } finally {
      await t.delete();
    }
  });
});

describe("API delete with user group ownership", () => {
  // role 80 may read all rows but is above min_role_write (1), so only rows of
  // the user's own group may be deleted (GHSA-q244-9422-wh27)
  let projects;
  let members;
  let attacker;
  let victim;

  const mkProject = async (member) => {
    const id = await projects.insertRow({ name: "project" });
    // SQLite can reuse the id of a deleted project, drop stale memberships
    await members.deleteRows({ project: id });
    await members.insertRow({ user: member.id, project: id });
    return id;
  };

  beforeAll(async () => {
    const roles = { min_role_read: 80, min_role_write: 1 };
    const ptbl = await Table.create("api_del_projects", roles);
    await Field.create({ table: ptbl, name: "name", type: "String" });
    const mtbl = await Table.create("api_del_members", roles);
    await Field.create({ table: mtbl, name: "user", type: "Key to users" });
    await Field.create({
      table: mtbl,
      name: "project",
      type: "Key to api_del_projects",
      attributes: { on_delete: "Cascade" },
    });
    await ptbl.update({
      ownership_formula:
        "user.api_del_members_by_user.map(g=>g.project).includes(id)",
    });
    projects = Table.findOne({ name: "api_del_projects" });
    members = Table.findOne({ name: "api_del_members" });
    attacker = await User.findOne({ email: "user@foo.com" });
    victim = await User.findOne({ email: "staff@foo.com" });
    expect(attacker.role_id).toBe(80);
  });
  afterAll(async () => {
    if (members) await members.delete();
    if (projects) await projects.delete();
  });

  const routes = {
    "DELETE /api/:table/:id": (app, id) =>
      request(app).delete(`/api/api_del_projects/${id}`),
    "POST /api/:table/delete/:id": (app, id) =>
      request(app).post(`/api/api_del_projects/delete/${id}`),
  };
  for (const [route, send] of Object.entries(routes)) {
    it(`${route} only removes rows of the user's group`, async () => {
      const victimId = await mkProject(victim);
      const ownId = await mkProject(attacker);
      const app = await getApp({ disableCsrf: true });
      // log in last, memberships are loaded into the session user
      const loginCookie = await getUserLoginCookie();
      await send(app, victimId).set("Cookie", loginCookie);
      expect(await projects.getRow({ id: victimId })).toBeTruthy();

      await send(app, ownId)
        .set("Cookie", loginCookie)
        .expect(succeedJsonWith((r) => r === true));
      expect(await projects.getRow({ id: ownId })).toBe(null);
    });

    it(`${route} with an API token only removes rows of the user's group`, async () => {
      const victimId = await mkProject(victim);
      const ownId = await mkProject(attacker);
      const token = await attacker.getNewAPIToken();
      const app = await getApp({ disableCsrf: true });
      await send(app, victimId).set("Authorization", "Bearer " + token);
      expect(await projects.getRow({ id: victimId })).toBeTruthy();

      await send(app, ownId)
        .set("Authorization", "Bearer " + token)
        .expect(succeedJsonWith((r) => r === true));
      expect(await projects.getRow({ id: ownId })).toBe(null);
    });
  }

  it("update with an API token only changes rows of the user's group", async () => {
    const victimId = await mkProject(victim);
    const ownId = await mkProject(attacker);
    const token = await attacker.getNewAPIToken();
    const app = await getApp({ disableCsrf: true });
    const update = (id) =>
      request(app)
        .post(`/api/api_del_projects/${id}`)
        .set("Authorization", "Bearer " + token)
        .send({ name: "changed" });
    await update(victimId).expect(400);
    expect((await projects.getRow({ id: victimId })).name).toBe("project");
    await update(ownId).expect(200);
    expect((await projects.getRow({ id: ownId })).name).toBe("changed");
  });
});

describe("API CSRF protection", () => {
  let adminToken;

  beforeAll(async () => {
    const admin = await User.findOne({ email: "admin@foo.com" });
    adminToken = await admin.getNewAPIToken();
    await Trigger.create({
      action: "run_js_code",
      when_trigger: "API call",
      name: "apicallpublic1",
      min_role: 100,
      configuration: {
        code: `return {foo: "bar"}`,
      },
    });
  });

  it("should reject POST with session cookie but no CSRF token", async () => {
    const app = await getApp({ disableCsrf: false });
    const loginCookie = await getAdminLoginCookie();
    await request(app)
      .post("/api/books/")
      .set("Cookie", loginCookie)
      .send({ author: "CSRF Test", pages: 1 })
      .set("Content-Type", "application/json")
      .expect(302);
  });

  it("should allow POST with bearer token and no CSRF token", async () => {
    const app = await getApp({ disableCsrf: false });
    await request(app)
      .post("/api/books/")
      .set("Authorization", "Bearer " + adminToken)
      .send({ author: "Bearer No CSRF", pages: 2 })
      .set("Content-Type", "application/json")
      .set("Accept", "application/json")
      .expect(succeedJsonWith((resp) => resp && typeof resp === "number"));
  });

  it("should allow POST to public api with no bearer token and no CSRF token", async () => {
    const app = await getApp({ disableCsrf: false });
    await request(app)
      .post("/api/action/apicallpublic1")
      .send({})
      .set("Content-Type", "application/json")
      .set("Accept", "application/json")
      .expect(200)
      .expect(
        succeedJsonWithWholeBody(
          (resp) => resp?.data?.foo === "bar" && resp.success === true
        )
      );
  });

  it("should not bypass CSRF by appending a fake ?jwt= query parameter", async () => {
    const app = await getApp({ disableCsrf: false });
    const loginCookie = await getAdminLoginCookie();

    await request(app)
      .post("/api/books/?jwt=fakejwt")
      .send({ author: "CSRF Bypass Attempt", pages: 4 })
      .set("Cookie", loginCookie)
      .set("Content-Type", "application/json")
      .expect(302);
  });
});

describe("API viewQuery restricted where operators", () => {
  // /api/viewQuery passes JSON args straight into viewtemplate queries, so a
  // caller could smuggle in where operators that reference other tables
  // (inSelect) or carry unescaped SQL fragments (_fts objects). authorshow is
  // a public Show view on books, so these requests are unauthenticated.
  const runManyQuery = async (args) => {
    const app = await getApp({ disableCsrf: true });
    return await request(app)
      .post("/api/viewQuery/authorshow/runManyQuery")
      .set("Content-Type", "application/json")
      .send({ args });
  };
  const crossTable = {
    inSelect: { table: "users", field: "id", where: { role_id: 1 } },
  };

  it("rejects inSelect in the where argument", async () => {
    const resp = await runManyQuery([{}, { where: { id: crossTable } }]);
    expect(resp.status).toBe(400);
    expect(resp.body.success).toBeUndefined();
  });
  it("rejects inSelect in the state argument", async () => {
    const resp = await runManyQuery([{ id: crossTable }, {}]);
    expect(resp.status).toBe(400);
    expect(resp.body.success).toBeUndefined();
  });
  it("rejects inSelectWithLevels nested in or", async () => {
    const resp = await runManyQuery([
      {},
      {
        where: {
          or: [{ id: 1 }, { id: { inSelectWithLevels: { joinLevels: [] } } }],
        },
      },
    ]);
    expect(resp.status).toBe(400);
  });
  it("rejects _fts given as an object", async () => {
    const resp = await runManyQuery([
      {},
      { where: { _fts: { searchTerm: "a", language: "english", fields: [] } } },
    ]);
    expect(resp.status).toBe(400);
  });
  it("still runs ordinary remote queries", async () => {
    const books = Table.findOne({ name: "books" });
    const allIds = (await books.getRows({}, { orderBy: "id" })).map(
      (r) => r.id
    );
    const ids = (resp) => resp.body.success.map((r) => r.id).sort();
    const resp = await runManyQuery([{}, {}]);
    expect(resp.status).toBe(200);
    expect(ids(resp)).toEqual(allIds);
    const resp1 = await runManyQuery([
      {},
      { where: { id: { not: { in: [1] } } } },
    ]);
    expect(resp1.status).toBe(200);
    expect(ids(resp1)).toEqual(allIds.filter((id) => id !== 1));
    const resp2 = await runManyQuery([{ _fts: "Tolstoy" }, {}]);
    expect(resp2.status).toBe(200);
    expect(resp2.body.success.map((r) => r.author)).toEqual(["Leo Tolstoy"]);
  });
});

describe("API mobile-app build-bundle job_id path traversal", () => {
  let adminToken;
  // jobs dir is <tmpdir>/sc-mobile-build-jobs/<tenant>, so ../../ lands in tmpdir
  const probeName = `sc-traversal-probe-${Date.now()}`;
  const probeBase = path.join(tmpdir(), probeName);
  const traversalId = `../../${probeName}`;
  beforeAll(async () => {
    const admin = await User.findOne({ email: "admin@foo.com" });
    adminToken = await admin.getNewAPIToken();
    fsSync.writeFileSync(`${probeBase}.error.txt`, "outside-secret");
    fsSync.writeFileSync(`${probeBase}.zip`, "outside-zip");
  });
  afterAll(() => {
    fsSync.rmSync(`${probeBase}.error.txt`, { force: true });
    fsSync.rmSync(`${probeBase}.zip`, { force: true });
  });

  it("status does not read files outside the jobs dir", async () => {
    const app = await getApp({ disableCsrf: true });
    const res = await request(app)
      .get("/api/mobile-app/build-bundle/status")
      .query({ job_id: traversalId })
      .set("Authorization", "Bearer " + adminToken);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain("outside-secret");
    expect(res.body.status).not.toBe("done");
  });

  it("result does not stream or delete files outside the jobs dir", async () => {
    const app = await getApp({ disableCsrf: true });
    const res = await request(app)
      .get("/api/mobile-app/build-bundle/result")
      .query({ job_id: traversalId })
      .set("Authorization", "Bearer " + adminToken);
    expect(res.status).toBe(400);
    expect(res.text || "").not.toContain("outside-zip");
    await sleep(200);
    expect(fsSync.existsSync(`${probeBase}.zip`)).toBe(true);
    expect(fsSync.existsSync(`${probeBase}.error.txt`)).toBe(true);
  });
});
