import { writeFileSync } from "fs";
import * as email from "../models/email.js";
import { afterAll, describe, it, expect, beforeAll, jest } from "@saltcorn/db-common/test_expect";
import View from "../models/view.js";
import Table from "../models/table.js";
import User from "../models/user.js";
import Trigger from "../models/trigger.js";
import WorkflowRun from "../models/workflow_run.js";
import WorkflowStep from "../models/workflow_step.js";
import nodemailer from "nodemailer";
import * as mocks from "./mocks.js";
import baseactions from "../base-plugin/actions.js";
import { getState } from "../db/state.js";
import db from "../db/index.js";
import resetSchemaMod from "../db/reset_schema.js";
import fixturesMod from "../db/fixtures.js";
const { mockReqRes } = mocks;
import { assertIsSet } from "./assertions.js";

function removeBreaks(str: string): string {
  return str.replace(/(\r\n|\r|\n)/gm, "").toLowerCase();
}

const trimLines = (s: string) =>
  s
    .split("\n")
    .map((s: string) => s.trim())
    .join("\n");

beforeAll(async () => {
  await resetSchemaMod();
  await fixturesMod();
});

jest.mock("nodemailer");

jest.setTimeout(60 * 1000);

describe("getMailTransport", () => {
  it("returns Transporter", async () => {
    let sentEmail: any;
    // @ts-ignore
    nodemailer.createTransport.mockReturnValue({
      sendMail: (email: any) => {
        sentEmail = email;
        return;
      },
    });
    const mailTransport = await email.getMailTransport();
    mailTransport.sendMail({
      from: "me",
      to: "you",
      subject: "us",
      html: "<div>Hello World</div>",
    });
    expect(nodemailer.createTransport).toHaveBeenCalledTimes(1);
    expect(sentEmail?.from).toBe("me");
  });
});

describe("send_verification_email", () => {
  it("returns Transporter", async () => {
    let sentEmail: any;
    // @ts-ignore
    nodemailer.createTransport.mockReturnValue({
      sendMail: (email: any) => {
        sentEmail = email;
        return;
      },
    });
    await View.create({
      name: "verifyview",
      viewtemplate: "Show",
      table_id: 1,
      configuration: {
        layout: {
          above: [
            {
              style: {
                "margin-bottom": "1.5rem",
              },
              widths: [2, 10],
              besides: [
                {
                  type: "blank",
                  contents: "Email",
                  isFormula: {},
                },
                {
                  type: "field",
                  fieldview: "as_text",
                  field_name: "email",
                },
              ],
            },
            {
              style: {
                "margin-bottom": "1.5rem",
              },
              widths: [2, 10],
              besides: [
                {
                  type: "blank",
                  contents: "Click to verify",
                  isFormula: {},
                },
                {
                  type: "field",
                  fieldview: "as_text",
                  field_name: "verification_url",
                },
              ],
            },
          ],
        },
        columns: [
          {
            type: "Field",
            fieldview: "as_text",
            field_name: "email",
          },
          {
            type: "Field",
            fieldview: "as_text",
            field_name: "verification_url",
          },
        ],
      },
      min_role: 100,
    });
    await getState()!.setConfig("verification_view", "verifyview");
    const user = await User.findOne({ id: 1 });
    await email.send_verification_email(user as User, mockReqRes.req, {
      new_verification_token: "newsecrettoken",
    });
    expect(sentEmail?.html).toContain("cloudflare");
    /*expect(trimLines(sentEmail?.html)).toBe(
      trimLines(`<!doctype html><html lang="und" dir="auto" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"><head><title></title><!--[if !mso]><!--><meta http-equiv="X-UA-Compatible" content="IE=edge"><!--<![endif]--><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style type="text/css">#outlook a,body{padding:0}body{margin:0;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}table,td{border-collapse:collapse;mso-table-lspace:0;mso-table-rspace:0}img{border:0;height:auto;line-height:100%;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic}p{display:block;margin:13px 0}</style><!--[if mso]>
    <noscript>
    <xml>
    <o:OfficeDocumentSettings>
      <o:AllowPNG/>
      <o:PixelsPerInch>96</o:PixelsPerInch>
    </o:OfficeDocumentSettings>
    </xml>
    </noscript>
    <![endif]--><!--[if lte mso 11]>
    <style type="text/css">
      .mj-outlook-group-fix { width:100% !important; }
    </style>
    <![endif]--><link href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/5.15.3/css/all.min.css" rel="stylesheet"></head><body style="word-spacing:normal"> <div lang="und" dir="auto"> <!--[if mso | IE]><table align="center" border="0" cellpadding="0" cellspacing="0" class="" role="presentation" style="width:600px;" width="600" ><tr><td style="line-height:0px;font-size:0px;mso-line-height-rule:exactly;"><![endif]--> <div style="margin:0 auto;max-width:600px"> <table align="center" border="0" cellpadding="0" cellspacing="0" role="presentation" style="width:100%"> <tbody> <tr> <td style="direction:ltr;font-size:0;padding:0;text-align:center"> <!--[if mso | IE]><table role="presentation" border="0" cellpadding="0" cellspacing="0"><tr><![endif]--> <div style="font-size:16px;text-align:left!important"><table width="100%" style="margin-bottom:1.5rem"><tr><td width="17%">Email</td><td width="83%">admin@foo.com</td></tr></table><table width="100%" style="margin-bottom:1.5rem"><tr><td width="17%">Click to verify</td><td width="83%">/auth/verify?token=newsecrettoken&amp;email=admin%40foo.com</td></tr></table></div> <!--[if mso | IE]></tr></table><![endif]--> </td> </tr> </tbody> </table> </div> <!--[if mso | IE]></td></tr></table><![endif]--> </div> </body></html>`)
    );*/
  });
});

describe("saved send_email action called from a workflow step", () => {
  it("sends the view to the fixed address", async () => {
    let sentEmail: any;
    // @ts-ignore
    nodemailer.createTransport.mockReturnValue({
      sendMail: (email: any) => {
        sentEmail = email;
        return { accepted: [email.to] };
      },
    });
    const books = Table.findOne({ name: "books" });
    assertIsSet(books);
    await Trigger.create({
      action: "send_email",
      table_id: books.id,
      name: "EmailBook",
      when_trigger: "Never",
      configuration: {
        body_type: "View",
        viewname: "authorshow",
        to_email: "Fixed",
        to_email_fixed: "reader@example.com",
        subject: "Your book",
      },
    });
    const wf = await Trigger.create({
      action: "Workflow",
      when_trigger: "Never",
      name: "wf_email_book",
    });
    await WorkflowStep.create({
      trigger_id: wf.id!,
      name: "send_step",
      next_step: "",
      action_name: "EmailBook",
      initial_step: true,
      configuration: {},
    });
    const user = await User.findOne({ id: 1 });
    assertIsSet(user);
    const wfrun = await WorkflowRun.create({
      trigger_id: wf.id!,
      context: { id: 2 },
    });
    await wfrun.run({ user });
    expect(wfrun.status).toBe("Finished");
    expect(sentEmail?.to).toBe("reader@example.com");
    expect(sentEmail?.subject).toBe("Your book");
    expect(sentEmail?.html).toContain("Leo Tolstoy");
  });
});

describe("MJML Mail Transformations", () => {
  it("transform simple to mjml", async () => {
    const v = await View.findOne({ name: "authorshow" });
    assertIsSet(v);
    const ml = await email.viewToMjml(v, { id: 1 });
    expect(ml).toBe(
      `<mjml><mj-head><mj-attributes><mj-section padding-top=\"0px\" padding-bottom=\"0px\"></mj-section><mj-text padding-top=\"0px\" padding-bottom=\"0px\"></mj-text></mj-attributes><mj-raw><link href=\"https://cdnjs.cloudflare.com/ajax/libs/font-awesome/5.15.3/css/all.min.css\" rel=\"stylesheet\"></mj-raw></mj-head><mj-body><mj-section><mj-raw><div style=\"text-align: left !important; font-size: 16px;\">Herman Melville</div></mj-raw></mj-section></mj-body></mjml>`
    );
  });
  it("transform simple to html", async () => {
    const v = await View.findOne({ name: "authorshow" });
    assertIsSet(v);
    const html = await email.viewToEmailHtml(v, { id: 1 });
    // writeFileSync("emailout1", trimLines(html));
    expect(trimLines(html)).toBe(
      trimLines(`<!doctype html><html lang="und" dir="auto" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"><head><title></title><!--[if !mso]><!--><meta http-equiv="X-UA-Compatible" content="IE=edge"><!--<![endif]--><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style type="text/css">#outlook a,body{padding:0}body{margin:0;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}table,td{border-collapse:collapse;mso-table-lspace:0;mso-table-rspace:0}img{border:0;height:auto;line-height:100%;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic}p{display:block;margin:13px 0}</style><!--[if mso]>
    <noscript>
    <xml>
    <o:OfficeDocumentSettings>
      <o:AllowPNG/>
      <o:PixelsPerInch>96</o:PixelsPerInch>
    </o:OfficeDocumentSettings>
    </xml>
    </noscript>
    <![endif]--><!--[if lte mso 11]>
    <style type="text/css">
      .mj-outlook-group-fix { width:100% !important; }
    </style>
    <![endif]--><link href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/5.15.3/css/all.min.css" rel="stylesheet"></head><body style="word-spacing:normal"> <div lang="und" dir="auto"> <!--[if mso | IE]><table align="center" border="0" cellpadding="0" cellspacing="0" class="" role="presentation" style="width:600px;" width="600" ><tr><td style="line-height:0px;font-size:0px;mso-line-height-rule:exactly;"><![endif]--> <div style="margin:0 auto;max-width:600px"> <table align="center" border="0" cellpadding="0" cellspacing="0" role="presentation" style="width:100%"> <tbody> <tr> <td style="direction:ltr;font-size:0;padding:0;text-align:center"> <!--[if mso | IE]><table role="presentation" border="0" cellpadding="0" cellspacing="0"><tr><![endif]--> <div style="font-size:16px;text-align:left!important">Herman Melville</div> <!--[if mso | IE]></tr></table><![endif]--> </td> </tr> </tbody> </table> </div> <!--[if mso | IE]></td></tr></table><![endif]--> </div> </body></html>`)
    );
  });
  it("transform complex to html", async () => {
    const v = await mkView({
      name: "emailview1",
      layout: {
        widths: [6, 6],
        besides: [
          {
            above: [
              null,
              {
                type: "card",
                contents: {
                  type: "view_link",
                  view: "Own:authorshow",
                  minRole: 100,
                  in_modal: false,
                  view_label: "foo it",
                },
                isFormula: {},
              },
            ],
          },
          {
            type: "container",
            bgType: "Color",
            hAlign: "left",
            vAlign: "top",
            bgColor: "#a9a7a7",
            bgFileId: 1,
            contents: {
              url: "'https://countto.com/'+pages",
              text: "author",
              type: "link",
              isFormula: { url: true, text: true },
            },
            imageSize: "contain",
            minHeight: "100",
            textColor: "#ffffff",
            borderStyle: "solid",
            borderWidth: "1",
          },
        ],
      },
      columns: [
        {
          type: "ViewLink",
          view: "Own:authorshow",
          minRole: 100,
          in_modal: true,
        },
      ],
    });
    await getState()!.setConfig("base_url", "https://example.com");
    const html = await email.viewToEmailHtml(v, { id: 1 });
    //writeFileSync("emailout2", html);
    expect(trimLines(html)).toBe(
      trimLines(`<!doctype html><html lang="und" dir="auto" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"><head><title></title><!--[if !mso]><!--><meta http-equiv="X-UA-Compatible" content="IE=edge"><!--<![endif]--><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style type="text/css">#outlook a,body{padding:0}body{margin:0;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}table,td{border-collapse:collapse;mso-table-lspace:0;mso-table-rspace:0}img{border:0;height:auto;line-height:100%;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic}p{display:block;margin:13px 0}</style><!--[if mso]>
    <noscript>
    <xml>
    <o:OfficeDocumentSettings>
      <o:AllowPNG/>
      <o:PixelsPerInch>96</o:PixelsPerInch>
    </o:OfficeDocumentSettings>
    </xml>
    </noscript>
    <![endif]--><!--[if lte mso 11]>
    <style type="text/css">
      .mj-outlook-group-fix { width:100% !important; }
    </style>
    <![endif]--><link href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/5.15.3/css/all.min.css" rel="stylesheet"></head><body style="word-spacing:normal"> <div lang="und" dir="auto"> <!--[if mso | IE]><table align="center" border="0" cellpadding="0" cellspacing="0" class="" role="presentation" style="width:600px;" width="600" ><tr><td style="line-height:0px;font-size:0px;mso-line-height-rule:exactly;"><![endif]--> <div style="margin:0 auto;max-width:600px"> <table align="center" border="0" cellpadding="0" cellspacing="0" role="presentation" style="width:100%"> <tbody> <tr> <td style="direction:ltr;font-size:0;padding:0;text-align:center"> <!--[if mso | IE]><table role="presentation" border="0" cellpadding="0" cellspacing="0"><tr><![endif]--> <div style="font-size:16px;text-align:left!important"><table width="100%"><tr><td width="50%"><div class="card mt-4 shadow"><div class="card-body"><a href="https://example.com/view/authorshow?id=1">foo it</a></div></div></td><td width="50%"><div style="background-color:#a9a7a7;border:1px solid #000;min-height:100px"><a href="https://countto.com/967">Herman Melville</a></div></td></tr></table></div> <!--[if mso | IE]></tr></table><![endif]--> </td> </tr> </tbody> </table> </div> <!--[if mso | IE]></td></tr></table><![endif]--> </div> </body></html>`)
    );
  });
});

const mkView = async ({ name, ...rest }: any) => {
  const tbl = Table.findOne({ name: "books" });
  if (!tbl) throw new Error("no such table");
  return await View.create({
    table_id: tbl.id,
    name,
    viewtemplate: "Show",
    configuration: rest,
    min_role: 100,
  });
};

describe("send_email action in a workflow step", () => {
  let sentEmail: any;
  beforeAll(() => {
    // @ts-ignore
    nodemailer.createTransport.mockReturnValue({
      sendMail: (email: any) => {
        sentEmail = email;
        return { accepted: [email.to] };
      },
    });
  });
  const runInWorkflow = (configuration: any, context: any) => {
    sentEmail = undefined;
    return baseactions.send_email.run({
      configuration,
      row: context,
      user: { id: 1, role_id: 1 },
      mode: "workflow",
    } as any);
  };

  it("offers a view to send", async () => {
    const fields: any[] = await baseactions.send_email.configFields({
      mode: "workflow",
    });
    const viewField = fields.find((f) => f.name === "viewname");
    expect(viewField?.label).toBe("View to send");
    expect(viewField?.options).toContain("authorshow");
  });
  it("sends a view rendered with the view state", async () => {
    const res = await runInWorkflow(
      {
        to_email: "{{ reader }}",
        subject: "Book {{ book_id }}",
        body_type: "View",
        viewname: "authorshow",
        view_state: "{id: book_id}",
        confirm_field: "was_sent",
      },
      { book_id: 2, reader: "reader@example.com" }
    );
    expect(sentEmail?.to).toBe("reader@example.com");
    expect(sentEmail?.subject).toBe("Book 2");
    expect(sentEmail?.html).toContain("Leo Tolstoy");
    expect(sentEmail?.html).not.toContain("Herman Melville");
    expect(res).toEqual({ was_sent: true });
  });
  it("uses the primary key in the context when no view state is set", async () => {
    await runInWorkflow(
      {
        to_email: "reader@example.com",
        subject: "Book",
        body_type: "View",
        viewname: "authorshow",
      },
      { id: 1, author: "Herman Melville" }
    );
    expect(sentEmail?.html).toContain("Herman Melville");
  });
  it("does not send when there is no view state and no primary key", async () => {
    await expect(
      (async () =>
        await runInWorkflow(
          {
            to_email: "reader@example.com",
            subject: "Book",
            body_type: "View",
            viewname: "authorshow",
          },
          { book_id: 1 }
        ))()
    ).rejects.toThrow();
    expect(sentEmail).toBe(undefined);
  });
  it("sends a text body for steps saved without a body type", async () => {
    await runInWorkflow(
      {
        to_email: "reader@example.com",
        subject: "Hi",
        body: "Hello {{ name }}",
      },
      { name: "Ann" }
    );
    expect(sentEmail?.html).toBe("Hello Ann");
  });
});
