import { request } from "../auth/testhelp.js";
import getApp from "../app.js";
import {
  getAdminLoginCookie,
  getStaffLoginCookie,
  resetToFixtures,
} from "../auth/testhelp.js";
import db from "@saltcorn/data/db";
import { getState } from "@saltcorn/data/db/state";
import Table from "@saltcorn/data/models/table";
import View from "@saltcorn/data/models/view";
import Page from "@saltcorn/data/models/page";
import Trigger from "@saltcorn/data/models/trigger";
import User from "@saltcorn/data/models/user";
import Plugin from "@saltcorn/data/models/plugin";
import Tag from "@saltcorn/data/models/tag";
import TagEntry from "@saltcorn/data/models/tag_entry";

jest.setTimeout(30000);

const STAFF_ROLE = 40;
const allCfgs = ["tables", "views", "pages", "triggers", "users"].map(
  (s) => `min_role_edit_${s}`
);

// staff gets exactly these permissions, everything else is admin only
const delegateToStaff = async (...types) => {
  for (const cfg of allCfgs)
    await getState().setConfig(
      cfg,
      types.includes(cfg.replace("min_role_edit_", "")) ? STAFF_ROLE : 1
    );
};

const post = async (path, cookie, body) => {
  const app = await getApp({ disableCsrf: true });
  const res = await request(app)
    .post(path)
    .set("Cookie", cookie)
    .set("Content-Type", "application/json")
    .send(JSON.stringify(body));
  return { status: res.status, body: JSON.parse(res.text) };
};

const get = async (path, cookie) => {
  const app = await getApp({ disableCsrf: true });
  const res = await request(app).get(path).set("Cookie", cookie);
  return { status: res.status, body: JSON.parse(res.text) };
};

const mkUser = (email, role_id) =>
  User.create({ email, password: "fw78fgfw$Efgy", role_id });

const bulkDelete = (cookie, items) =>
  post("/entities/bulk-delete", cookie, { items });

const mkView = (name, table) =>
  View.create({
    name,
    table_id: table.id,
    viewtemplate: "List",
    configuration: { columns: [], layout: { besides: [] } },
    min_role: 1,
  });

const mkPage = (name) =>
  Page.create({
    name,
    title: name,
    description: "",
    min_role: 1,
    layout: { type: "blank", contents: "x" },
    fixed_states: {},
  });

const mkTrigger = (name, table) =>
  Trigger.create({
    name,
    action: "run_js_code",
    when_trigger: table ? "Insert" : "Never",
    table_id: table?.id,
    configuration: { code: "const s = 'trigger-secret';" },
  });

let table, page, trigger, plugin;

beforeAll(async () => {
  await resetToFixtures();
  table = await Table.create("bulk_secrets", {
    min_role_read: 1,
    min_role_write: 1,
  });
  page = await mkPage("bulk_page");
  trigger = await mkTrigger("bulk_trigger");
  plugin = new Plugin({
    name: "bulk_module",
    source: "local", // must not be looked up in the npm registry
    location: "/nonexistent/bulk_module",
    configuration: { api_key: "module-secret" },
    deploy_private_key: "deploy-secret",
  });
  await plugin.upsert();
  plugin = await Plugin.findOne({ name: "bulk_module" });
});
afterAll(db.close);

describe("entities with only edit views permission", () => {
  let cookie;
  beforeAll(async () => {
    await delegateToStaff("views");
    cookie = await getStaffLoginCookie();
  });

  it("cannot bulk delete other entity types", async () => {
    // new users, as foreign keys prevent deletion of the fixture users
    const admin = await mkUser("bulkadmin1@foo.com", 1);
    const user = await mkUser("bulkuser1@foo.com", 80);
    const items = [
      { type: "table", id: table.id, key: "t" },
      { type: "page", id: page.id, key: "p" },
      { type: "trigger", id: trigger.id, key: "tr" },
      { type: "module", name: "bulk_module", key: "m" },
      { type: "user", id: admin.id, key: "a" },
      { type: "user", id: user.id, key: "u" },
    ];
    const { status, body } = await bulkDelete(cookie, items);
    expect(status).toBe(207);
    expect(body.ok).toBe(false);
    expect(body.deletedKeys).toEqual([]);
    expect(body.errors.length).toBe(items.length);
    for (const e of body.errors) expect(e.message).toBe("Not authorized");

    expect((await db.select("_sc_tables", { id: table.id })).length).toBe(1);
    expect((await db.select("_sc_pages", { id: page.id })).length).toBe(1);
    expect((await db.select("_sc_triggers", { id: trigger.id })).length).toBe(
      1
    );
    expect(!!(await Plugin.findOne({ name: "bulk_module" }))).toBe(true);
    expect(!!(await User.findOne({ id: admin.id }))).toBe(true);
    expect(!!(await User.findOne({ id: user.id }))).toBe(true);
  });

  it("can bulk delete views", async () => {
    const view = await mkView("bulk_view1", table);
    const { status, body } = await bulkDelete(cookie, [
      { type: "view", id: view.id, key: "v" },
      { type: "table", id: table.id, key: "t" },
    ]);
    expect(status).toBe(207);
    expect(body.deletedKeys).toEqual(["v"]);
    expect((await db.select("_sc_views", { id: view.id })).length).toBe(0);
    expect((await db.select("_sc_tables", { id: table.id })).length).toBe(1);
  });

  it("cannot set role on tables and pages", async () => {
    const { status, body } = await post("/entities/bulk-set-role", cookie, {
      role_id: 100,
      mode: "read",
      items: [
        { type: "table", id: table.id, key: "t" },
        { type: "table", name: "bulk_secrets", key: "tn" },
        { type: "page", id: page.id, key: "p" },
      ],
    });
    expect(status).toBe(207);
    expect(body.updatedKeys).toEqual([]);
    expect(
      (await db.selectOne("_sc_tables", { id: table.id })).min_role_read
    ).toBe(1);
    expect((await db.selectOne("_sc_pages", { id: page.id })).min_role).toBe(1);
  });

  it("cannot download packs of other entity types", async () => {
    for (const item of [
      { type: "module", id: plugin.id, name: "bulk_module" },
      { type: "trigger", id: trigger.id },
      { type: "table", id: table.id },
      { type: "page", id: page.id },
    ]) {
      const { status, body } = await post("/entities/download-pack", cookie, {
        items: [item],
      });
      expect(status).toBe(403);
      expect(body).toEqual({ error: "Not authorized" });
    }
  });

  it("can download view packs", async () => {
    const view = View.findOne({ name: "authorlist" });
    const { status, body } = await post("/entities/download-pack", cookie, {
      items: [{ type: "view", id: view.id }],
    });
    expect(status).toBe(200);
    expect(body.packs[0].content.views[0].name).toBe("authorlist");
  });

  it("cannot tag other entity types", async () => {
    const tag = await Tag.create({ name: "bulk_tag" });
    for (const type of ["table", "tables"]) {
      const { status } = await post("/entities/bulk-apply-tag", cookie, {
        tag_id: tag.id,
        items: [{ type, id: table.id }],
      });
      expect(status).toBe(403);
    }
    expect((await TagEntry.find({ tag_id: tag.id })).length).toBe(0);
    const view = View.findOne({ name: "authorlist" });
    const { status } = await post("/entities/bulk-apply-tag", cookie, {
      tag_id: tag.id,
      items: [{ type: "view", id: view.id }],
    });
    expect(status).toBe(200);
    expect((await TagEntry.find({ tag_id: tag.id })).length).toBe(1);
  });

  it("does not list users or index other definitions", async () => {
    const ext = await get("/entities/extended", cookie);
    expect(ext.status).toBe(200);
    expect(ext.body.entities.filter((e) => e.type === "user")).toEqual([]);
    const index = await get("/entities/deep-search-index", cookie);
    expect(index.status).toBe(200);
    const keys = Object.keys(index.body);
    expect(keys.length > 0).toBe(true);
    expect(keys.filter((k) => !k.startsWith("view:"))).toEqual([]);
  });
});

describe("entities with edit views and edit users permission", () => {
  it("cannot delete admins or self, can delete lower roles", async () => {
    await delegateToStaff("views", "users");
    const cookie = await getStaffLoginCookie();
    const admin = await mkUser("bulkadmin2@foo.com", 1);
    const staff = await User.findOne({ email: "staff@foo.com" });
    const other = await mkUser("bulkuser2@foo.com", 80);
    const { status, body } = await bulkDelete(cookie, [
      { type: "user", id: admin.id, key: "admin" },
      { type: "user", id: staff.id, key: "staff" },
      { type: "user", id: other.id, key: "other" },
    ]);
    expect(status).toBe(207);
    expect(body.deletedKeys).toEqual(["other"]);
    expect(body.errors.map((e) => e.message)).toEqual([
      "Not authorized",
      "Cannot delete your own account",
    ]);
    expect(!!(await User.findOne({ id: admin.id }))).toBe(true);
    expect(!!(await User.findOne({ id: staff.id }))).toBe(true);
  });
});

describe("entities with only edit pages permission", () => {
  it("cannot open up tables with bulk-set-role", async () => {
    await delegateToStaff("pages");
    const cookie = await getStaffLoginCookie();
    for (const mode of ["read", "write"]) {
      const { body } = await post("/entities/bulk-set-role", cookie, {
        role_id: 100,
        mode,
        items: [{ type: "table", id: table.id, key: "t" }],
      });
      expect(body.updatedKeys).toEqual([]);
    }
    const row = await db.selectOne("_sc_tables", { id: table.id });
    expect(row.min_role_read).toBe(1);
    expect(row.min_role_write).toBe(1);
    const { status, body } = await post("/entities/bulk-set-role", cookie, {
      role_id: 80,
      mode: "read",
      items: [{ type: "page", id: page.id, key: "p" }],
    });
    expect(status).toBe(200);
    expect(body.updatedKeys).toEqual(["p"]);
  });
});

describe("entities as admin", () => {
  let cookie;
  beforeAll(async () => {
    cookie = await getAdminLoginCookie();
  });

  it("cannot empty the users table", async () => {
    const admin = await User.findOne({ email: "admin@foo.com" });
    const { body } = await bulkDelete(cookie, [
      { type: "user", id: admin.id, key: "admin" },
    ]);
    expect(body.deletedKeys).toEqual([]);
    expect(body.errors[0].message).toBe("Cannot delete your own account");
    expect(await User.nonEmpty()).toBe(true);
  });

  it("cannot delete users table or tables in use", async () => {
    const users = Table.findOne({ name: "users" });
    const view = await mkView("bulk_view2", table);
    const res1 = await bulkDelete(cookie, [
      { type: "table", id: users.id, key: "users" },
      { type: "table", id: table.id, key: "t" },
    ]);
    expect(res1.body.deletedKeys).toEqual([]);
    expect(res1.body.errors[0].message).toBe("Cannot delete users table");
    expect(res1.body.errors[1].message).toContain("has views");
    await view.delete();
    const trig = await mkTrigger("bulk_trigger2", table);
    const res2 = await bulkDelete(cookie, [
      { type: "table", id: table.id, key: "t" },
    ]);
    expect(res2.body.errors[0].message).toContain("has triggers");
    await trig.delete();
  });

  it("can delete a table together with its views and triggers", async () => {
    const view = await mkView("bulk_view3", table);
    const trig = await mkTrigger("bulk_trigger3", table);
    const { status, body } = await bulkDelete(cookie, [
      { type: "module", name: "bulk_module", key: "m" },
      { type: "table", id: table.id, key: "t" },
      { type: "view", id: view.id, key: "v" },
      { type: "trigger", id: trig.id, key: "tr" },
      { type: "page", id: page.id, key: "p" },
    ]);
    expect(body.errors).toEqual([]);
    expect(status).toBe(200);
    expect([...body.deletedKeys].sort()).toEqual(["m", "p", "t", "tr", "v"]);
    expect((await db.select("_sc_tables", { id: table.id })).length).toBe(0);
  });
});
