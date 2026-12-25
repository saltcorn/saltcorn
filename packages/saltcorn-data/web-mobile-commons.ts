/**
 * common structures used in the server and the mobile-app package
 */

import { getState } from "./db/state.js";
import {
  readState,
  add_free_variables_to_joinfields,
  calcfldViewConfig,
} from "./plugin-helper.js";
import tagsPkg from "@saltcorn/markup/tags";
import markdownItPkg from "markdown-it";
import Table from "./models/table.js";
import type Field from "./models/field.js";
import type WorkflowRun from "./models/workflow_run.js";
import type Trigger from "./models/trigger.js";
import type WorkflowStep from "./models/workflow_step.js";
import { instanceOfType } from "@saltcorn/types/common_types";
import * as utils from "./utils.js";
import * as expression from "./models/expression.js";
import type User from "./models/user.js";
import View from "./models/view.js";
import Form from "./models/form.js";
import { isNode, isWeb, applyAsync } from "./utils.js";
const { text } = tagsPkg;
import { getForm, transformForm } from "./viewable_fields.js";
import { Req, Res } from "@saltcorn/types/base_types";
import FieldRepeat from "./models/fieldrepeat.js";
const MarkdownIt = markdownItPkg,
  md = new MarkdownIt();

const disabledMobileMenus = ["Action", "Search", "Admin Page", "User Page"];

const legacyMenuChecks = (item: any) => {
  if (
    item.type === "Header" &&
    item.label === "Settings" &&
    item.subitems?.length > 0 &&
    item.subitems[0].type === "Admin Page"
  ) {
    return false;
  }
  if (
    item.type === "Header" &&
    item.label === "User" &&
    item.subitems?.length > 0 &&
    item.subitems[0].type === "User Page"
  ) {
    return false;
  }
  return true;
};

/**
 * Get extra menu
 * @param role
 * @param __ translation function
 * @returns array of extra menu items
 */
const get_extra_menu = (
  role: number,
  __: (str: string) => string,
  user?: User,
  locale?: string,
  req?: Req
) => {
  let cfg = getState()!.getConfig("unrolled_menu_items", []);
  if (!cfg || cfg.length === 0) {
    cfg = getState()!.getConfig("menu_items", []);
  }
  if (!Array.isArray(cfg)) return [];
  const is_node = isNode();
  const safe_eval_showif = (item: any) => {
    try {
      return !!expression.eval_expression(
        item.showif,
        req ? { url: req.originalUrl, query: req.query } : {},
        user,
        "Show if for menu item labelled " + item.label
      );
    } catch (e) {
      console.error(e);
      return false;
    }
  };
  const transform = (items: any) =>
    items
      .filter(
        (item: any) =>
          role <= +item.min_role &&
          role >= +(item.max_role || 1) &&
          (!item.showif || safe_eval_showif(item))
      )
      .filter((item: any) =>
        is_node
          ? true
          : disabledMobileMenus.indexOf(item.type) < 0 &&
            !item.disable_on_mobile &&
            legacyMenuChecks(item)
      )
      .map((item: any) => {
        const wrapUrl = (url: string) => {
          if (item.in_modal && is_node)
            return `javascript:ajax_modal('${url}')`;
          if (item.in_modal) return `javascript:mobile_modal('${url}')`;
          return url;
        };
        let link;
        try {
          link =
            item.type === "Link" && item.url_formula
              ? expression.eval_expression(item.url, { locale, role }, user)
              : item.type === "Link"
                ? is_node
                  ? wrapUrl(item.url)
                  : `javascript:execNavbarLink('${item.url}')`
                : item.type === "Action"
                  ? `javascript:${
                      is_node ? "ajax" : "local"
                    }_post_json('/menu/runaction/${item.action_name}')`
                  : item.type === "View"
                    ? is_node
                      ? wrapUrl(`/view/${encodeURIComponent(item.viewname)}`)
                      : `javascript:execNavbarLink('/view/${item.viewname}')`
                    : item.type === "Page"
                      ? is_node
                        ? wrapUrl(`/page/${encodeURIComponent(item.pagename)}`)
                        : `javascript:execNavbarLink('/page/${item.pagename}')`
                      : item.type === "Admin Page"
                        ? is_node
                          ? wrapUrl(admin_page_url(item.admin_page))
                          : `javascript:execNavbarLink('${admin_page_url(item.admin_page)}')`
                        : item.type === "User Page"
                          ? is_node
                            ? wrapUrl(user_page_url(item.user_page))
                            : `javascript:execNavbarLink('${user_page_url(item.user_page)}')`
                          : item.type === "Page Group"
                            ? is_node
                              ? wrapUrl(
                                  `/page/${encodeURIComponent(item.page_group)}`
                                )
                              : `javascript:execNavbarLink('/page/${item.page_group}')`
                            : undefined;
        } catch (error) {
          console.error(error);
          link = "http://Invalid_Link_URL";
        }

        const user_translated = __(item.label);
        let translated_label =
          !item.label || item.label === " "
            ? item.label
            : user_translated !== item.label
              ? user_translated
              : req?.__ &&
                  (["User Page", "Admin Page"].includes(item.type) ||
                    ["Settings", "User"].includes(item.label))
                ? req.__(item.label)
                : item.label;

        // javascript: links don't work reliably as <a href> taps on mobile,
        // so use onclick - isWeb(req) also catches server-rendered mobile menus.
        const isMobileJsLink =
          !isWeb(req) && typeof link === "string" && link.startsWith("javascript:");

        return {
          label: translated_label,
          icon: item.icon,
          isUser: item.user_menu_header,
          location: item.location,
          style: item.style || "",
          target_blank: item.target_blank,
          in_modal: item.in_modal,
          type: item.type,
          mobile_item_html: item.mobile_item_html,
          tooltip: item.tooltip,
          altlinks: get_altlinks(item),
          link: isMobileJsLink ? "javascript:void(0)" : link,
          ...(isMobileJsLink
            ? { onclick: link.slice("javascript:".length) }
            : {}),
          ...(item.shortcut ? { shortcut: item.shortcut } : {}),
          ...(item.subitems ? { subitems: transform(item.subitems) } : {}),
        };
      });
  return transform(cfg);
};

const get_altlinks = (item: any) => {
  if (item.type === "Admin Page" && item.admin_page === "Events")
    return ["/actions", "/eventlog", "/crashlog"];
  if (item.type === "Admin Page" && item.admin_page === "Users and security")
    return ["/roleadmin"];
  if (item.type === "Admin Page" && item.admin_page === "Site structure")
    return ["/menu", "/search/config", "/library/list", "/tenant/list"];
};

const admin_page_url = (page: string): string => {
  switch (page) {
    case "Tables":
      return "/table";
    case "Views":
      return "/viewedit";
    case "Pages":
      return "/pageedit";
    case "Entities":
      return "/entities";
    case "Tables":
      return "/table";
    case "About application":
      return "/admin";
    case "Modules":
      return "/plugins";
    case "Users and security":
      return "/useradmin";
    case "Site structure":
      return "/site-structure";
    case "Files":
      return "/files";
    case "Events":
      return "/events";
    case "Settings":
      return "/settings";

    default:
      return "/";
  }
};
const user_page_url = (page: string): string => {
  switch (page) {
    case "User settings":
      return "/auth/settings";
    case "Notifications":
      return "/notifications";
    case "Logout":
      return "/auth/logout";
    case "Login":
      return "/auth/login";
    case "Signup":
      return "/auth/signup";
    default:
      return "/";
  }
};

/**
 * take a row from a form, and prepare it for a db update
 * needed for tabulator
 * @param table
 * @param row output parameter
 * @param id
 * @returns
 */
const prepare_update_row = async (table: Table, row: any, id: number) => {
  const fields = table.getFields();
  let errors = [];
  for (const k of Object.keys(row)) {
    const field = fields.find((f: any) => f.name === k);
    if (!field && k.includes(".")) {
      const [fnm, jkey] = k.split(".");
      const jfield = fields.find((f: any) => f.name === fnm);
      if (instanceOfType(jfield?.type) && jfield?.type?.name === "JSON") {
        if (typeof row[fnm] === "undefined") {
          const dbrow = await table.getRow({ [table.pk_name]: id });
          if (dbrow) row[fnm] = dbrow[fnm] || {};
        }
        row[fnm][jkey] = row[k];
        delete row[k];
      }
    } else if (!field || field.calculated) {
      delete row[k];
    } else if (
      field?.type &&
      instanceOfType(field?.type) &&
      field.type.validate
    ) {
      const vres = field.type.validate(field.attributes || {})(row[k]);
      if (vres.error) {
        errors.push(`${k}: ${vres.error}`);
      }
    }
  }
  return errors;
};

/**
 * take a row from a form, and prepare it for a db insert
 * needed for tabulator
 * @param row
 * @param fields
 * @returns
 */
const prepare_insert_row = async (row: any, fields: Field[]) => {
  let errors: any = [];
  Object.keys(row).forEach((k) => {
    const field = fields.find((f: Field) => f.name === k);
    if (!field || field.calculated || row[k] === undefined) {
      delete row[k];
      return;
    }
    if (field.type && instanceOfType(field.type) && field.type.validate) {
      const vres = field.type.validate(field.attributes || {})(row[k]);
      if (vres.error) {
        errors.push(`${k}: ${vres.error}`);
      }
    }
  });
  fields.forEach((field: Field) => {
    if (
      field.required &&
      !field.primary_key &&
      typeof row[field.name] === "undefined" &&
      !field.attributes.default &&
      !field.attributes.default_expression
    ) {
      errors.push(`${field.name}: required`);
    }
  });
  return errors;
};

/**
 * Render a field for an edit form, from posted (maybe unsaved) values.
 * Used by the server route and by the mobile app when it's offline.
 * @param req express or mocked mobile request
 * @param res express or mocked mobile response
 * @param param2 table field and fieldview
 * @returns void and writes to res
 */
const show_calculated_fieldview = async (
  req: Req,
  res: Res,
  {
    tableName,
    fieldName,
    fieldview,
  }: { tableName: string; fieldName: string; fieldview: string }
): Promise<void> => {
  const table = Table.findOne({ name: tableName });
  if (!table) throw new Error(`Table ${tableName} not found`);
  const role = req.user && req.user.id ? req.user.role_id : 100;
  const readOpts = { forUser: req.user, forPublic: !req.user };

  const findField = (fields: Field[], name: string): Field => {
    const field = fields.find((f) => f.name === name);
    if (!field) throw new Error(`field ${name} not found`);
    return field;
  };
  const findReftable = (field: Field): Table => {
    const reftable = Table.findOne({ name: field.reftable_name });
    if (!reftable) throw new Error(`reftable ${field.reftable_name} not found`);
    return reftable;
  };
  //join fields the ownership formula needs, if ownership has to be checked
  const ownershipJoinFields = (tbl: Table): any => {
    const joinFields = {};
    if (tbl.ownership_formula && role > tbl.min_role_read)
      add_free_variables_to_joinfields(
        expression.freeVariables(tbl.ownership_formula),
        joinFields,
        tbl.getFields()
      );
    return joinFields;
  };
  const mayRead = (tbl: Table, r: any): boolean =>
    role <= tbl.min_role_read || !!(req.user && r && tbl.is_owner(req.user, r));

  const fields = table.getFields();
  let row: any = { ...(req.body || {}) };
  if (Object.keys(row).length > 0) readState(row, fields);

  //need to get join fields from ownership into row
  const joinFields = ownershipJoinFields(table);
  const id = req.query.id || row.id;
  //ownership must be decided on the stored row, never on posted values
  let ownershipRow = row;
  if (id) {
    const [dbrow] = await table.getJoinedRows({ where: { id }, joinFields });
    row = { ...dbrow, ...row };
    if (dbrow) {
      ownershipRow = dbrow;
      //prevent overwriting ownership field
      if (table.ownership_field_id) {
        const ofield = fields.find((f) => f.id === table.ownership_field_id);
        if (!ofield) throw new Error("ownership field not found");
        row[ofield.name] = dbrow[ofield.name];
      }
    }
  } else {
    //may need to add joinfields
    for (const { ref } of <any>Object.values(joinFields)) {
      if (row[ref]) {
        const reftable = findReftable(findField(fields, ref));
        const [refRow] = await reftable.getJoinedRows({
          where: { id: row[ref] },
          joinFields: ownershipJoinFields(reftable),
        });
        if (mayRead(reftable, refRow)) row[ref] = refRow;
      }
    }
  }
  if (!mayRead(table, ownershipRow)) {
    res.status(401).send("");
    return;
  }

  if (fieldName.includes(".")) {
    //join field
    const kpath = fieldName.split(".");
    if (kpath.length === 2 && row[kpath[0]]) {
      const reftable = findReftable(findField(fields, kpath[0]));
      const targetField = findField(reftable.getFields(), kpath[1]);
      const keyVal = row[kpath[0]];
      const [refRow] = await reftable.getJoinedRows({
        //the ownership code above may have put the joined row here
        where: { [reftable.pk_name]: keyVal[reftable.pk_name] ?? keyVal },
        joinFields: ownershipJoinFields(reftable),
      });
      if (!mayRead(reftable, refRow)) {
        res.status(401).send("");
        return;
      }
      if (!refRow) {
        res.send("");
        return;
      }
      const value = refRow[kpath[1]];
      let fv: any = targetField.fieldviews[fieldview];
      if (!fv && targetField.type === "Key") {
        const reftable2 = findReftable(targetField);
        const refRow2 = await reftable2.getRow(
          { [reftable2.pk_name]: value },
          readOpts
        );
        res.send(
          refRow2
            ? text(`${refRow2[targetField.attributes.summary_field]}`)
            : ""
        );
        return;
      }
      if (!fv)
        fv = targetField.fieldviews.show || targetField.fieldviews.as_text;
      if (!fv) {
        res.send(text(value));
        return;
      }

      const configuration = req.query;
      let configFields = [];
      if (fv.configFields)
        configFields = await applyAsync(fv.configFields, targetField);
      readState(configuration, configFields);
      res.send(fv.run(value, req, configuration));
      return;
    } else if (row[kpath[0]]) {
      let oldTable = table;
      let oldRow: any = row;
      for (const ref of kpath) {
        const field = findField(oldTable.getFields(), ref);
        if (field.is_fkey) {
          const reftable = findReftable(field);
          const keyVal = oldRow?.[ref];
          if (!keyVal) {
            res.send("");
            return;
          }
          if (role > reftable.min_role_read) {
            res.status(401).send("");
            return;
          }
          oldRow = await reftable.getRow(
            { [reftable.pk_name]: keyVal[reftable.pk_name] ?? keyVal },
            readOpts
          );
          oldTable = reftable;
        }
      }
      //TODO run fieldview
      const value = oldRow?.[kpath[kpath.length - 1]];
      //a plain number would be taken as a http status
      res.send(value === null || value === undefined ? "" : `${value}`);
      return;
    }
    res.send("");
    return;
  }

  const field = findField(fields, fieldName);
  const formula = field.expression as string;

  try {
    let result: any;
    if (!field.calculated || (field.stored && formula === "__aggregation")) {
      result = row[field.name];
    } else if (field.stored) {
      const f = expression.get_async_expression_function(formula, fields);
      //are there join fields in formula?
      const formulaJoinFields: any = {};
      add_free_variables_to_joinfields(
        expression.freeVariables(formula),
        formulaJoinFields,
        fields
      );
      for (const { ref, through } of <any>Object.values(formulaJoinFields)) {
        const jtable = findReftable(findField(fields, ref));
        const jrow: any = await jtable.getRow(
          { [jtable.pk_name]: row[ref]?.[jtable.pk_name] || row[ref] },
          readOpts
        );
        row[ref] = jrow;
        if (through) {
          const jtable2 = findReftable(findField(jtable.getFields(), through));
          row[ref][through] = await jtable2.getRow(
            { [jtable2.pk_name]: jrow[through] },
            readOpts
          );
        }
      }
      result = await f(row);
    } else {
      const f = expression.get_expression_function(formula, fields);
      result = f(row);
    }
    const fv: any = field.fieldviews[fieldview];
    if (!fv) res.send(text(result));
    else res.send(fv.run(result, req, { row, ...req.query }));
  } catch (e: any) {
    console.error("show-calculated error", e);
    res.status(200).send("");
  }
};

/**
 * prepare a form for a workflow step
 * @param run
 * @param trigger
 * @param step
 * @param req
 * @returns
 */
const getWorkflowStepUserForm = async (
  run: WorkflowRun,
  trigger: Trigger,
  step: WorkflowStep,
  req: Req,
  res: Res
) => {
  if (step.action_name === "EditViewForm") {
    const view = View.findOne({ name: step.configuration.edit_view });
    const table = Table.findOne({ id: view!.table_id })!;
    const form = await getForm(
      table!,
      view!.name,
      view!.configuration.columns,
      view!.configuration.layout,
      null,
      req,
      false
    );
    form.isWorkflow = true;
    if (!isWeb(req)) form.onSubmit = "";
    await form.fill_fkey_options(false, undefined, req?.user);
    await transformForm({
      form,
      table,
      req,
      row: {},
      res,
      viewname: "wfuserform",
      state: {},
    } as any);
    form.action = `/actions/fill-workflow-form/${run.id}`;
    if (run.context[step.configuration.response_variable]) {
      Object.assign(
        form.values,
        run.context[step.configuration.response_variable]
      );
      for (const field of form.fields) {
        if (!field.isRepeat) continue;
        if (Array.isArray(form.values[field.name]))
          (field as FieldRepeat).metadata.rows = form.values[field.name];
      }
    }

    if (view?.attributes?.popup_width)
      form.popup_width = `${view.attributes?.popup_width}${
        view!.attributes?.popup_width_units || "px"
      }`;

    return form;
  }

  let blurb = run.wait_info.output || step.configuration?.form_header || "";
  if (run.wait_info.markdown && run.wait_info.output) blurb = md.render(blurb);
  const form = new Form({
    action: `/actions/fill-workflow-form/${run.id}`,
    submitLabel: run.wait_info.output ? req.__("OK") : req.__("Submit"),
    onSubmit: "press_store_button(this)",
    blurb,
    formStyle: run.wait_info.output || req.xhr ? "vert" : undefined,
    ...(await run.userFormFields(step, req.user)),
    isWorkflow: true,
  });
  return form;
};

export {
  get_extra_menu,
  prepare_update_row,
  prepare_insert_row,
  show_calculated_fieldview,
  getWorkflowStepUserForm,
};
