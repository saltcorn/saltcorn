import Table from "../models/table.js";
import Field from "../models/field.js";
import View from "../models/view.js";
import Page from "../models/page.js";
import Trigger from "../models/trigger.js";
import { save_menu_items } from "../models/config.js";
import db from "../db/index.js";
import * as mocks from "./mocks.js";
import { getState } from "../db/state.js";
import basePluginMod from "../base-plugin/index.js";
import resetSchemaMod from "../db/reset_schema.js";
import fixturesMod from "../db/fixtures.js";
const { plugin_with_routes, mockReqRes } = mocks;
import { assertIsSet } from "./assertions.js";
import { afterAll, beforeAll, describe, it, expect } from "@saltcorn/db-common/test_expect";
import { GenObj } from "../../saltcorn-types/dist/common_types.js";
import { renderEditInEditConfig } from "./remote_query_helper.js";
import { prepareSimpleTopicPostRelation } from "./common_helpers.js";
import { Req } from "@saltcorn/types/base_types";

getState()!.registerPlugin("base", basePluginMod);

afterAll(db.close);
beforeAll(async () => {
  await resetSchemaMod();
  await fixturesMod();
});

describe("Misc view tests", () => {
  it("should run with no query", async () => {
    const v = await View.findOne({ name: "authorlist" });
    assertIsSet(v);
    expect(v.min_role).toBe(100);
    const res = await v.run({}, mockReqRes);
    expect(res.length > 0).toBe(true);
  });
  it("should run on page", async () => {
    const v = await View.findOne({ name: "authorlist" });
    assertIsSet(v);
    const res = await v.run_possibly_on_page(
      {},
      mockReqRes.req,
      mockReqRes.res
    );
    expect(typeof res === "string" && res.length > 0).toBe(true);
  });
  it("should run with string query", async () => {
    const v = await View.findOne({ name: "authorlist" });
    assertIsSet(v);
    const res = await v.run({ author: "Mel" }, mockReqRes);

    expect(res.length > 0).toBe(true);
  });
  it("should run with integer query as int", async () => {
    const v = await View.findOne({ name: "authorlist" });
    assertIsSet(v);
    const res = await v.run({ pages: 967 }, mockReqRes);

    expect(res.length > 0).toBe(true);
  });
  it("should run with integer query as string", async () => {
    const v = await View.findOne({ name: "authorlist" });
    assertIsSet(v);
    const res = await v.run({ pages: "967" }, mockReqRes);
    expect(res.length > 0).toBe(true);
  });
  it("should get config flow", async () => {
    const v = await View.findOne({ name: "authorlist" });
    assertIsSet(v);
    const res = await v.get_config_flow({ __: (s: string) => s } as Req);
    expect(res.constructor.name).toBe("Workflow");
    expect(res.steps.length > 0).toBe(true);
  });
  it("should runMany with no query", async () => {
    const v = await View.findOne({ name: "authorshow" });
    assertIsSet(v);
    const res = await v.runMany({}, mockReqRes);
    expect(res.length > 0).toBe(true);
  });
  it("should runMany with operator", async () => {
    const v = await View.findOne({ name: "authorshow" });
    assertIsSet(v);
    const res = await v.runMany(
      { _orderBy: { operator: "near", field: "pages", target: 950 } },
      mockReqRes
    );
    expect((res as any)[0].row.pages).toBe(967);

    const res1 = await v.runMany(
      { _orderBy: { operator: "near", field: "pages", target: 720 } },
      mockReqRes
    );
    expect((res1 as any)[0].row.pages).toBe(728);
  });
  it("should runPost", async () => {
    const v = await View.findOne({ name: "authoredit" });
    assertIsSet(v);
    await v.runPost({}, { author: "James Joyce" }, mockReqRes);
    const rows = await db.select("books", {});
    expect(rows).toContainEqual({
      author: "James Joyce",
      id: 3,
      pages: 678,
      publisher: null,
    });
  });
  it("should runPost with edit in edit", async () => {
    const readingsTbl = Table.findOne({ name: "readings" })!;
    assertIsSet(readingsTbl);
    await View.create({
      name: "innerReads",
      table_id: readingsTbl.id,
      min_role: 100,
      configuration: renderEditInEditConfig.innerEdit,
      viewtemplate: "Edit",
    });
    const patientsTable = Table.findOne({ name: "patients" })!;
    assertIsSet(patientsTable);
    const v = await View.create({
      table_id: patientsTable.id,
      name: "PatientEditWithReads",
      viewtemplate: "Edit",
      configuration: renderEditInEditConfig.outerEdit,
      min_role: 100,
    });
    await v.runPost(
      {},
      { id: 1, favbook: 1, name: "foo", parent: 2 },
      mockReqRes
    );
    const rows = await db.select("patients", {});
    expect(rows).toContainEqual({
      favbook: 1,
      name: "foo",
      parent: 2,
      id: 1,
    });
  });
  it("should find", async () => {
    const table = Table.findOne({ name: "books" })!;
    assertIsSet(table);
    const link_views = await View.find({
      table_id: table.id,
    });
    expect(link_views.length).toBe(12);
  });
  it("should find where", async () => {
    const link_views = await View.find_all_views_where(
      ({ viewrow }) => viewrow.name === "authorshow"
    );
    expect(link_views.length).toBe(1);
  });
  it("should create and delete", async () => {
    const table = Table.findOne({ name: "books" })!;
    assertIsSet(table);
    const v = await View.create({
      table_id: table.id,
      name: "anewview",
      viewtemplate: "List",
      configuration: { columns: [], default_state: { foo: "bar" } },
      min_role: 100,
    });
    expect(typeof v.id).toBe("number");
    expect(typeof v.viewtemplateObj).toBe("object");

    const st = v.combine_state_and_default_state({ baz: 3 });
    expect(st).toStrictEqual({ baz: 3, foo: "bar" });
    await v.delete();
    const v1 = await View.create({
      table_id: table.id,
      name: "anewview",
      viewtemplate: "List",
      configuration: { columns: [], default_state: { foo: "bar" } },
      min_role: 100,
    });
    assertIsSet(v1.id);
    await View.update({ name: "anewestview" }, v1.id);
    await View.delete({ name: "anewestview" });
  });
  it("should clone", async () => {
    const v = await View.findOne({ name: "authorlist" });
    assertIsSet(v);
    await v.clone();
    await v.clone();
    const v1 = await View.findOne({ name: "authorlist-copy" });
    assertIsSet(v1);
    expect(!!v1).toBe(true);
    const v2 = await View.findOne({ name: "authorlist-copy-1" });
    assertIsSet(v2);
    expect(!!v2).toBe(true);

    const res = await v1.run({ author: "Mel" }, mockReqRes);

    expect(res.length > 0).toBe(true);
  });
  it("list join-aggs", async () => {
    const table = Table.findOne({ name: "books" })!;
    assertIsSet(table);
    const v = await View.create({
      table_id: table.id,
      name: "AggJoinTest",
      viewtemplate: "List",
      configuration: {
        columns: [
          {
            type: "Field",
            fieldview: "as_text",
            field_name: "author",
            state_field: "on",
          },
          {
            stat: "Count",
            type: "Aggregation",
            aggwhere: "",
            agg_field: "id",
            col_width: "",
            agg_relation: "publisher->books.publisher",
            header_label: "",
          },
        ],
        default_state: {},
      },
      min_role: 100,
    });
    const res = await v.run({}, mockReqRes);
    expect(res).toBe(
      '<div data-sc-state-hash="249ab" data-sc-rows-per-page="20" data-sc-total-rows="3"><div class="table-responsive"><table class="table table-sm table-valign-middle "><thead><tr><th><span onclick="sortby(\'author\', false, \'249ab\', this)" class="link-style">Author</span></th><th><span onclick="sortby(\'count_books_publisher_id_\', false, \'249ab\', this)" class="link-style">Count books</span></th></tr></thead><tbody><tr data-row-id="1"><td>Herman Melville</td><td>0</td></tr><tr data-row-id="2"><td>Leo Tolstoy</td><td>1</td></tr><tr data-row-id="3"><td>James Joyce</td><td>0</td></tr></tbody></table></div></div>'
    );
  });
  it("should interpolate titles string in Show", async () => {
    const v = await View.findOne({ name: "authorshow" });
    assertIsSet(v);
    const title = await v.interpolate_title_string(
      "Hello {{author}} from {{publisher.name}}",
      { id: 2 }
    );
    expect(title).toBe("Hello Leo Tolstoy from AK Press");
  });
  it("should interpolate titles string in Edit", async () => {
    const v = await View.findOne({ name: "authoredit" });
    assertIsSet(v);
    const title = await v.interpolate_title_string("Hello {{row?.author}}", {
      id: 2,
    });
    expect(title).toBe("Hello Leo Tolstoy");
  });
  it("should interpolate titles string in Edit", async () => {
    const v = await View.findOne({ name: "authoredit" });
    assertIsSet(v);
    const title = await v.interpolate_title_string("Hello {{row?.author}}", {});
    expect(title).toBe("Hello ");
  });
});
describe("View with routes", () => {
  it("should create and delete", async () => {
    getState()!.registerPlugin("mock_plugin", plugin_with_routes());
    expect(getState()!.viewtemplates.ViewWithRoutes.name).toBe("ViewWithRoutes");
    var html, json;
    const spy = {
      ...mockReqRes.res,
      send(h: any) {
        html = h;
      },
      json(h: unknown) {
        json = h;
      },
    };
    const table = Table.findOne({ name: "books" })!;
    assertIsSet(table);

    const v = await View.create({
      table_id: table.id,
      name: "aviewwithroutes",
      viewtemplate: "ViewWithRoutes",
      configuration: {},
      min_role: 100,
    });
    expect(v.updated_at?.getTime()).toBeGreaterThanOrEqual(
      new Date().getTime() - 5000
    );
    await v.runRoute("the_json_route", {}, spy, mockReqRes);
    await v.runRoute("the_html_route", {}, spy, mockReqRes);
    await v.runRoute("the_null_route", {}, spy, mockReqRes);
    expect(json).toEqual({ success: "ok" });
    expect(html).toEqual("<div>Hello</div>");
  });
});
describe("nested views", () => {
  it("should create and run", async () => {
    const table = Table.findOne({ name: "books" })!;
    assertIsSet(table);

    const small = await View.create({
      table_id: table.id,
      name: "small",
      viewtemplate: "Show",
      configuration: {
        layout: {
          above: [
            {
              aligns: ["left", "left"],
              widths: [2, 10],
              besides: [
                { above: [null, { type: "blank", contents: "Pages" }] },
                {
                  above: [
                    null,
                    { type: "field", fieldview: "show", field_name: "pages" },
                  ],
                },
              ],
            },
            { type: "line_break" },
          ],
        },
        columns: [{ type: "Field", fieldview: "show", field_name: "pages" }],
        viewname: "small",
      },
      min_role: 100,
    });
    const medium = await View.create({
      table_id: table.id,
      name: "medium",
      viewtemplate: "Show",
      configuration: {
        layout: {
          above: [
            {
              aligns: ["left", "left"],
              widths: [2, 10],
              besides: [
                { above: [null, { type: "blank", contents: "Author" }] },
                {
                  above: [
                    null,
                    {
                      type: "field",
                      fieldview: "as_text",
                      field_name: "author",
                    },
                  ],
                },
              ],
            },
            { type: "line_break" },
            { name: "64063e", type: "view", view: "small", state: "shared" },
          ],
        },
        columns: [
          { type: "Field", fieldview: "as_text", field_name: "author" },
        ],
        viewname: "medium",
      },
      min_role: 100,
    });
    const res = await medium.run({ id: 2 }, mockReqRes);

    expect(res).toContain("Tolstoy");
    expect(res).toContain("728");
    expect(res).not.toContain("967");
    expect(res).not.toContain("Melville");
  });
  it("should create and run feed of nested", async () => {
    const table = Table.findOne({ name: "books" })!;
    assertIsSet(table);

    const large = await View.create({
      table_id: table.id,
      name: "large",
      viewtemplate: "Feed",
      configuration: {
        cols_lg: 1,
        cols_md: 1,
        cols_sm: 1,
        cols_xl: 1,
        in_card: false,
        viewname: "large",
        show_view: "medium",
        descending: false,
        order_field: "author",
        view_to_create: "",
        create_view_display: "Link",
      },
      min_role: 100,
    });
    const res = await large.run({}, mockReqRes);

    expect(res).toContain("Tolstoy");
    expect(res).toContain("728");
    expect(res).toContain("967");
    expect(res).toContain("Melville");
  });
});

describe("view with two level select", () => {
  it("should preselect the state value", async () => {
    const v = View.findOne({ name: "view_with_two_level_select" });
    assertIsSet(v);
    const resA = await v.run({ album: 1 }, mockReqRes);
    expect(resA).toContain(`value=\"1\" selected`);
    expect(resA).toContain(`data-selected=\"1\"`);
    const resB = await v.run({ album: 2 }, mockReqRes);
    expect(resB).toContain(`value=\"2\" selected`);
    expect(resB).toContain(`data-selected=\"2\"`);
  });

  it("should render without any state", async () => {
    const v = View.findOne({ name: "view_with_two_level_select" });
    assertIsSet(v);
    const resA = await v.run({ album: 1 }, mockReqRes);
    expect(resA).toContain(`value=\"1\" selected`);
    expect(resA).toContain(`data-selected=\"1\"`);
  });
});

describe("two level select where", () => {
  // tracks_on_album.album -> albums.cover -> covers
  // album A has the green cover, album B the blue one
  const twoLevelOptions = async (attributes: GenObj, existingValue?: any) => {
    const table = Table.findOne({ name: "tracks_on_album" });
    assertIsSet(table);
    const field = new Field(table.getField("album")!);
    field.fieldview = "two_level_select";
    field.attributes = {
      ...field.attributes,
      relation: "cover",
      ...attributes,
    };
    await field.fill_fkey_options(
      false,
      undefined,
      {},
      undefined,
      undefined,
      existingValue
    );
    return field.options;
  };
  const green = { id: 1, options: [{ label: "album A", value: 1 }] };
  const blue = { id: 2, options: [{ label: "album B", value: 2 }] };

  it("lists everything without a where", async () => {
    expect(await twoLevelOptions({})).toEqual({
      "green cover": green,
      "blue cover": blue,
    });
  });
  it("applies where to the second level", async () => {
    expect(await twoLevelOptions({ where: 'name === "album A"' })).toEqual({
      "green cover": green,
    });
  });
  it("applies toplevel_where to the first level", async () => {
    expect(
      await twoLevelOptions({ toplevel_where: 'name === "blue cover"' })
    ).toEqual({ "blue cover": blue });
  });
  it("lists nothing when no first level row matches", async () => {
    expect(
      await twoLevelOptions({ toplevel_where: 'name === "no such cover"' })
    ).toEqual({});
  });
  it("keeps the saved value", async () => {
    expect(
      await twoLevelOptions({ toplevel_where: 'name === "blue cover"' }, 1)
    ).toEqual({ "green cover": green, "blue cover": blue });
  });
});

describe("subviews with relations", () => {
  it("show_user_with_independent_feed", async () => {
    const testser = (res: any) => {
      expect(res).toContain("Content of post APost A");
      expect(res).toContain("Content of post BPost B");
      expect(res).toContain("Content of post CPost C");
      expect(res).toContain("blog_posts_feed");
    };
    const v = View.findOne({ name: "show_user_with_independent_feed" });
    assertIsSet(v);
    testser(await v.run({ id: 1 }, mockReqRes));
    testser(await v.run({ id: 2 }, mockReqRes));
    testser(await v.run({ id: 3 }, mockReqRes));
  });

  it("blog_posts_feed with inbound relation", async () => {
    const v = View.findOne({ name: "show_user_with_blog_posts_feed" });
    assertIsSet(v);
    {
      const res = await v.run({ id: 1 }, mockReqRes);
      expect(res).toContain("Content of post APost A");
      expect(res).toContain("Content of post BPost B");
      expect(res).toContain("Content of post CPost C");
    }
    {
      const res = await v.run({ id: 2 }, mockReqRes);
      expect(res.length > 0).toBe(true);
      expect(res.search("Content of post APost A")).toBe(-1);
      expect(res.search("Content of post BPost B") >= 0).toBe(true);
      expect(res.search("Content of post CPost C")).toBe(-1);
    }
    {
      const res = await v.run({ id: 3 }, mockReqRes);
      expect(res.length > 0).toBe(true);
      expect(res).toContain("Content of post APost A");
      expect(res).toContain("Content of post BPost B");
      expect(res).toContain("Content of post CPost C");
    }
  });

  it("blog_in_topic_feed with inbound relation", async () => {
    const v = View.findOne({ name: "show_user_with_blog_in_topic_feed" });
    assertIsSet(v);
    {
      const res = await v.run({ id: 1 }, mockReqRes);
      expect(res.length > 0).toBe(true);
      expect(res.search("Post ATopic A") >= 0).toBe(true);
      expect(res.search("Post BTopic A") >= 0).toBe(true);
      expect(res.search("Post CTopic A") >= 0).toBe(true);
    }
    {
      const res = await v.run({ id: 2 }, mockReqRes);
      expect(res.length > 0).toBe(true);
      expect(res.search("Post BTopic B") >= 0).toBe(true);
    }
    {
      const res = await v.run({ id: 3 }, mockReqRes);
      expect(res.length > 0).toBe(true);
      expect(res.search("Post ATopic A") >= 0).toBe(true);
      expect(res.search("Post BTopic A") >= 0).toBe(true);
      expect(res.search("Post CTopic A") >= 0).toBe(true);
      expect(res.search("Post BTopic B") >= 0).toBe(true);
    }
  });

  it("two levels inbound", async () => {
    const v = View.findOne({
      name: "show_user_with_blog_posts_feed_two_levels",
    });
    assertIsSet(v);
    const res = await v.run({ id: 1 }, mockReqRes);
    expect(res.length > 0).toBe(true);
    expect(res.search("Content of post APost A") >= 0).toBe(true);
    expect(res.search("Content of post BPost B")).toBe(-1);
    expect(res.search("Content of post CPost C") >= 0).toBe(true);
  });

  it("three levels inbound", async () => {
    /*
                  inbound_level_two      bp_inbound              post
      inbound_level_three -> inbound_inbound -> blog_post_inbound -> blog_posts
    */
    const levelThreeInbound = await Table.create("inbound_level_three");
    const inbound_inbound = Table.findOne({ name: "inbound_inbound" })!;
    assertIsSet(inbound_inbound);
    const topics = Table.findOne({ name: "topics" })!;
    assertIsSet(topics);
    await Field.create({
      table: levelThreeInbound,
      name: "inbound_level_two",
      reftable: inbound_inbound,
      label: "inbound to level 2",
      type: "Key",
      attributes: { summary_field: "id" },
    });
    await Field.create({
      table: levelThreeInbound,
      name: "topic",
      reftable: topics,
      label: "Topic",
      type: "Key",
      attributes: { summary_field: "id" },
    });
    await db.insert(
      "blog_post_inbound",
      {
        post: 1,
      },
      {
        ignoreExisting: true,
      }
    );
    await db.insert(
      "blog_post_inbound",
      {
        post: 3,
      },
      {
        ignoreExisting: true,
      }
    );
    await db.insert(
      "inbound_inbound",
      {
        bp_inbound: 1,
        topic: 1,
      },
      {
        ignoreExisting: true,
      }
    );
    await db.insert(
      "inbound_inbound",
      {
        bp_inbound: 2,
        topic: 1,
      },
      {
        ignoreExisting: true,
      }
    );
    const v = await View.create({
      table_id: 1,
      name: "show_user_with_blog_posts_feed_three_levels",
      viewtemplate: "Show",
      configuration: {
        columns: [],
        layout: {
          above: [
            {
              type: "view",
              view: "blog_posts_feed",
              relation:
                ".users.user_interested_in_topic$user.topic.inbound_level_three$topic.inbound_level_two.bp_inbound.post",
              name: "bc653",
              state: "shared",
            },
          ],
        },
      },
      min_role: 100,
    });
    {
      const res = await v.run({ id: 1 }, mockReqRes);
      expect(res.length > 0).toBe(true);
      expect(res.search("Content of post APost A")).toBe(-1);
      expect(res.search("Content of post BPost B")).toBe(-1);
      expect(res.search("Content of post CPost C")).toBe(-1);
    }
    await db.insert("inbound_level_three", {
      inbound_level_two: 1,
      topic: 1,
    });
    await db.insert("inbound_level_three", {
      inbound_level_two: 2,
      topic: 1,
    });
    {
      const res = await v.run({ id: 1 }, mockReqRes);
      expect(res.length > 0).toBe(true);
      expect(res.search("Content of post APost A") >= 0).toBe(true);
      expect(res.search("Content of post BPost B")).toBe(-1);
      expect(res.search("Content of post CPost C") >= 0).toBe(true);
    }
  });

  it("employee department relation", async () => {
    const v = View.findOne({ name: "show_employee" });
    assertIsSet(v);
    {
      const res = await v.run({ id: 1 }, mockReqRes);
      expect(res.length > 0).toBe(true);
      expect(res.match(/manager/g).length).toBe(5);
    }
    {
      const res = await v.run({ id: 2 }, mockReqRes);
      expect(res.length > 0).toBe(true);
      expect(res).toContain("my_employee");
      expect(res).toContain("manager");
    }
  });

  it("simple post topic relation", async () => {
    await prepareSimpleTopicPostRelation();
    const v = View.findOne({ name: "show_user_with_simple_posts_list" });
    assertIsSet(v);
    {
      const res = await v.run({ id: 1 }, mockReqRes);
      expect(res.length > 0).toBe(true);
      expect(res.search("first post in topic A") >= 0).toBe(true);
      expect(res.search("second post in topic A") >= 0).toBe(true);
      expect(res.search("post in topic B")).toBe(-1);
    }
    {
      const res = await v.run({ id: 2 }, mockReqRes);
      expect(res.length > 0).toBe(true);
      expect(res.search("first post in topic A")).toBe(-1);
      expect(res.search("second post in topic A")).toBe(-1);
      expect(res.search("post in topic B")).toBe(-1);
    }
    {
      const res = await v.run({ id: 3 }, mockReqRes);
      expect(res.length > 0).toBe(true);
      expect(res.search("first post in topic A")).toBe(-1);
      expect(res.search("second post in topic A")).toBe(-1);
      expect(res.search("post in topic B")).toBe(-1);
    }

    const vlevels = View.findOne({
      name: "show_user_with_simple_posts_list_levels",
    });
    assertIsSet(vlevels);
    {
      const res = await vlevels.run({ id: 1 }, mockReqRes);
      expect(res.length > 0).toBe(true);
      expect(res.search("first post in topic A") >= 0).toBe(true);
      expect(res.search("second post in topic A")).toBe(-1);
      expect(res.search("post in topic B")).toBe(-1);
    }
    {
      const res = await vlevels.run({ id: 2 }, mockReqRes);
      expect(res.length > 0).toBe(true);
      expect(res.search("first post in topic A")).toBe(-1);
      expect(res.search("second post in topic A")).toBe(-1);
      expect(res.search("post in topic B")).toBe(-1);
    }
    {
      const res = await vlevels.run({ id: 3 }, mockReqRes);
      expect(res.length > 0).toBe(true);
      expect(res.search("first post in topic A")).toBe(-1);
      expect(res.search("second post in topic A")).toBe(-1);
      expect(res.search("post in topic B")).toBe(-1);
    }
  });
});

describe("edit dest", () => {
  it("standard list view", async () => {
    mockReqRes.reset();
    const v = await View.findOne({ name: "authoredit" });
    assertIsSet(v);
    v.configuration.view_when_done = "authorlist";
    await v.runPost({}, { author: "James Joyce" }, mockReqRes);
    expect(mockReqRes.getStored().url).toBe("/view/authorlist");
  });
  it("standard show view", async () => {
    mockReqRes.reset();
    const v = await View.findOne({ name: "authoredit" });
    assertIsSet(v);
    v.configuration.view_when_done = "authorshow";
    await v.runPost({}, { author: "James Joyce" }, mockReqRes);
    expect(mockReqRes.getStored().url).toContain("/view/authorshow?id=");
  });
  it("back to referrer", async () => {
    mockReqRes.reset();
    const v = await View.findOne({ name: "authoredit" });
    assertIsSet(v);
    v.configuration.destination_type = "Back to referer";
    mockReqRes.req.headers = { referer: "/bananas" };
    const res = await v.run({}, mockReqRes);
    expect(res).toContain(
      '<input type="hidden" class="form-control  " name="_referer" value="/bananas">'
    );
    await v.runPost(
      {},
      { author: "James Joyce", _referer: "/bananas" },
      mockReqRes
    );
    expect(mockReqRes.getStored().url).toBe("/bananas");
  });
  it("url formula", async () => {
    mockReqRes.reset();
    const v = await View.findOne({ name: "authoredit" });
    assertIsSet(v);
    v.configuration.destination_type = "URL formula";
    v.configuration.dest_url_formula = "'/view/foo/'+author";

    await v.runPost({}, { author: "James Joyce" }, mockReqRes);
    expect(mockReqRes.getStored().url).toBe("/view/foo/James Joyce");
  });
  it("formula", async () => {
    mockReqRes.reset();
    const v = await View.findOne({ name: "authoredit" });
    assertIsSet(v);
    v.configuration.destination_type = "Formulas";
    v.configuration.formula_destinations = [
      {
        expression: "author.length>7",
        view: "authorlist",
      },
      {
        expression: "author.length<=7",
        view: "authorshow",
      },
    ];
    assertIsSet(v.viewtemplateObj);

    await v.viewtemplateObj.configCheck?.(v);

    await v.runPost({}, { author: "James Joyce" }, mockReqRes);
    expect(mockReqRes.getStored().url).toBe("/view/authorlist");
    await v.runPost({}, { author: "T. Lin" }, mockReqRes);
    expect(mockReqRes.getStored().url).toContain("/view/authorshow?id=");
  });
  it("self", async () => {
    mockReqRes.reset();
    const v = await View.findOne({ name: "authoredit" });
    assertIsSet(v);
    v.configuration.view_when_done = "authoredit";
    await v.runPost({}, { author: "James Joyce" }, mockReqRes);
    expect(mockReqRes.getStored().url).toBe("/view/authoredit");
  });
});
describe("view slug", () => {
  it("should enable and run", async () => {
    const v = await View.findOne({ name: "authorshow" });
    assertIsSet(v);
    const slug = {
      label: "/:id",
      steps: [
        {
          field: "id",
          unique: true,
          transform: null,
        },
      ],
    };
    v.slug = slug;
    await View.update({ slug }, v.id as number);
    const query: any = {};
    v.rewrite_query_from_slug(query, ["1"]);
    expect(query.id).toBe("1");
    const query1: any = { id: 1 };
    v.rewrite_query_from_slug(query1, undefined);
    expect(query1.id).toBe(1);

    //const res = await v.run({}, mockReqRes);
  });
  it("set link", async () => {
    const v = await View.findOne({ name: "authorlist" });
    assertIsSet(v);
    const res = await v.run({}, mockReqRes);
    expect(res).toContain('<a href="/view/authorshow/1">authorshow</a>');
  });
});

describe("View rename", () => {
  it("updates what uses the view by name", async () => {
    const books = Table.findOne({ name: "books" })!;
    assertIsSet(books);
    const show = await View.create({
      table_id: books.id,
      name: "rn_show",
      viewtemplate: "Show",
      min_role: 100,
      configuration: {
        viewname: "rn_show",
        columns: [
          { type: "Field", fieldview: "as_text", field_name: "author" },
        ],
        layout: { type: "field", fieldview: "as_text", field_name: "author" },
      },
    });
    const feed = await View.create({
      table_id: books.id,
      name: "rn_feed",
      viewtemplate: "Feed",
      min_role: 100,
      configuration: {
        cols_lg: 1,
        cols_md: 1,
        cols_sm: 1,
        cols_xl: 1,
        in_card: false,
        viewname: "rn_feed",
        show_view: "rn_show",
        descending: false,
        order_field: "author",
        view_to_create: "",
        create_view_display: "Link",
      },
    });
    const lsl = await View.create({
      table_id: books.id,
      name: "rn_lsl",
      viewtemplate: "ListShowList",
      min_role: 100,
      configuration: {
        list_view: "authorlist",
        show_view: "rn_show",
        subtables: { "ChildList:rn_show.patients.favbook": true },
      },
    });
    const edit = await View.create({
      table_id: books.id,
      name: "rn_edit",
      viewtemplate: "Edit",
      min_role: 100,
      configuration: {
        view_when_done: "rn_show",
        formula_destinations: [{ view: "rn_show.id", expression: "true" }],
      },
    });
    const page = await Page.create({
      name: "rn_page",
      title: "rn",
      description: "rn",
      min_role: 100,
      layout: {
        above: [
          { type: "view", view: "rn_feed", name: "v1", state: "shared" },
          {
            type: "link",
            link_src: "View",
            url: "/view/rn_show?id=1",
            text: "Show",
          },
        ],
      },
    });
    const trigger = await Trigger.create({
      name: "rn_trigger",
      action: "navigate",
      when_trigger: "Never",
      configuration: { nav_action: "Go to View", view: "rn_show" },
    });
    const state = getState()!;
    const oldMenu = state.getConfigCopy("menu_items", []);
    const oldSearch = state.getConfigCopy("globalSearch", {});
    await save_menu_items([
      ...oldMenu,
      { type: "View", label: "RN", viewname: "rn_show", min_role: 100 },
    ]);
    await state.setConfig("globalSearch", { books: "rn_show" });
    try {
      const refs = await show.inbound_references();
      expect(refs.views.sort()).toEqual(["rn_edit", "rn_feed", "rn_lsl"]);

      // the ListShowList key and Edit destinations split the name on "."
      const plan = await show.rename_plan("rn.show");
      expect(plan.conflicts.sort()).toEqual(["rn_edit", "rn_lsl"]);
      await expect(show.rename("rn.show")).rejects.toThrow();
      expect(View.findOne({ name: "rn_show" })).toBeTruthy();

      const done = await show.rename("rn_show2");
      expect(done.views.sort()).toEqual(["rn_edit", "rn_feed", "rn_lsl"]);
      expect(done.pages).toEqual(["rn_page"]);
      expect(done.triggers).toEqual(["rn_trigger"]);
      expect(done.menu_items).toEqual(["RN"]);
      expect(done.settings).toEqual(["Global search"]);
      expect(show.name).toBe("rn_show2");

      expect(View.findOne({ name: "rn_show" })).toBeFalsy();
      const renamed = View.findOne({ name: "rn_show2" });
      assertIsSet(renamed);
      expect(renamed.configuration.viewname).toBe("rn_show2");
      const feed2 = View.findOne({ name: "rn_feed" });
      assertIsSet(feed2);
      expect(feed2.configuration.show_view).toBe("rn_show2");
      expect(await feed2.run({}, mockReqRes)).toContain("Melville");
      const lsl2 = View.findOne({ name: "rn_lsl" });
      assertIsSet(lsl2);
      expect(lsl2.configuration.show_view).toBe("rn_show2");
      expect(lsl2.configuration.list_view).toBe("authorlist");
      expect(Object.keys(lsl2.configuration.subtables)).toEqual([
        "ChildList:rn_show2.patients.favbook",
      ]);
      const edit2 = View.findOne({ name: "rn_edit" });
      assertIsSet(edit2);
      expect(edit2.configuration.view_when_done).toBe("rn_show2");
      expect(edit2.configuration.formula_destinations[0].view).toBe(
        "rn_show2.id"
      );
      const page2 = Page.findOne({ name: "rn_page" });
      assertIsSet(page2);
      const above = (page2.layout as any).above;
      expect(above[0].view).toBe("rn_feed");
      expect(above[1].url).toBe("/view/rn_show2?id=1");
      const trigger2 = Trigger.findOne({ name: "rn_trigger" });
      assertIsSet(trigger2);
      expect(trigger2.configuration.view).toBe("rn_show2");
      const menu = state.getConfig("menu_items", []);
      expect(menu[menu.length - 1].viewname).toBe("rn_show2");
      expect(state.getConfig("globalSearch", {}).books).toBe("rn_show2");
    } finally {
      await save_menu_items(oldMenu);
      await state.setConfig("globalSearch", oldSearch);
      await trigger.delete();
      await page.delete();
      for (const v of [edit, lsl, feed]) await v.delete();
      await View.delete({ id: show.id });
    }
  });
});
