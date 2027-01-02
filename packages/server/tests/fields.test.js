import { request as request } from "../auth/testhelp.js";
import getApp from "../app.js";
import Field from "@saltcorn/data/models/field";
import Table from "@saltcorn/data/models/table";
import View from "@saltcorn/data/models/view";
import User from "@saltcorn/data/models/user";

import {
  getStaffLoginCookie,
  getAdminLoginCookie,
  getUserLoginCookie,
  itShouldRedirectUnauthToLogin,
  toInclude,
  toBeTrue,
  toNotInclude,
  toRedirect,
  resetToFixtures,
  respondJsonWith,
} from "../auth/testhelp.js";
import db from "@saltcorn/data/db";

afterAll(db.close);

beforeAll(async () => {
  await resetToFixtures();
});

describe("Field Endpoints", () => {
  itShouldRedirectUnauthToLogin("/field/2");

  it("should show existing", async () => {
    const loginCookie = await getAdminLoginCookie();
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/field/2")
      .set("Cookie", loginCookie)
      .expect(toInclude("Label"));
  });

  it("should new form", async () => {
    const loginCookie = await getAdminLoginCookie();
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get("/field/new/2")
      .set("Cookie", loginCookie)
      .expect(toInclude("Label"));
  });

  it("should post new int field", async () => {
    const loginCookie = await getAdminLoginCookie();
    const table = Table.findOne({ name: "books" });

    const ctx = encodeURIComponent(JSON.stringify({ table_id: table.id }));
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/field/")
      .send("stepName=Basic properties")
      .send("name=AgeRating")
      .send("label=AgeRating")
      .send("type=Integer")
      .send("contextEnc=" + ctx)
      .set("Cookie", loginCookie)
      .expect(200);
  });

  it("should post new int field with attributes", async () => {
    const loginCookie = await getAdminLoginCookie();
    const table = Table.findOne({ name: "books" });

    const ctx = encodeURIComponent(
      JSON.stringify({
        table_id: table.id,
        name: "AgeRating",
        label: "AgeRating",
        type: "Integer",
        required: false,
      })
    );

    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/field/")
      .send("stepName=Attributes")
      .send("contextEnc=" + ctx)
      .send("min=0")
      .send("max=410")
      .set("Cookie", loginCookie)
      .expect(toRedirect("/table/2"));
  });
  it("should delete new field", async () => {
    const loginCookie = await getAdminLoginCookie();
    const fld = await Field.findOne({ name: "AgeRating" });
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post(`/field/delete/${fld.id}`)
      .set("Cookie", loginCookie)
      .expect(toRedirect("/table/2"));
  });
  it("should post new string field", async () => {
    const loginCookie = await getAdminLoginCookie();
    const ctx = encodeURIComponent(JSON.stringify({ table_id: 2 }));

    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/field/")
      .send("stepName=Basic properties")
      .send("name=Editor")
      .send("label=Editor")
      .send("type=String")
      .send("contextEnc=" + ctx)
      .set("Cookie", loginCookie)
      .expect(toInclude("options"));
  });

  it("should post new fkey field", async () => {
    const loginCookie = await getAdminLoginCookie();
    const ctx = encodeURIComponent(JSON.stringify({ table_id: 3 }));
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/field/")
      .send("stepName=Basic properties")
      .send("name=wrote")
      .send("label=wrote")
      .send("type=Key+to+books")
      .send("contextEnc=" + ctx)
      .set("Cookie", loginCookie)
      .expect(toInclude("pages"));
  });

  it("should post new nonrequired fkey field with summary", async () => {
    const loginCookie = await getAdminLoginCookie();
    const ctx = encodeURIComponent(
      JSON.stringify({
        table_id: 2,
        name: "cowrote",
        label: "cowrote",
        type: "Key to books",
        required: false,
      })
    );

    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/field/")
      .send("stepName=Summary")
      .send("contextEnc=" + ctx)
      .send("summary_field=pages")
      .send("on_delete=Fail")
      .set("Cookie", loginCookie)
      .expect(toRedirect("/table/2"));
  });

  it("should post new required fkey field with summary", async () => {
    const loginCookie = await getAdminLoginCookie();
    const ctx = encodeURIComponent(
      JSON.stringify({
        table_id: 2,
        name: "wrote",
        label: "Wrote",
        type: "Key to books",
        summary_field: "pages",
        required: true,
      })
    );

    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/field/")
      .send("stepName=Default")
      .send("contextEnc=" + ctx)
      .send("summary_field=pages")
      .send("default=1")
      .set("Cookie", loginCookie)
      .expect(toRedirect("/table/2"));
  });

  it("should post new required string field", async () => {
    const loginCookie = await getAdminLoginCookie();
    const ctx = encodeURIComponent(
      JSON.stringify({
        table_id: 2,
        name: "zowrote",
        label: "ZoWrote",
        type: "String",
        required: true,
      })
    );

    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/field/")
      .send("stepName=Default")
      .send("contextEnc=" + ctx)
      .send("default=foo")
      .set("Cookie", loginCookie)
      .expect(toRedirect("/table/2"));
  });
  it("should post new required int field", async () => {
    const loginCookie = await getAdminLoginCookie();
    const ctx = encodeURIComponent(
      JSON.stringify({
        table_id: 2,
        name: "weight",
        label: "weight",
        type: "Integer",
        required: true,
      })
    );

    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/field/")
      .send("stepName=Default")
      .send("contextEnc=" + ctx)
      .send("default=56")
      .set("Cookie", loginCookie)
      .expect(toRedirect("/table/2"));
  });

  it("should show field in table", async () => {
    const loginCookie = await getAdminLoginCookie();

    const app = await getApp({ disableCsrf: true });
    await request(app)
      .get(`/table/2`)
      .set("Cookie", loginCookie)
      .expect(toInclude("wrote"))
      .expect(toInclude("ZoWrote"))
      .expect(toInclude("weight"))
      .expect(toNotInclude("[object"));
  });

  it("should post new calculated int field", async () => {
    const loginCookie = await getAdminLoginCookie();
    const table = Table.findOne({ name: "books" });

    const ctx = encodeURIComponent(JSON.stringify({ table_id: table.id }));
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/field/")
      .send("stepName=Basic properties")
      .send("label=PagesPlus10")
      .send("type=Integer")
      .send("calculated=on")
      .send("contextEnc=" + ctx)
      .set("Cookie", loginCookie)
      .expect(200)
      .expect(toInclude("Examples:"));
    const ctx1 = encodeURIComponent(
      JSON.stringify({
        table_id: table.id,
        type: "Integer",
        label: "PagesPlus10",
        calculated: true,
      })
    );

    await request(app)
      .post("/field/")
      .send("stepName=Expression")
      .send("expression=" + encodeURIComponent("pages+10"))
      .send("contextEnc=" + ctx1)
      .set("Cookie", loginCookie)
      .expect(toRedirect("/table/2"));
    const table1 = Table.findOne({ name: "books" });

    const row = await table1.getRow({ id: 1 });
    expect(row.pagesplus10).toBe(977);
  });
  it("should post new calculated string field", async () => {
    const loginCookie = await getAdminLoginCookie();
    const table = Table.findOne({ name: "books" });

    const ctx = encodeURIComponent(JSON.stringify({ table_id: table.id }));
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/field/")
      .send("stepName=Basic properties")
      .send("name=AgeRating")
      .send("label=AgeRating")
      .send("type=String")
      .send("calculated=on")
      .send("contextEnc=" + ctx)
      .set("Cookie", loginCookie)
      .expect(200)
      .expect(toInclude("Examples:"));
  });
  it("should post new calculated float field", async () => {
    const loginCookie = await getAdminLoginCookie();
    const table = Table.findOne({ name: "books" });

    const ctx = encodeURIComponent(JSON.stringify({ table_id: table.id }));
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/field/")
      .send("stepName=Basic properties")
      .send("name=AgeRating")
      .send("label=AgeRating")
      .send("type=Float")
      .send("calculated=on")
      .send("contextEnc=" + ctx)
      .set("Cookie", loginCookie)
      .expect(200)
      .expect(toInclude("Examples:"));
  });
  it("should post new calculated boolean field", async () => {
    const loginCookie = await getAdminLoginCookie();
    const table = Table.findOne({ name: "books" });

    const ctx = encodeURIComponent(JSON.stringify({ table_id: table.id }));
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/field/")
      .send("stepName=Basic properties")
      .send("name=AgeRating")
      .send("label=AgeRating")
      .send("type=Bool")
      .send("calculated=on")
      .send("contextEnc=" + ctx)
      .set("Cookie", loginCookie)
      .expect(200)
      .expect(toInclude("Examples:"));
  });
  it("should test expression", async () => {
    const loginCookie = await getAdminLoginCookie();
    const table = Table.findOne({ name: "books" });

    const ctx = encodeURIComponent(JSON.stringify({ table_id: table.id }));
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/field/test-formula")
      .send({
        formula: "1+1",
        tablename: "books",
        stored: false,
      })
      .set("Cookie", loginCookie)
      .expect(toInclude(" is: <pre>2</pre>"));
  });
  it("should test stored expression", async () => {
    const loginCookie = await getAdminLoginCookie();
    const table = Table.findOne({ name: "books" });

    const ctx = encodeURIComponent(JSON.stringify({ table_id: table.id }));
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/field/test-formula")
      .send({
        formula: "1+1",
        tablename: "books",
        stored: true,
      })
      .set("Cookie", loginCookie)
      .expect(toInclude(" is: <pre>2</pre>"));
  });
  it("should show on stored expression with joinfield", async () => {
    const loginCookie = await getAdminLoginCookie();
    const table = Table.findOne({ name: "books" });

    const ctx = encodeURIComponent(JSON.stringify({ table_id: table.id }));
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/field/test-formula")
      .send({
        formula: "publisher.name",
        tablename: "books",
        stored: true,
      })
      .set("Cookie", loginCookie)
      .expect(toInclude(" is: <pre>"));
  });
  it("should show on stored expression with half-hjoinfield", async () => {
    const loginCookie = await getAdminLoginCookie();
    const table = Table.findOne({ name: "books" });

    const ctx = encodeURIComponent(JSON.stringify({ table_id: table.id }));
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/field/test-formula")
      .send({
        formula: "publisherⱵname",
        tablename: "books",
        stored: true,
      })
      .set("Cookie", loginCookie)
      .expect(toInclude(" is: <pre>"));
  });
  it("should fail on non-stored expression with joinfield", async () => {
    const loginCookie = await getAdminLoginCookie();
    const table = Table.findOne({ name: "books" });

    const ctx = encodeURIComponent(JSON.stringify({ table_id: table.id }));
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/field/test-formula")
      .send({
        formula: "publisher.name",
        tablename: "books",
        stored: false,
      })
      .set("Cookie", loginCookie)
      .expect(400);
  });
  it("should show calculated", async () => {
    const loginCookie = await getAdminLoginCookie();
    const table = Table.findOne({ name: "books" });
    await Field.create({
      table,
      label: "pagesp1",
      type: "Integer",
      calculated: true,
      expression: "pages+1",
    });
    const app = await getApp({ disableCsrf: true });

    await request(app)
      .post("/field/show-calculated/books/pagesp1/show")
      .set("Cookie", loginCookie)
      .send({
        id: 1,
      })
      .expect(toBeTrue((r) => +r.text > 500 && +r.text < 1500));
  });
  it("should show calculated field with single joinfield", async () => {
    const loginCookie = await getAdminLoginCookie();
    const table = Table.findOne({ name: "patients" });
    await Field.create({
      table,
      label: "pagesp1",
      type: "Integer",
      calculated: true,
      stored: true,
      expression: "favbook.pages+1",
    });
    const app = await getApp({ disableCsrf: true });

    await request(app)
      .post("/field/show-calculated/patients/pagesp1/show")
      .set("Cookie", loginCookie)
      .send({
        id: 1,
      })
      .expect(toBeTrue((r) => +r.text > 2));
  });
  it("should show calculated field with two single joinfields", async () => {
    const loginCookie = await getAdminLoginCookie();
    const table = Table.findOne({ name: "patients" });
    await Field.create({
      table,
      label: "pagesp12",
      type: "Integer",
      calculated: true,
      stored: true,
      expression: "favbook.pages+1+favbook.id",
    });
    const app = await getApp({ disableCsrf: true });

    await request(app)
      .post("/field/show-calculated/patients/pagesp12/show")
      .set("Cookie", loginCookie)
      .send({
        id: 1,
      })
      .expect(toBeTrue((r) => +r.text > 2));
  });
  it("should show calculated field with double joinfield", async () => {
    const loginCookie = await getAdminLoginCookie();
    const table = Table.findOne({ name: "readings" });
    await Field.create({
      table,
      label: "pagesp1",
      type: "Integer",
      calculated: true,
      stored: true,
      expression: "patient_id.favbook.pages+1",
    });
    const app = await getApp({ disableCsrf: true });

    await request(app)
      .post("/field/show-calculated/readings/pagesp1/show")
      .set("Cookie", loginCookie)
      .send({
        id: 1,
      })
      .expect(toBeTrue((r) => +r.text > 2));
  });
  it("should show-calculated on join field value", async () => {
    const loginCookie = await getAdminLoginCookie();

    const app = await getApp({ disableCsrf: true });

    await request(app)
      .post("/field/show-calculated/books/publisher.name/as_text")
      .set("Cookie", loginCookie)
      .send({
        publisher: 1,
      })
      .expect(toBeTrue((r) => r.text === "AK Press"));
  });
  it("should show-calculated on join field value", async () => {
    const loginCookie = await getAdminLoginCookie();

    const app = await getApp({ disableCsrf: true });

    await request(app)
      .post("/field/show-calculated/books/publisher.name/code")
      .set("Cookie", loginCookie)
      .send({
        publisher: 1,
      })
      .expect(toBeTrue((r) => r.text === "<pre><code>AK Press</code></pre>"));
  });
  it("should show-calculated on join field value", async () => {
    const loginCookie = await getAdminLoginCookie();

    const app = await getApp({ disableCsrf: true });

    await request(app)
      .post("/field/show-calculated/books/publisher.name/code")
      .set("Cookie", loginCookie)
      .send({
        publisher: 1,
      })
      .expect(toBeTrue((r) => r.text === "<pre><code>AK Press</code></pre>"));
  });
  it("should show-calculated on join field value", async () => {
    const loginCookie = await getAdminLoginCookie();

    const app = await getApp({ disableCsrf: true });

    await request(app)
      .post(
        "/field/show-calculated/books/publisher.name/show_with_html?code=pub%3A%7B%7Bit.toLowerCase()%7D%7D"
      )
      .set("Cookie", loginCookie)
      .send({
        publisher: 1,
      })
      .expect(toBeTrue((r) => r.text === "pub:ak press"));
  });
  it("should show-calculated on double-join field value", async () => {
    const loginCookie = await getAdminLoginCookie();

    const app = await getApp({ disableCsrf: true });

    await request(app)
      .post("/field/show-calculated/patients/favbook.publisher.name/as_text")
      .set("Cookie", loginCookie)
      .send({
        favbook: 2,
      })
      .expect(toBeTrue((r) => r.text === "AK Press"));
  });
  it("should not show unauth show-calculated on double-join field value", async () => {
    const app = await getApp({ disableCsrf: true });

    await request(app)
      .post("/field/show-calculated/patients/favbook.publisher.name/as_text")

      .send({
        favbook: 2,
      })
      .expect(401);
  });
  it("should preview field", async () => {
    const loginCookie = await getAdminLoginCookie();

    const app = await getApp({ disableCsrf: true });

    await request(app)
      .post("/field/preview/books/author/code")
      .set("Cookie", loginCookie)
      .send({})
      .expect(
        toBeTrue((r) =>
          r.text.includes("<pre><code>Herman Melville</code></pre>")
        )
      );
  });
  it("should preview joinfield", async () => {
    const loginCookie = await getAdminLoginCookie();

    const app = await getApp({ disableCsrf: true });

    await request(app)
      .post("/field/preview/books/publisher.name/code")
      .set("Cookie", loginCookie)
      .send({})
      .expect(
        toBeTrue((r) => r.text.includes("<pre><code>AK Press</code></pre>"))
      );
  });
  it("should preview joinfield with cfg", async () => {
    const loginCookie = await getAdminLoginCookie();

    const app = await getApp({ disableCsrf: true });

    await request(app)
      .post("/field/preview/books/publisher.name/show_with_html")
      .set("Cookie", loginCookie)
      .send({
        configuration: {
          code: "pub:{{it.toLowerCase()}}",
        },
      })
      .expect(toBeTrue((r) => r.text.includes("pub:ak press")));
  });
});

describe("Field default expression", () => {
  it("should keep default_expression when editing a nonrequired key field", async () => {
    const loginCookie = await getAdminLoginCookie();
    const table = await Table.create("FieldDefaultExprTable");
    const field = await Field.create({
      table,
      name: "created_by",
      label: "Created by",
      type: "Key",
      reftable_name: "users",
      required: false,
      attributes: { default_expression: "user?.id", summary_field: "email" },
    });
    //this is the context the edit wizard holds after the Basic properties step
    const ctx = encodeURIComponent(
      JSON.stringify({
        ...field.toJson,
        ...field.attributes,
        type: "Key to users",
      })
    );
    const app = await getApp({ disableCsrf: true });
    await request(app)
      .post("/field/")
      .send("stepName=Summary")
      .send("contextEnc=" + ctx)
      .send("summary_field=id")
      .send("on_delete=Fail")
      .set("Cookie", loginCookie)
      .expect(toRedirect(`/table/${table.id}`));
    const updated = await Field.findOne({ id: field.id });
    expect(updated.attributes.summary_field).toBe("id");
    expect(updated.attributes.default_expression).toBe("user?.id");
    const tbl = Table.findOne({ name: "FieldDefaultExprTable" });
    const id = await tbl.insertRow({}, { id: 1, role_id: 1 });
    const rows = await tbl.getRows({ id });
    expect(rows[0].created_by).toBe(1);
  });
});


describe("show-calculated ownership checks", () => {
  const SECRET = "the eagle has landed";
  const mkOwnedTable = async () => {
    const tbl = await Table.create("ownedsecrets", {
      min_role_read: 40,
      min_role_write: 40,
    });
    await Field.create({
      table: tbl,
      name: "owner",
      label: "Owner",
      type: "Key",
      reftable_name: "users",
      attributes: { summary_field: "email" },
      required: false,
    });
    await Field.create({
      table: tbl,
      name: "secret",
      label: "Secret",
      type: "String",
    });
    await tbl.update({ ownership_formula: "owner === user.id" });
    const owned = Table.findOne({ name: "ownedsecrets" });
    const admin = await User.findOne({ email: "admin@foo.com" });
    const id = await owned.insertRow({
      owner: admin.id,
      secret: SECRET,
    });
    return { table: owned, id };
  };

  const shouldNotLeak = (res) => {
    if (res.text.includes(SECRET))
      throw new Error(
        `Expected secret to be absent, but was present (status ${res.statusCode})`
      );
  };

  it("should not show field value of row not owned", async () => {
    const { id } = await mkOwnedTable();
    const loginCookie = await getUserLoginCookie();
    const app = await getApp({ disableCsrf: true });

    await request(app)
      .post("/field/show-calculated/ownedsecrets/secret/show")
      .set("Cookie", loginCookie)
      .send({ id })
      .expect(401)
      .expect(shouldNotLeak);
  });

  it("should not allow ownership formula to be spoofed by posted values", async () => {
    const user = await User.findOne({ email: "user@foo.com" });
    const owned = Table.findOne({ name: "ownedsecrets" });
    const [row] = await owned.getRows({});
    const loginCookie = await getUserLoginCookie();
    const app = await getApp({ disableCsrf: true });

    // user@foo.com does not own this row, but posts a spoofed value for the
    // field the ownership formula is based on. The posted values must not be
    // able to satisfy the ownership check for the stored row.
    await request(app)
      .post("/field/show-calculated/ownedsecrets/secret/show")
      .set("Cookie", loginCookie)
      .send({ id: row.id, owner: user.id })
      .expect(401)
      .expect(shouldNotLeak);
  });
});

describe("show-calculated joins and config", () => {
  let mineId;
  let otherId;

  // sc_child          sc_parent               sc_status
  // +--------+        +------------+          +------+
  // | title  |   +--> | name       |   +----> | name |
  // | parent | --+    | status     | --+      +------+
  // +--------+        | owner      | --+
  //                   | name_upper |   |      users
  //                   +------------+   |      +-------+
  //                                    +----> | email |
  //                                           +-------+
  // owned by:
  //   sc_parent: owner === user.id
  //   sc_child:  parent.owner === user.id
  beforeAll(async () => {
    const mkField = async (table, name, rest) =>
      await Field.create({ table, name, label: name, ...rest });

    const status = await Table.create("sc_status");
    await mkField(status, "name", { type: "String" });

    const parent = await Table.create("sc_parent");
    await mkField(parent, "name", { type: "String" });
    await mkField(parent, "status", {
      type: "Key",
      reftable_name: "sc_status",
      attributes: { summary_field: "name" },
    });
    await mkField(parent, "owner", {
      type: "Key",
      reftable_name: "users",
      attributes: { summary_field: "email" },
    });
    await mkField(parent, "name_upper", {
      type: "String",
      calculated: true,
      expression: "name.toUpperCase()",
    });
    await parent.update({ ownership_formula: "owner === user.id" });

    const child = await Table.create("sc_child");
    await mkField(child, "title", { type: "String" });
    await mkField(child, "parent", {
      type: "Key",
      reftable_name: "sc_parent",
      attributes: { summary_field: "name" },
    });
    await child.update({ ownership_formula: "parent.owner === user.id" });

    const user = await User.findOne({ email: "user@foo.com" });
    const admin = await User.findOne({ email: "admin@foo.com" });
    const parentTable = Table.findOne({ name: "sc_parent" });
    // no status, the double join test needs an empty key in between
    mineId = await parentTable.insertRow({ name: "mine", owner: user.id });
    otherId = await parentTable.insertRow({ name: "other", owner: admin.id });
  });

  const showCalculated = async (cookie, path, body) => {
    const app = await getApp({ disableCsrf: true });
    return await request(app)
      .post(`/field/show-calculated/${path}`)
      .set("Cookie", cookie)
      .send(body);
  };

  it("should be empty for a join to a missing row", async () => {
    const res = await showCalculated(
      await getAdminLoginCookie(),
      "books/publisher.name/as_text",
      { publisher: 9999 }
    );
    expect(res.statusCode).toBe(200);
    expect(res.text).toBe("");
  });

  it("should be empty for a double join with an empty key in between", async () => {
    // must not fall back to the name of the parent
    const res = await showCalculated(
      await getAdminLoginCookie(),
      "sc_child/parent.status.name/as_text",
      { parent: mineId }
    );
    expect(res.statusCode).toBe(200);
    expect(res.text).toBe("");
  });

  it("should not allow a double join through an unreadable table", async () => {
    // staff can read patients and books, but not publisher
    const res = await showCalculated(
      await getStaffLoginCookie(),
      "patients/favbook.publisher.name/as_text",
      { favbook: 2 }
    );
    expect(res.statusCode).toBe(401);
    expect(res.text).toBe("");
  });

  it("should show a number from a double join", async () => {
    const res = await showCalculated(
      await getAdminLoginCookie(),
      "patients/favbook.publisher.id/show",
      { favbook: 2 }
    );
    expect(res.statusCode).toBe(200);
    expect(res.text).toBe("1");
  });

  it("should use the fieldview config on a calculated field", async () => {
    const res = await showCalculated(
      await getAdminLoginCookie(),
      "sc_parent/name_upper/ellipsize?nchars=6",
      { name: "calculated" }
    );
    expect(res.statusCode).toBe(200);
    expect(res.text).toBe("CAL...");
  });

  it("should check ownership of a new row through its parent", async () => {
    const cookie = await getUserLoginCookie();
    const path = "sc_child/title/as_text";
    const own = await showCalculated(cookie, path, {
      title: "new",
      parent: mineId,
    });
    expect(own.statusCode).toBe(200);
    expect(own.text).toBe("new");

    const other = await showCalculated(cookie, path, {
      title: "new",
      parent: otherId,
    });
    expect(other.statusCode).toBe(401);
    expect(other.text).toBe("");
  });
});

describe("Fieldview config", () => {
  //itShouldRedirectUnauthToLogin("/field/2");
  it("should return fieldview options", async () => {
    const loginCookie = await getAdminLoginCookie();

    const app = await getApp({ disableCsrf: true });

    await request(app)
      .post("/field/fieldviewcfgform/books")
      .set("Cookie", loginCookie)
      .send({
        type: "Field",
        field_name: "pages",
        fieldview: "progress_bar",
      })
      .expect(toInclude(`<div class="form-group"><div class="form-check">`))
      .expect(
        toInclude(
          `<div><label for="inputpx_height">Height in px</label></div><div><input type="number" class="form-control  item-menu" data-fieldname="px_height" name="px_height" id="inputpx_height" step="1"></div>`
        )
      );
  });
});

describe("Click to edit save", () => {
  const origAuthorListCfg = () =>
    View.findOne({ name: "authorlist" }).configuration;
  let savedCfg;

  beforeAll(async () => {
    savedCfg = origAuthorListCfg();
    const view = View.findOne({ name: "authorlist" });
    await View.update(
      {
        configuration: {
          columns: [
            { type: "Field", field_name: "author", state_field: "on" },
            {
              type: "Field",
              field_name: "pages",
              fieldview: "show",
              click_to_edit: true,
            },
            {
              type: "JoinField",
              join_field: "publisher.name",
              fieldview: "as_text",
              click_to_edit: true,
            },
          ],
        },
      },
      view.id
    );
  });
  afterAll(async () => {
    const view = View.findOne({ name: "authorlist" });
    await View.update({ configuration: savedCfg }, view.id);
  });

  // find the fielddata payload the list view puts on click-to-edit cells
  const getFieldData = async (app, loginCookie, pred) => {
    const res = loginCookie
      ? await request(app).get("/view/authorlist").set("Cookie", loginCookie)
      : await request(app).get("/view/authorlist");
    const matches = [
      ...res.text.matchAll(/data-inline-edit-fielddata="([^"]*)"/g),
    ].map((m) => m[1]);
    const found = matches.find((fd) =>
      pred(JSON.parse(decodeURIComponent(fd)))
    );
    expect(found).toBeDefined();
    return found;
  };

  it("should save click-to-edit field", async () => {
    const loginCookie = await getAdminLoginCookie();
    const app = await getApp({ disableCsrf: true });
    const books = Table.findOne({ name: "books" });
    const book = await books.getRow({ author: "Herman Melville" });
    expect(book.pages).toBe(967);

    const fielddata = await getFieldData(
      app,
      loginCookie,
      (fd) => fd.field_name === "pages" && fd.pk === book.id
    );

    await request(app)
      .post("/field/save-click-edit")
      .set("Cookie", loginCookie)
      .send(`_fielddata=${encodeURIComponent(fielddata)}&pages=1024`)
      .expect(toInclude("1024"));

    const updated = await books.getRow({ id: book.id });
    expect(updated.pages).toBe(1024);
  });

  it("should save click-to-edit join field", async () => {
    const loginCookie = await getAdminLoginCookie();
    const app = await getApp({ disableCsrf: true });
    const books = Table.findOne({ name: "books" });
    const publishers = Table.findOne({ name: "publisher" });
    const book = await books.getRow({ author: "Leo Tolstoy" });
    const akpress = await publishers.getRow({ name: "AK Press" });
    const nostarch = await publishers.getRow({ name: "No starch" });
    expect(book.publisher).toBe(akpress.id);

    const fielddata = await getFieldData(
      app,
      loginCookie,
      (fd) =>
        fd.field_name === "publisher" &&
        fd.join_field === "name" &&
        fd.pk === book.id
    );

    await request(app)
      .post("/field/save-click-edit")
      .set("Cookie", loginCookie)
      .send(
        `_fielddata=${encodeURIComponent(fielddata)}&publisher=${nostarch.id}`
      )
      .expect(toInclude("No starch"));

    const updated = await books.getRow({ id: book.id });
    expect(updated.publisher).toBe(nostarch.id);
  });
  it("should not save click-to-edit field if unauthenticated", async () => {
    const loginCookie = await getAdminLoginCookie();
    const app = await getApp({ disableCsrf: true });
    const books = Table.findOne({ name: "books" });
    const book = await books.getRow({ author: "Herman Melville" });
    await books.updateRow({ pages: 967 }, book.id);

    const fielddata = await getFieldData(
      app,
      loginCookie,
      (fd) => fd.field_name === "pages" && fd.pk === book.id
    );

    const r=await request(app)
      .post("/field/save-click-edit")
      .send(`_fielddata=${encodeURIComponent(fielddata)}&pages=1024`)
      .expect(toInclude("Not authorized", 401));
    const updated = await books.getRow({ id: book.id });
    expect(updated.pages).toBe(967);
  });
});

describe("Click to edit save referenced row authorization", () => {
  const SECRET = "VAULT-SECRET-P4SS-9f27";
  let taskId, vaultId, adminId;

  beforeAll(async () => {
    const vault = await Table.create("clickedit_vault", {
      min_role_read: 1,
      min_role_write: 1,
    });
    await Field.create({
      table: vault,
      name: "secret",
      label: "Secret",
      type: "String",
    });
    vaultId = await Table.findOne({ name: "clickedit_vault" }).insertRow({
      secret: SECRET,
    });

    const tasks = await Table.create("clickedit_tasks", {
      min_role_read: 80,
      min_role_write: 80,
    });
    await Field.create({
      table: tasks,
      name: "reviewer",
      label: "Reviewer",
      type: "Key",
      reftable_name: "users",
      attributes: { summary_field: "email" },
      required: false,
    });
    await Field.create({
      table: tasks,
      name: "vault_ref",
      label: "Vault ref",
      type: "Key",
      reftable_name: "clickedit_vault",
      attributes: { summary_field: "secret" },
      required: false,
    });
    taskId = await Table.findOne({ name: "clickedit_tasks" }).insertRow({
      reviewer: null,
      vault_ref: null,
    });
    adminId = (await User.findOne({ email: "admin@foo.com" })).id;
  });

  const post = async (field_name, join_field, val) => {
    const loginCookie = await getUserLoginCookie();
    const app = await getApp({ disableCsrf: true });
    const fielddata = JSON.stringify({
      table_name: "clickedit_tasks",
      field_name,
      pk: taskId,
      fieldview: "as_text",
      configuration: {},
      join_field,
    });
    return await request(app)
      .post("/field/save-click-edit")
      .set("Cookie", loginCookie)
      .send(
        `_fielddata=${encodeURIComponent(fielddata)}&${field_name}=${val}`
      );
  };

  it("should not disclose fields of restricted users row", async () => {
    const res = await post("reviewer", "email", adminId);
    expect(res.text).not.toContain("admin@foo.com");
  });

  it("should not disclose fields of restricted table row", async () => {
    const res = await post("vault_ref", "secret", vaultId);
    expect(res.text).not.toContain(SECRET);
  });
});

describe("Field workflow with forged context", () => {
  const evil = `id" from users)-- -`;
  const evilRename = () =>
    `x"; drop table ${db.getTenantSchemaPrefix()}"forged_victim"; --`;

  beforeAll(async () => {
    await Table.create("forged_victim");
    await Field.create({
      table: Table.findOne({ name: "books" }),
      name: "forged_plain",
      label: "forged_plain",
      type: "String",
    });
  });

  const victimRows = async () =>
    await db.count("forged_victim").catch(() => "table dropped");

  const postStep = async (stepName, context, body = "") => {
    const loginCookie = await getAdminLoginCookie();
    const app = await getApp({ disableCsrf: true });
    const table = Table.findOne({ name: "books" });
    const ctx = encodeURIComponent(
      JSON.stringify({
        table_id: table.id,
        required: false,
        is_unique: false,
        calculated: false,
        stored: false,
        ...context,
      })
    );
    await request(app)
      .post("/field")
      .set("Cookie", loginCookie)
      .send(`stepName=${stepName}`)
      .send(`contextEnc=${encodeURIComponent(ctx)}`)
      .send(body)
      .expect(toRedirect(`/table/${table.id}`));
    return table.id;
  };

  const postSummary = async (context, summary_field) =>
    await postStep(
      "Summary",
      { type: "Key to patients", ...context },
      `summary_field=${encodeURIComponent(
        summary_field
      )}&include_fts=on&on_delete=Fail`
    );

  it("should reject unknown summary field", async () => {
    const table_id = await postSummary(
      { name: "forged1", label: "forged1" },
      evil
    );
    expect((await Field.find({ table_id, name: "forged1" })).length).toBe(0);
  });

  it("should reject unsafe name on create", async () => {
    const table_id = await postSummary({ name: evil, label: "forged2" }, "name");
    expect((await Field.find({ table_id, label: "forged2" })).length).toBe(0);
  });

  it("should accept valid summary field", async () => {
    const table_id = await postSummary(
      { name: "forged3", label: "forged3" },
      "name"
    );
    const [field] = await Field.find({ table_id, name: "forged3" });
    expect(field.attributes.summary_field).toBe("name");
    expect(field.attributes.include_fts).toBe(true);
  });

  it("should reject unsafe name on rename", async () => {
    const field = await Field.findOne({ name: "forged_plain" });
    await postStep("Attributes", {
      id: field.id,
      name: evilRename(),
      label: "forged_plain",
      type: "String",
    });
    expect(await victimRows()).toBe(0);
    expect((await Field.findOne({ id: field.id })).name).toBe("forged_plain");
  });

  it("should sanitize name when renaming in the model", async () => {
    const field = await Field.findOne({ label: "forged_plain" });
    await field.update({ name: evilRename() });
    expect(await victimRows()).toBe(0);
    const { name } = await Field.findOne({ id: field.id });
    expect(name).toBe(db.sqlsanitize(name));
  });
});
