const { test, expect } = require("@playwright/test");

const SERVER = "http://localhost:3010";

// show-calculated runs the same shared function on the server and offline.
// Each case is checked in both modes, so they can't drift apart again.
test.describe("show-calculated online and offline", () => {
  let context;
  let page;
  // a guitar that user@foo.com owns, other specs delete the ones in the backup
  let ownGuitarId;

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({
      ignoreHTTPSErrors: true,
    });
    page = await context.newPage();
    page.on("console", (msg) => console.log("BROWSER:", msg.text()));
    page.on("pageerror", (err) => console.log("PAGEERROR:", err.message));
    await page.setViewportSize({ width: 1350, height: 720 });
    await page.goto(`${SERVER}/mobile_test_build/index.html`);
    // log in here, so a worker restarted after a failure is logged in too
    const iframe = page.frameLocator("iframe");
    await iframe.locator('input[type="email"]').fill("admin@foo.com");
    await iframe.locator('input[type="password"]').fill("AhGGr6rhu45");
    await iframe.locator('button[type="submit"]').click();
    await expect(iframe.locator(".toast .toast-body")).toHaveText(
      /Welcome, admin@foo.com!/i
    );
    ownGuitarId = await page.evaluate(async () => {
      const res = await window.saltcorn.mobileApp.api.apiCall({
        method: "POST",
        path: "/api/guitars",
        body: { name: "own guitar", responsible_user: 2, status: 1 },
      });
      return res.data.success;
    });
    await copyRowsToLocalDb();
  });

  test.afterAll(async () => {
    await page.close();
    await context.close();
  });

  // calc_test and calc_child aren't synced, so give the local db the same rows
  const copyRowsToLocalDb = async () => {
    await page.evaluate(async (ownGuitarId) => {
      const { db } = window.saltcorn.data;
      const insert = async (table, rows) => {
        for (const row of rows) {
          await db.deleteWhere(table, { id: row.id });
          await db.insert(table, row);
        }
      };
      await db.query("PRAGMA foreign_keys = OFF;");
      try {
        await insert("users", [
          { id: 2, email: "user@foo.com", password: "", role_id: 80 },
        ]);
        await insert("guitars", [
          {
            id: ownGuitarId,
            name: "own guitar",
            responsible_user: 2,
            status: 1,
          },
        ]);
        const common = { guitar: 1, photo: "test-photo.jpg" };
        await insert("calc_test", [
          { id: 1, name: "mine", status: 1, owner: 2, n_children: 1, ...common },
          {
            id: 2,
            name: "secret",
            status: 2,
            owner: 1,
            n_children: 2,
            ...common,
          },
        ]);
        await insert("calc_child", [
          { id: 1, title: "child of mine", parent: 1 },
          { id: 2, title: "child of secret", parent: 2 },
        ]);
      } finally {
        await db.query("PRAGMA foreign_keys = ON;");
      }
    }, ownGuitarId);
  };

  const showCalculated = async (path, body) =>
    await page.evaluate(
      async ([path, body]) => {
        const [pathname, query] = path.split("?");
        try {
          return await window.saltcorn.mobileApp.navigation.router.resolve({
            pathname: `post/field/show-calculated/${pathname}`,
            data: body,
            query: query || "",
          });
        } catch (e) {
          return `error: ${e.message}`;
        }
      },
      [path, body]
    );

  // runs fn offline, with an optional other user, and blocks the server
  const offline = async (fn, user) => {
    const requests = [];
    const block = (route) => {
      requests.push(route.request().url());
      return route.abort();
    };
    await page.route(`${SERVER}/**`, block);
    const oldUser = await page.evaluate((user) => {
      const cfg = window.saltcorn.data.state.getState().mobileConfig;
      const oldUser = cfg.user;
      cfg.isOfflineMode = true;
      if (user) cfg.user = user;
      return oldUser;
    }, user);
    try {
      const result = await fn();
      expect(requests).toEqual([]);
      return result;
    } finally {
      await page.evaluate((oldUser) => {
        const cfg = window.saltcorn.data.state.getState().mobileConfig;
        cfg.isOfflineMode = false;
        cfg.user = oldUser;
      }, oldUser);
      await page.unroute(`${SERVER}/**`, block);
    }
  };

  const cases = [
    {
      name: "calculated field",
      path: "calc_test/name_upper/as_text",
      body: { name: "calc" },
      expected: "CALC",
    },
    {
      name: "calculated field with a fieldview config",
      path: "calc_test/name_upper/ellipsize?nchars=6",
      body: { name: "calculated" },
      expected: "CAL...",
    },
    {
      name: "stored calculated field with a join field",
      path: "calc_test/status_label/as_text",
      body: { status: 2 },
      expected: "is borrowed",
    },
    {
      name: "join field",
      path: "calc_test/status.name/as_text",
      body: { status: 1 },
      expected: "owned",
    },
    {
      name: "join field without a value",
      path: "calc_test/status.name/as_text",
      body: { name: "no status" },
      expected: "",
    },
    {
      name: "join field pointing to a missing row",
      path: "calc_test/status.name/as_text",
      body: { status: 999 },
      expected: "",
    },
    {
      name: "join field that is a key",
      path: "calc_test/guitar.status/show",
      body: { guitar: 1 },
      expected: "borrowed",
    },
    {
      name: "double join field",
      path: "calc_test/guitar.status.name/as_text",
      body: { guitar: 1 },
      expected: "borrowed",
    },
    {
      // guitar 5 has a name but no status, its own name must not show up
      name: "double join field with an empty key in between",
      path: "calc_test/guitar.status.name/as_text",
      body: { guitar: 5 },
      expected: "",
    },
    {
      name: "double join field with a number",
      path: "calc_test/guitar.status.id/show",
      body: { guitar: 1 },
      expected: "2",
    },
    {
      name: "stored calculated field with a missing joined row",
      path: "calc_test/status_label/as_text",
      body: { status: 999 },
      expected: "",
    },
    {
      name: "saved row",
      path: "calc_test/name/as_text",
      body: { id: 2 },
      expected: "secret",
    },
    {
      name: "posted value wins over the saved one",
      path: "calc_test/name_upper/as_text",
      body: { id: 2, name: "changed" },
      expected: "CHANGED",
    },
    {
      name: "aggregation",
      path: "calc_test/n_children/show",
      body: { id: 2 },
      expected: "2",
    },
    {
      name: "stored calculated field over two joins",
      path: "calc_child/parent_status/as_text",
      body: { parent: 2 },
      expected: "parent borrowed",
    },
    {
      name: "unknown fieldview on a calculated field",
      path: "calc_test/name_upper/no_such_view",
      body: { name: "a<b" },
      expected: "A&lt;B",
    },
    {
      name: "failing formula",
      path: "calc_test/may_fail/as_text",
      body: { name: "boom" },
      expected: "",
    },
  ];
  for (const { name, path, body, expected } of cases) {
    test(`${name}, online`, async () => {
      expect(await showCalculated(path, body)).toBe(expected);
    });
    test(`${name}, offline`, async () => {
      expect(await offline(() => showCalculated(path, body))).toBe(expected);
    });
  }

  // a file link looks different in the app, but both must show the file
  test("file join field", async () => {
    const path = "calc_child/parent.photo/Link";
    const online = await showCalculated(path, { parent: 1 });
    expect(online).toContain(">test-photo.jpg</a>");
    expect(online).toContain("/files/serve/");
    const off = await offline(() => showCalculated(path, { parent: 1 }));
    expect(off).toContain(">test-photo.jpg</a>");
    expect(off).toContain("openFile(");
  });

  // user@foo.com has role 80 and may only read rows through ownership
  test.describe("permissions", () => {
    const user = { id: 2, role_id: 80, email: "user@foo.com" };
    const publicUser = { role_id: 100 };
    const sessions = {};

    // a web session, not the app's
    const webSession = async (browser, email) => {
      const ctx = await browser.newContext();
      const token = async () =>
        (await (await ctx.request.get(`${SERVER}/auth/csrf-token`)).json())
          .csrfToken;
      if (email) {
        const res = await ctx.request.post(`${SERVER}/auth/login`, {
          form: { email, password: "AhGGr6rhu45", _csrf: await token() },
          maxRedirects: 0,
        });
        expect(res.status()).toBe(302);
      }
      return { ctx, csrf: await token() };
    };

    test.beforeAll(async ({ browser }) => {
      sessions.user = await webSession(browser, user.email);
      sessions.public = await webSession(browser);
    });
    test.afterAll(async () => {
      for (const { ctx } of Object.values(sessions)) await ctx.close();
    });

    const postWeb = async ({ ctx, csrf }, path, body) => {
      const res = await ctx.request.post(
        `${SERVER}/field/show-calculated/${path}`,
        { data: body, headers: { "CSRF-Token": csrf }, maxRedirects: 0 }
      );
      return { status: res.status(), text: await res.text() };
    };

    // expected null means not allowed
    const permissionCases = [
      {
        name: "own row",
        path: "calc_test/name/as_text",
        body: { id: 1 },
        expected: "mine",
      },
      {
        name: "row of another user",
        path: "calc_test/name/as_text",
        body: { id: 2 },
        expected: null,
      },
      {
        name: "row of another user with a faked owner",
        path: "calc_test/name/as_text",
        body: { id: 2, owner: 2 },
        expected: null,
      },
      {
        name: "faked owner in a table with an ownership field",
        path: "processed/id/show",
        body: { id: 5, processed_by: 2 },
        expected: null,
      },
      {
        name: "join to a row the user owns",
        path: "calc_test/guitar.name/as_text",
        body: () => ({ id: 1, guitar: ownGuitarId }),
        expected: "own guitar",
      },
      {
        name: "join to a row the user can't read",
        path: "calc_test/guitar.name/as_text",
        body: { id: 1, guitar: 1 },
        expected: null,
      },
      {
        name: "double join through a table the user can't read",
        path: "calc_test/guitar.status.name/as_text",
        body: { id: 1 },
        expected: null,
      },
      {
        name: "saved row owned through its parent",
        path: "calc_child/title/as_text",
        body: { id: 1 },
        expected: "child of mine",
      },
      {
        name: "saved row with a parent of another user",
        path: "calc_child/title/as_text",
        body: { id: 2 },
        expected: null,
      },
      {
        name: "saved row with a faked parent",
        path: "calc_child/title/as_text",
        body: { id: 2, parent: 1 },
        expected: null,
      },
      {
        name: "new row owned through its parent",
        path: "calc_child/title/as_text",
        body: { title: "new", parent: 1 },
        expected: "new",
      },
      {
        name: "new row with a parent of another user",
        path: "calc_child/title/as_text",
        body: { title: "new", parent: 2 },
        expected: null,
      },
      {
        name: "join field on a new row owned through its parent",
        path: "calc_child/parent.name/as_text",
        body: { parent: 1 },
        expected: "mine",
      },
      {
        name: "stored formula on a new row owned through its parent",
        path: "calc_child/parent_status/as_text",
        body: { parent: 1 },
        expected: "parent owned",
      },
    ];
    for (const { name, path, body, expected } of permissionCases) {
      const getBody = typeof body === "function" ? body : () => body;
      test(`${name}, online`, async () => {
        const { status, text } = await postWeb(
          sessions.user,
          path,
          getBody()
        );
        expect(status).toBe(expected === null ? 401 : 200);
        expect(text).toBe(expected ?? "");
      });
      test(`${name}, offline`, async () => {
        const text = await offline(
          () => showCalculated(path, getBody()),
          user
        );
        expect(text).toBe(expected ?? "");
      });
    }

    test("public users can't read a protected table", async () => {
      const path = "calc_test/name/as_text";
      const { status, text } = await postWeb(sessions.public, path, { id: 1 });
      expect(status).toBe(401);
      expect(text).toBe("");
      expect(
        await offline(() => showCalculated(path, { id: 1 }), publicUser)
      ).toBe("");
    });
  });
});
