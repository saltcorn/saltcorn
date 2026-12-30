/**
 * Table Database Access Layer
 * @category saltcorn-data
 * @module models/table
 * @subcategory models
 */
import { getState } from "../db/state.js";
import { json_list_to_external_table, readState } from "../plugin-helper.js";
import Model from "./model.js";
import File from "./file.js";
import * as nsState from "../db/state.js";
import db from "../db/index.js";
import {
  sqlsanitize,
  mkWhere,
  mkSelectOptions,
  orderByIsObject,
  orderByIsOperator,
} from "@saltcorn/db-common/internal";
import type {
  Where,
  SelectOptions,
  Row,
  PrimaryKeyValue,
  JoinFields,
  JoinOptions,
  AggregationOptions,
  JoinField,
  Value,
} from "@saltcorn/db-common/internal";

import Field from "./field.js";
import type {
  AbstractTable,
  TableCfg,
  TablePack,
} from "@saltcorn/types/model-abstracts/abstract_table";
import type { FieldCfg } from "@saltcorn/types/model-abstracts/abstract_field";
import type {
  ForUserRequest,
  AbstractUser,
} from "@saltcorn/types/model-abstracts/abstract_user";

import type { ResultMessage, Type } from "@saltcorn/types/common_types";
import {
  instanceOfErrorMsg,
  instanceOfType,
} from "@saltcorn/types/common_types";

import Trigger from "./trigger.js";
import {
  apply_calculated_fields,
  apply_calculated_fields_stored,
  recalculate_for_stored,
  get_expression_function,
  get_async_expression_function,
  eval_expression,
  freeVariables,
  add_free_variables_to_joinfields,
  removeComments,
  jsexprToWhere,
  formulaToRlsUsing,
} from "./expression.js";

import type TableConstraint from "./table_constraints.js";
import { validate as isValidUUID } from "uuid";

import csvtojson from "csvtojson";
import moment from "moment";
import { createReadStream, createWriteStream } from "fs";
import { stat, readFile, writeFile } from "fs/promises";
import { PassThrough, Readable } from "stream";
import { pipeline } from "stream/promises";
//import { num_between } from "@saltcorn/types/generators";
//import { devNull } from "os";
import {
  prefixFieldsInWhere,
  InvalidConfiguration,
  mergeActionResults,
  InvalidAdminAction,
  satisfies,
  structuredClone,
  getLines,
  mergeIntoWhere,
  stringToJSON,
  isNode,
  apply,
  applyAsync,
  asyncMap,
} from "../utils.js";
import tags, { em } from "@saltcorn/markup/tags";
const { text } = tags;

const syncTsExpr = (param: string): string =>
  db.truncateMillisSql(db.epochToTimestampSql(param));

const syncTsMatchExpr = (param: string): string =>
  db.epochToTimestampSql(param);

const syncTextParam = (param: string): string =>
  db.castBindParamSql(param, "text");
const syncJsonParam = (param: string): string =>
  db.castBindParamSql(param, "jsonb");

import type { AbstractTag } from "@saltcorn/types/model-abstracts/abstract_tag";
import type {
  FieldLike,
  JoinFieldOption,
  RelationOption,
  CalcJoinfield,
  ResultType,
  SlugStepType,
  SubField,
  ErrorObj,
} from "@saltcorn/types/base_types";
import { get_formula_examples } from "./internal/table_helper.js";
import {
  aggregation_query_fields,
  getAggAndField,
  joinfield_renamer,
  process_aggregations,
  coerceAggResultTypes,
} from "./internal/query.js";
import async_json_stream from "./internal/async_json_stream.js";
import { GenObj } from "@saltcorn/db-common/types";

/**
 * Transponce Objects
 * TODO more detailed explanation
 * TODO refactor - move to object util module?
 * @param objs
 * @returns {object}
 */
const transposeObjects = (objs: Row[]): Row => {
  const keys = new Set<string>();
  for (const o of objs) {
    Object.keys(o).forEach((k) => keys.add(k));
  }
  const res: Row = {};
  keys.forEach((k: string) => {
    res[k] = [];
  });
  for (const o of objs) {
    keys.forEach((k: string) => {
      res[k].push(o[k]);
    });
  }
  return res;
};

// Inline refs as literals, not params, so numeric-looking refs like "19"
// don't get silently turned into "19.0" on iOS.
const sqlTextLiteral = (v: any): string => `'${String(v).replace(/'/g, "''")}'`;

/**
 * Array_agg of a key to an external or provided table collects the keys
 * (SQL can't join to that table, see process_aggregations). Swap each key for
 * the referenced row's summary field, skipping keys without a row as the SQL
 * join would.
 */
const mapProvidedArrayAggKeys = async (
  rows: Row[],
  aggregations: {
    [nm: string]: { table: string; field?: string; aggregate: string };
  }
): Promise<void> => {
  for (const [nm, agg] of Object.entries(aggregations)) {
    if (agg.aggregate.toLowerCase() !== "array_agg" || !agg.field) continue;
    const aggField = Table.findOne({ name: agg.table })?.getField(agg.field);
    const summaryField = aggField?.attributes?.summary_field;
    if (!aggField?.is_fkey || !summaryField) continue;
    const reftable = Table.findOne({ name: aggField.reftable_name });
    if (!reftable || (!reftable.external && !reftable.provider_name)) continue;
    const labels = new Map<string, any>();
    for (const row of rows) {
      if (!Array.isArray(row[nm])) continue;
      const mapped = [];
      for (const key of row[nm]) {
        if (key === null || typeof key === "undefined") continue;
        if (!labels.has(String(key))) {
          const refRow = await reftable.getRow({ [reftable.pk_name]: key });
          labels.set(String(key), refRow ? refRow[summaryField] : undefined);
        }
        const label = labels.get(String(key));
        if (typeof label !== "undefined") mapped.push(label);
      }
      row[nm] = mapped.length ? mapped : null;
    }
  }
};

// todo support also other date formats https://momentjs.com/docs/
const dateFormats = [moment.ISO_8601];
// todo refactor - move to separated data utils module?
/**
 * Is Valid Date of format moment.ISO_8601,
 * example 2010-01-01T05:06:07
 *
 * @param date
 * @returns {boolean}
 */
const isDate = function (date: Date): boolean {
  return moment(date, dateFormats, true).isValid();
};

/** Current user's role id as set by withRlsUser; unset means admin (1). */
const RLS_ROLE_GUC = `(select coalesce(nullif(current_setting('app.current_user_role', true), '')::integer, 1))`;

/**
 * A class representing database tables and their properties.
 *
 * Use this to create or delete tables and their properties, or to query
 * or change table rows.
 *
 * To query, update, insert or delete rows in an existing table, first you
 * should find the table object with {@link Table.findOne}.
 *
 * @example
 * ```
 * Table.findOne({name: "Customers"}) // find the table with name "Customers"
 * Table.findOne("Customers") // find the table with name "Customers" (shortcut)
 * Table.findOne({ id: 5 }) // find the table with id=5
 * Table.findOne(5) // find the table with id=5 (shortcut)
 * ```
 *
 * Table.findOne is synchronous (no need to await), But the functions that
 * query and manipulate (such as {@link Table.insertRow}, {@link Table.getRows},
 * {@link Table.updateRow}, {@link Table.deleteRows}) rows are mostly asyncronous,
 * so you can put the await in front of the
 * whole expression
 *
 * @example
 * To count the number of rows in the customer table
 * ```
 * const nrows = await Table.findOne("Customers").countRows()
 * ```
 *
 * For further examples, see the [Table test suite](https://github.com/saltcorn/saltcorn/blob/master/packages/saltcorn-data/tests/table.test.ts)
 *
 * ## Querying table rows
 *
 * There are several methods you can use to retrieve rows in the database:
 *
 * * {@link Table.countRows} To count the number of rows, optionally matching a criterion
 * * {@link Table.getRows} To retrieve multiple rows matching a criterion
 * * {@link Table.getRow} To retrieve a single row matching a criterion
 * * {@link Table.getJoinedRows} To retrieve rows together with joinfields and aggregations
 *
 * These functions all take `Where` expressions which are JavaScript objects describing
 * the criterion to match to. Some examples:
 *
 * * `{}`: Match all rows
 * * `{ name: "Jim" }`: Match all rows with name="Jim"
 * * `{ name: { ilike: "im"} }`: Match all rows where name contains "im" (case insensitive)
 * * `{ name: /im/ }`: Match all rows with name matching regular expression "im"
 * * `{ age: { lt: 18 } }`: Match all rows with age<18
 * * `{ age: { lt: 18, equal: true } }`: Match all rows with age<=18
 * * `{ age: { gt: 18, lt: 65} }`: Match all rows with 18<age<65
 * * `{ name: { or: ["Harry", "Sally"] } }`: Match all rows with name="Harry" or "Sally"
 * * `{ or: [{ name: "Joe"}, { age: 37 }] }`: Match all rows with name="Joe" or age=37
 * * `{ not: { id: 5 } }`: All rows except id=5
 * * `{ id: { in: [1, 2, 3] } }`: Rows with id 1, 2, or 3
 * * `{ id: { not: { in: [1, 2, 3] } } }`: Rows with id any value except 1, 2, or 3
 *
 * For further examples, see the [mkWhere test suite](https://github.com/saltcorn/saltcorn/blob/master/packages/db-common/internal.test.js)
 *
 * ## Updating a Row
 *
 * There are two nearly identical functions for updating rows depending on how you want
 * failures treated
 *
 * * {@link Table.updateRow} Update a row, throws an exception if update is invalid
 * * {@link Table.tryUpdateRow} Update a row, return an error message if update is invalid
 *
 * ## Inserting a new Row
 *
 * There are two nearly identical functions for inserting a new row depending on how you want
 * failures treated
 *
 * * {@link Table.insertRow} insert a row, throws an exception if it is invalid
 * * {@link Table.tryInsertRow} insert a row, return an error message if it is invalid
 *
 * ## Deleting rows
 *
 * Use {@link Table.deleteRows} to delete any number (zero, one or many) of rows matching a criterion. It uses
 * the same `where` expression as the functions for querying rows
 *
 *
 * @category saltcorn-data
 */
class Table implements AbstractTable {
  static fixed_user: AbstractUser | undefined = undefined;
  static read_only: boolean = false;
  /** The table name */
  name: string;

  /** The table ID */
  id?: number;

  /** Minimum role to read */
  min_role_read: number;

  /** Minimum role to write */
  min_role_write: number;

  /** The ID of the ownership field*/
  ownership_field_id?: number | null;

  /** A formula to denote ownership. This is a JavaScript expression which
   * must evaluate to true if the user is the owner*/
  ownership_formula?: string;

  /** Version history enabled for this table */
  versioned: boolean;

  /** Whether sync info for mobile apps is enabled for this table */
  has_sync_info: boolean;

  /** If true this is an external table (not a database table) */
  external: boolean;

  /** A description of the purpose of the table */
  description?: string;

  /** An array of {@link Field}s in this table */
  fields: Field[];

  /** An array of {@link TableConstraint}s for this table */
  constraints: TableConstraint[];

  /** Is this a user group? If yes it will appear as options in the ownership dropdown */
  is_user_group: boolean;

  /** Whether PostgreSQL Row Level Security is enabled for this table */
  rls_enabled: boolean;

  /** Rows are part of the application definition and included in snapshots */
  system_rows: boolean;

  /** Name of the table provider for this table (not a database table) */
  provider_name?: string;

  /** Configuration for the table provider for this table */
  provider_cfg?: Row;

  /** Time of the last update of the table definition (not rows) */
  updated_at?: Date;

  /**
   * Table constructor
   * @param {object} o
   */
  constructor(o: TableCfg) {
    this.name = o.name;
    this.id = o.id;
    this.min_role_read = o.min_role_read;
    this.min_role_write = o.min_role_write;
    this.ownership_field_id =
      typeof o.ownership_field_id === "string"
        ? parseInt(o.ownership_field_id, 10) || o.ownership_field_id
        : o.ownership_field_id;
    this.ownership_formula = o.ownership_formula;
    this.versioned = !!o.versioned;
    this.has_sync_info = !!o.has_sync_info;
    this.is_user_group = !!o.is_user_group;
    this.rls_enabled = !!o.rls_enabled;
    this.system_rows = !!o.system_rows;
    this.external = false;
    this.description = o.description;
    this.constraints = o.constraints || [];
    this.provider_cfg = stringToJSON(o.provider_cfg);
    this.provider_name = o.provider_name;

    this.fields = (o.fields || []).map((f) => new Field(f));
    this.updated_at = ["string", "number"].includes(typeof o.updated_at)
      ? new Date(o.updated_at as any)
      : o.updated_at;
  }

  static subClass({
    user,
    read_only,
  }: { user?: AbstractUser; read_only?: boolean } = {}): typeof Table {
    return class extends this {
      static fixed_user = user || undefined;
      static read_only = !!read_only;
    };
  }

  get to_json() {
    return {
      name: this.name,
      id: this.id,
      min_role_read: this.min_role_read,
      min_role_write: this.min_role_write,
      provider_name: this.provider_name,
      ownership_formula: this.ownership_formula,
      ownership_field_id: this.ownership_field_id,
      provider_cfg: this.provider_cfg,
      external: this.external,
      versioned: this.versioned,
      fields: this.fields.map((f) => f.toJson),
    };
  }

  to_provided_table() {
    const tbl = this;
    if (!tbl.provider_name) return this;

    const provider = getState()!.table_providers[tbl.provider_name];
    if (!provider) return this;
    const { getRows, ...methods } = (provider as any).get_table(
      tbl.provider_cfg,
      tbl
    );

    const t = json_list_to_external_table(
      getRows,
      tbl.fields,
      methods || {},
      tbl
    );
    delete t.min_role_read; //it is a getter
    Object.assign(t, tbl);
    t.update = async (upd_rec: Row) => {
      const { fields, constraints, ...updDB } = upd_rec;
      if (updDB.ownership_field_id === "") delete updDB.ownership_field_id;
      updDB.updated_at = new Date();
      await db.update("_sc_tables", updDB, tbl.id);
      //limited refresh if we do not have a client
      if (!db.getRequestContext()?.client) await Table.state_refresh(true);
    };
    t.delete = async (upd_rec: Row) => {
      const schema = db.getTenantSchemaPrefix();
      await db.deleteWhere("_sc_tag_entries", { table_id: this.id });
      await db.deleteWhere("_sc_tables", { id: tbl.id });
      //limited refresh if we do not have a client
      if (!db.getRequestContext()?.client) await Table.state_refresh(true);
    };
    //console.log({tbl});

    return t;
  }

  /**
   *
   * Find one Table
   *
   * @param where - where condition
   * @returns {*|Table|null} table or null
   */
  static findOne(where: Where | Table | number | string): Table | null {
    if (
      where &&
      ((where.constructor && where.constructor.name === "Table") ||
        (where as any).getRows)
    )
      return <Table>where;
    // todo add string & number as possible types for where
    if (typeof where === "string") return this.findOne({ name: where });
    if (typeof where === "number") return this.findOne({ id: where });
    if (typeof where === "undefined") return null;
    if (where === null) return null;

    // it works because external table hasn't id so can be found only by name
    if (where?.name) {
      const extTable = getState()!.external_tables[where.name];
      if (extTable) return extTable as Table;
    }

    const tbl = getState()!.tables.find(
      where?.id
        ? (v: TableCfg) => v.id === +where.id
        : where?.name
          ? (v: TableCfg) => v.name === where.name
          : satisfies(where)
    );
    if (tbl?.provider_name) {
      return new this(structuredClone(tbl)).to_provided_table() as Table;
    } else return tbl ? new this(structuredClone(tbl)) : null;
  }

  static get allTableNames(): string[] {
    return getState()!.tables.map((t: TableCfg) => t.name);
  }

  /**
   * Find Tables
   * @param where - where condition
   * @param selectopts - options
   * @returns {Promise<Table[]>} table list
   */
  static async find(
    where?: Where,
    selectopts: SelectOptions = { orderBy: "name", nocase: true }
  ): Promise<Table[]> {
    if (selectopts.cached) {
      return getState()!
        .tables.map((t: TableCfg) => new this(structuredClone(t)))
        .filter(satisfies(where || {}));
    }

    if (where?.name) {
      const extTable = getState()!.external_tables[where.name];
      if (extTable) return [extTable as Table];
    }

    const tbls = await db.select("_sc_tables", where, selectopts);

    const flds = await db.select(
      "_sc_fields",
      db.supports_large_bind_lists
        ? { table_id: { in: tbls.map((t: TableCfg) => t.id) } }
        : {},
      selectopts
    );
    const _TableConstraint = (await import("./table_constraints.js")).default;

    const constraints = await _TableConstraint.find(
      db.supports_large_bind_lists
        ? { table_id: { in: tbls.map((t: TableCfg) => t.id) } }
        : {}
    );

    return await asyncMap(tbls, async (t: TableCfg) => {
      if (t.provider_name) {
        const provider = getState()!.table_providers[t.provider_name];
        if (provider)
          t.fields = await applyAsync(
            provider.fields,
            stringToJSON(t.provider_cfg)
          );
        else t.fields = [];
      } else
        t.fields = flds
          .filter((f: FieldCfg) => f.table_id === t.id)
          .map((f: FieldCfg) => new Field(f));

      t.constraints = constraints
        .filter((f: any) => f.table_id === t.id)
        .map((f: any) => new _TableConstraint(f));
      const tbl = new this(t);
      return tbl.to_provided_table();
    });
  }

  /**
   * Find Tables including external tables
   * @param where0
   * @param selectopts
   * @returns {Promise<object[]>}
   */
  static async find_with_external(
    where0: Where = {},
    selectopts: SelectOptions = { orderBy: "name", nocase: true }
  ): Promise<Table[]> {
    const { external, ...where } = where0;
    let externals: Array<Table> = [],
      dbs = [];
    if (external !== false) {
      //do include externals
      externals = Object.values(getState()!.external_tables) as Table[];
    }
    if (external !== true) {
      //do include db tables
      const tbls = await db.select("_sc_tables", where, selectopts);
      const flds = await db.select(
        "_sc_fields",
        db.supports_large_bind_lists
          ? { table_id: { in: tbls.map((t: TableCfg) => t.id) } }
          : {},
        selectopts
      );
      dbs = tbls.map((t: TableCfg) => {
        t.fields = flds
          .filter((f: FieldCfg) => f.table_id === t.id)
          .map((f: FieldCfg) => new Field(f));

        return new this(t);
      });
    }
    return [...dbs, ...externals];
  }

  /**
   * Get Models
   * tbd why this function in this file - needs to models
   * @param opts
   */
  async get_models(where?: Where | string) {
    if (typeof where === "string")
      return await Model.find({ name: where, table_id: this.id });
    else return await Model.find({ ...(where || {}), table_id: this.id });
  }

  /**
   * Get owner column name
   * @param fields - fields list
   * @returns {null|*} null or owner column name
   */
  owner_fieldname_from_fields(fields?: Field[] | null): string | null {
    if (!this.ownership_field_id || !fields) return null;
    const field = fields.find((f: Field) => f.id === this.ownership_field_id);
    return field?.name || null;
  }

  /**
   * Get owner column name
   * @returns {Promise<string|null|*>}
   */
  owner_fieldname(): string | null {
    if (this.name === "users") return "id";
    if (!this.ownership_field_id) return null;
    return this.owner_fieldname_from_fields(this.fields);
  }

  /**
   * Returns the USING/WITH CHECK expression for the owner policy, or null if the
   * current ownership configuration cannot be expressed as a PG policy.
   */
  private async rlsOwnerUsing(schema: string): Promise<string | null> {
    if (this.ownership_field_id) {
      const owner_field = this.owner_fieldname();
      if (!owner_field) return null;
      const curUserId = `(select nullif(current_setting('app.current_user_id', true), '')::integer)`;
      return `${curUserId} = "${sqlsanitize(owner_field)}"`;
    }

    if (this.ownership_formula) {
      const fields = this.fields ?? this.getFields();
      return formulaToRlsUsing(this.ownership_formula, schema, fields);
    }

    return null;
  }

  /**
   * Create RLS policies based on ownership_field_id or a parseable ownership_formula.
   * Idempotent — drops existing policies before recreating them.
   * Falls back to disableOwnershipRLS() when the formula cannot be mapped to SQL.
   * No-op on SQLite.
   */
  async enableOwnershipRLS(): Promise<void> {
    if (!db.supports_row_level_security) return;
    if (!this.rls_enabled) return;

    const schema = db.getTenantSchemaPrefix();
    const tbl = `${schema}"${sqlsanitize(this.name)}"`;

    const ownerUsing = await this.rlsOwnerUsing(schema);
    if (!ownerUsing) {
      await this.disableOwnershipRLS();
      throw new Error(
        `Cannot enable RLS on table "${this.name}": ownership formula could not be translated to a SQL expression`
      );
    }

    await db.query(`ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY`);
    await db.query(`ALTER TABLE ${tbl} FORCE ROW LEVEL SECURITY`);

    await db.query(`DROP POLICY IF EXISTS sc_rls_owner ON ${tbl}`);
    await db.query(`DROP POLICY IF EXISTS sc_rls_elevated ON ${tbl}`);
    await db.query(`DROP POLICY IF EXISTS sc_rls_elevated_write ON ${tbl}`);

    await db.query(`
      CREATE POLICY sc_rls_owner ON ${tbl}
      USING     (${ownerUsing})
      WITH CHECK (${ownerUsing})
    `);

    // Separate policies for read and write so the write threshold cannot
    // widen SELECT visibility via PG's OR-of-permissive-policies rule.
    const roleGuc = RLS_ROLE_GUC;
    await db.query(`
      CREATE POLICY sc_rls_elevated ON ${tbl}
      FOR SELECT
      USING     (${roleGuc} <= ${this.min_role_read})
    `);
    // PostgreSQL requires a separate CREATE POLICY per command.
    // INSERT: only WITH CHECK (no existing row to filter via USING).
    // UPDATE: both USING (filter old row) and WITH CHECK (validate new row).
    // DELETE: only USING (no new row, WITH CHECK not allowed).
    await db.query(`DROP POLICY IF EXISTS sc_rls_elevated_write_ins ON ${tbl}`);
    await db.query(`
      CREATE POLICY sc_rls_elevated_write_ins ON ${tbl}
      FOR INSERT
      WITH CHECK (${roleGuc} <= ${this.min_role_write})
    `);
    await this.createRlsModifyPolicies(tbl);
  }

  /**
   * (Re)create the elevated UPDATE and DELETE policies.
   * A role may only modify rows it does not own if it can both read and write
   * all rows (same rule as updateRow/deleteRows). PG only applies the SELECT
   * policy to UPDATE/DELETE when they read columns (e.g. in a WHERE clause),
   * so an unfiltered statement would otherwise bypass the read threshold.
   * @param tbl - schema-qualified, quoted table name
   */
  private async createRlsModifyPolicies(tbl: string): Promise<void> {
    const roleGuc = RLS_ROLE_GUC;
    await db.query(`DROP POLICY IF EXISTS sc_rls_elevated_write_upd ON ${tbl}`);
    await db.query(`DROP POLICY IF EXISTS sc_rls_elevated_write_del ON ${tbl}`);
    await db.query(`
      CREATE POLICY sc_rls_elevated_write_upd ON ${tbl}
      FOR UPDATE
      USING     (${roleGuc} <= ${this.min_role_modify_any})
      WITH CHECK (${roleGuc} <= ${this.min_role_modify_any})
    `);
    await db.query(`
      CREATE POLICY sc_rls_elevated_write_del ON ${tbl}
      FOR DELETE
      USING     (${roleGuc} <= ${this.min_role_modify_any})
    `);
  }

  /**
   * Recreate only the elevated UPDATE and DELETE policies of a table that
   * already has RLS policies, leaving the owner/SELECT/INSERT policies and
   * rls_enabled untouched. Used by migrations to upgrade existing policies.
   * @returns true if the policies were recreated, false if skipped
   */
  async refreshRlsModifyPolicies(): Promise<boolean> {
    if (!db.supports_row_level_security || !this.rls_enabled) return false;
    const schema = db.getTenantSchema();
    const { rows } = await db.query(
      `SELECT 1 FROM pg_policies
       WHERE schemaname = $1 AND tablename = $2
         AND policyname = 'sc_rls_elevated_write_del'`,
      [schema, this.name]
    );
    if (!rows.length) return false;
    const tbl = `${db.getTenantSchemaPrefix()}"${sqlsanitize(this.name)}"`;
    await this.createRlsModifyPolicies(tbl);
    return true;
  }

  /**
   * Drop RLS policies and disable RLS for this table.
   * No-op on SQLite.
   */
  async disableOwnershipRLS(): Promise<void> {
    if (!db.supports_row_level_security) return;
    const schema = db.getTenantSchemaPrefix();
    const tbl = `${schema}"${sqlsanitize(this.name)}"`;

    await db.query(`DROP POLICY IF EXISTS sc_rls_owner ON ${tbl}`);
    await db.query(`DROP POLICY IF EXISTS sc_rls_elevated ON ${tbl}`);
    await db.query(`DROP POLICY IF EXISTS sc_rls_elevated_write ON ${tbl}`);
    await db.query(`DROP POLICY IF EXISTS sc_rls_elevated_write_ins ON ${tbl}`);
    await db.query(`DROP POLICY IF EXISTS sc_rls_elevated_write_upd ON ${tbl}`);
    await db.query(`DROP POLICY IF EXISTS sc_rls_elevated_write_del ON ${tbl}`);
    await db.query(`ALTER TABLE ${tbl} DISABLE ROW LEVEL SECURITY`);
    if (this.id) await db.update("_sc_tables", { rls_enabled: false }, this.id);
  }

  /** True only when RLS can actually be enforced: flag set, PG, and inside a runWithTenant ALS context. */
  private canEnforceRls(): boolean {
    return (
      this.rls_enabled &&
      db.supports_row_level_security &&
      !!db.getRequestContext()
    );
  }

  /**
   * Run `fn` with GUCs set for `user` so RLS policies evaluate the right identity.
   * Uses SET LOCAL inside an existing transaction or exisitng client, or creates a dedicated client.
   * @param user - the user whose id and role_id are applied as GUCs; no-op if undefined
   * @param fn - the database operation to execute under the user's RLS context
   */
  private async withRlsUser<T>(
    user: AbstractUser | undefined,
    fn: () => Promise<T>
  ): Promise<T> {
    if (!this.canEnforceRls() || !user) return fn();
    const uid = String(user.id ?? 0);
    const rid = String(user.role_id ?? 100);
    const ctx = db.getRequestContext();
    if (ctx?.client) {
      await ctx.client.query(
        `SELECT set_config('app.current_user_id', $1, true)`,
        [uid]
      );
      await ctx.client.query(
        `SELECT set_config('app.current_user_role', $1, true)`,
        [rid]
      );
      return fn();
    }
    // No open transaction — use a dedicated client so session-level GUCs
    // don't leak to other pool connections.
    const client = await db.getClient();
    if (ctx) ctx.client = client;
    try {
      await client.query(
        `SELECT set_config('app.current_user_id', $1, false)`,
        [uid]
      );
      await client.query(
        `SELECT set_config('app.current_user_role', $1, false)`,
        [rid]
      );
      return await fn();
    } finally {
      let resetFailed = false;
      try {
        await client.query(`RESET app.current_user_id`);
      } catch (_) {
        resetFailed = true;
      }
      try {
        await client.query(`RESET app.current_user_role`);
      } catch (_) {
        resetFailed = true;
      }
      if (ctx) ctx.client = null;
      // If either RESET failed the connection has stale GUCs — destroy it
      // rather than returning it to the pool where the next caller would
      // inherit the previous user's identity.
      client.release(resetFailed || undefined);
    }
  }

  /**
   * Check if user is owner of row
   * @param user - user
   * @param row - table row
   * @returns {boolean}
   */
  is_owner(user: AbstractUser | undefined, row: Row): boolean {
    let use_user = (this.constructor as typeof Table).fixed_user || user;
    if (!use_user) return false;

    if (this.ownership_formula && this.fields) {
      const f = get_expression_function(this.ownership_formula, this.fields);
      return !!f(row, use_user);
    }
    const field_name = this.owner_fieldname();

    // users are owners of their own row in users table
    if (this.name === "users" && !field_name)
      return !!use_user.id && `${row?.id}` === `${use_user.id}`;

    return (
      typeof field_name === "string" &&
      (row[field_name] === use_user.id || row[field_name]?.id === use_user.id)
    );
  }

  /**
   * get Ownership options
   * user interface...
   */
  async ownership_options(): Promise<{ label: string; value: string }[]> {
    const fields = this.fields;

    //start with userfields
    const opts: { label: string; value: string }[] = fields
      .filter((f) => f.reftable_name === "users")
      .map((f) => ({ value: `${f.id}`, label: f.name }));

    const users = Table.findOne({ name: "users" });
    for (const ufield of users?.fields || []) {
      if (ufield.is_fkey && ufield.reftable_name === this.name) {
        opts.push({
          label: `users.${ufield.label} [Key to ${this.name}]`,
          value: `Fml:user.${ufield.name}===id /* users.${ufield.label} */`,
        });
      }
    }
    // inherit from all my fks if table has ownership
    for (const field of fields) {
      if (field.is_fkey && field.reftable_name) {
        const refTable = Table.findOne({ name: field.reftable_name });

        if (refTable?.ownership_field_id) {
          //todo find in table.fields so we dont hit db
          const ofield = await Field.findOne({
            id: refTable?.ownership_field_id,
          });
          if (ofield)
            opts.push({
              label: `Inherit ${field.label}`,
              value: `Fml:${field.name}?.${ofield.name}===user.id /* Inherit ${field.label} */`,
            });
        }
        if (refTable?.ownership_formula) {
          const refFml = removeComments(refTable.ownership_formula);
          if (refFml.startsWith("user.") && !refFml.includes(".includes(")) {
            for (const ufield of users?.fields || []) {
              if (
                ufield.is_fkey &&
                refFml.startsWith(`user.${ufield.name}===`)
              ) {
                const sides = refFml.split("===");
                const newFml = `${sides[0]}===${field.name}.${sides[1]}`;
                opts.push({
                  label: `Inherit ${field.label}`,
                  value: `Fml:${newFml} /* Inherit ${field.label} */`,
                });
              }
            }
          }
          if (refFml.endsWith("==user.id")) {
            const path = refTable.ownership_formula
              .replace("===user.id", "")
              .replace("==user.id", "")
              .split(/\??\./);
            const fldNms = new Set((refTable?.fields || []).map((f) => f.name));
            if (fldNms.has(path[0])) {
              opts.push({
                label: `Inherit ${field.label}`,
                value: `Fml:${field.name}?.${refFml} /* Inherit ${field.label} */`,
              });
            }
          }
          if (refFml.startsWith("user.") && refFml.includes(".includes(")) {
            const [_pre, post] = refFml.split(").includes(");
            const ref = post.substring(0, post.length - 1);
            if (ref === this.pk_name) {
              const fml = refFml.replace(
                `.includes(${this.pk_name})`,
                `.includes(${field.name})`
              );
              opts.push({
                label: `Inherit ${field.label}`,
                value: `Fml:${fml} /* Inherit ${field.label} */`,
              });
            } else {
              const fml = refFml.replace(
                `.includes(${ref})`,
                `.includes(${field.name}?.${ref})`
              );

              opts.push({
                label: `Inherit ${field.label}`,
                value: `Fml:${fml} /* Inherit ${field.label} */`,
              });
            }
          }
        }
      }
    }

    // get user groups
    const tables = await Table.find({}, { cached: true });
    for (const ugtable of tables) {
      if (ugtable.is_user_group) {
        // /user.usergroups_by_user.map(g=>g.group).includes(group)
        const ugfields = await ugtable.getFields();
        const ug_to_user = ugfields.find((f) => f.reftable_name === "users");
        if (!ug_to_user) continue;

        // direct field from user group to me
        const ug_to_me = ugfields.find((f) => f.reftable_name === this.name);
        if (ug_to_me) {
          opts.push({
            label: `In ${ugtable.name} user group by ${ug_to_me.label}`,
            value: `Fml:user.${sqlsanitize(ugtable.name)}_by_${
              ug_to_user.name
            }.map(g=>g.${ug_to_me.name}).includes(${
              this.pk_name
            }) /* User group ${ugtable.name} */`,
          });
        }

        // there is a field from this table to user group
        for (const field of fields) {
          if (field.is_fkey && field.reftable_name === ugtable.name) {
            //const to_me = ugfields.find((f) => f.reftable_name === "users");
            opts.push({
              label: `In ${ugtable.name} user group by ${field.label}`,
              value: `Fml:user.${ugtable.name}_by_${ug_to_user.name}.map(g=>g.${ugtable.pk_name}).includes(${field.name})`,
            });
          }
        }
      }
    }
    return opts;
  }

  /**
   * get sanitized name of table
   */
  get santized_name(): string {
    return sqlsanitize(this.name);
  }

  /**
   * extract primary key type name from fields
   * @param fields
   */
  private static pkSqlType(fields?: (FieldCfg | string)[]): {
    pk_type: string;
    pk_sql_type: string;
  } {
    let pk_type: string = "Integer";
    let pk_sql_type = db.serial_pk_sql_type;
    if (fields && Array.isArray(fields)) {
      const pk_field = fields.find?.(
        (f) => typeof f !== "string" && f?.primary_key
      );
      pk_type =
        (typeof pk_field === "string"
          ? pk_field
          : typeof pk_field?.type === "string"
            ? pk_field?.type
            : pk_field?.type?.name) || "Integer";
    }
    if (pk_type !== "Integer") {
      const type = getState()!.types[pk_type];
      if (!type)
        throw new Error(
          `Cannot find primary key type ${pk_type} in fields ${JSON.stringify(
            fields
          )}`
        );
      pk_sql_type = type.sql_name as string;
      if (type.primaryKey?.default_sql)
        pk_sql_type = `${type.sql_name} default ${type.primaryKey?.default_sql}`;
    }
    return { pk_type, pk_sql_type };
  }

  /**
   * Create table
   * @param name - table name
   * @param options - table fields
   * @param id - optional id, if set, no '_sc_tables' entry is inserted
   * @returns {Promise<Table>} table
   */
  static async create(
    name: string,
    options: SelectOptions | TablePack = {}, //TODO not selectoptions
    id?: number
  ): Promise<Table> {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");
    const { pk_type, pk_sql_type } = options.provider_name
      ? {}
      : Table.pkSqlType(options.fields);

    const schema = db.getTenantSchemaPrefix();
    // create table in database
    if (!options.provider_name)
      await db.query(
        `create table ${schema}"${sqlsanitize(
          name
        )}" (id ${pk_sql_type} primary key)`
      );
    // populate table definition row
    const tblrow = {
      name,
      versioned: options.versioned || false,
      has_sync_info: options.has_sync_info || false,
      min_role_read: options.min_role_read || 1,
      min_role_write: options.min_role_write || 1,
      ownership_field_id: options.ownership_field_id,
      ownership_formula: options.ownership_formula,
      rls_enabled: !!(options as TablePack).rls_enabled,
      system_rows: !!(options as TablePack).system_rows,
      description: options.description || "",
      provider_name: options.provider_name,
      provider_cfg: options.provider_cfg,
      updated_at: new Date(),
    };
    let pk_fld_id;
    if (!id) {
      // insert table definition into _sc_tables
      id = await db.insert("_sc_tables", tblrow);
      // add primary key column ID
      if (!options.provider_name) {
        pk_fld_id = await db.insert("_sc_fields", {
          table_id: id,
          name: "id",
          label: "ID",
          type: pk_type,
          attributes: {},
          required: true,
          is_unique: true,
          primary_key: true,
        });
      }
    }
    // create table
    //const provider = getState()!.table_providers[tbl.provider_name];
    //provider.get_table(tbl.provider_cfg, tbl);
    const fields = options?.provider_name
      ? [] //TODO look up
      : [
          new Field({
            type: pk_type,
            name: "id",
            label: "ID",
            primary_key: true,
            required: true,
            is_unique: true,
            table_id: id,
            id: pk_fld_id,
          }),
        ];
    const table = new Table({
      ...tblrow,
      id,
      fields,
    });

    // create table history
    if (table?.versioned) await table.create_history_table();
    // create sync info
    if (table.has_sync_info) await table.create_sync_info_table();
    // refresh tables cache
    //limited refresh if we do not have a client
    if (!db.getRequestContext()?.client) await Table.state_refresh(true);

    if (table.provider_name) {
      const provider = getState()!.table_providers[table.provider_name];
      if ((provider as any)?.on_create)
        await (provider as any)?.on_create(table);
      return table.to_provided_table() as Table;
    }
    return table;
  }

  /**
   * Create the table structure
   * generates a CREATE TABLE cmd with all field and runs it
   * TODO field defaults for pg
   * @param table
   */
  static async createInDb(table: Table): Promise<void> {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    // engine-specific CREATE TABLE DDL (this path is used by the mobile
    // sqlite backend; postgres/mysql create tables via migrations)
    const is_sqlite = db.driverName === "sqlite";
    const schema = db.getTenantSchemaPrefix();
    const { pk_sql_type } = Table.pkSqlType(table.fields);
    const columnDefs = [`id ${pk_sql_type} primary key`];
    for (const f of table.fields) {
      if (f.primary_key) continue;
      if (!f.calculated || f.stored) {
        if (typeof f.attributes.default === "undefined") {
          columnDefs.push(
            `"${sqlsanitize(f.name)}" ${f.sql_type} ${
              f.required ? `not null ${is_sqlite ? 'default ""' : ""}` : ""
            }`
          );
        } else if (is_sqlite) {
          columnDefs.push(
            ` ${sqlsanitize(f.name)}  ${f.sql_type} ${
              f.required
                ? `not null default ${JSON.stringify(f.attributes.default)}`
                : ""
            } `
          );
        } else {
          // TODO pg (only sqlite for the mobile app)
        }
      }
    }
    const sql = `CREATE TABLE ${schema}"${sqlsanitize(
      table.name
    )}" ( ${columnDefs.join(", ")})`;
    await db.query(sql);
  }

  /**
   * Drop current table
   * @param only_forget boolean - if true that only
   * @returns {Promise<void>}
   */
  // tbd check all other tables related to table description
  async delete(only_forget: boolean = false): Promise<void> {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    const schema = db.getTenantSchemaPrefix();
    await this.update({ ownership_field_id: null });

    // drop table
    if (!only_forget)
      await db.query(
        `drop table if exists ${schema}"${sqlsanitize(this.name)}"`
      );
    // delete tag entries from _sc_tag_entries
    await db.deleteWhere("_sc_tag_entries", { table_id: this.id });
    // delete fields
    await db.deleteWhere("_sc_fields", { table_id: this.id });
    // delete table description
    await db.deleteWhere("_sc_tables", { id: this.id });
    // delete versioned table
    if (this.versioned)
      await db.query(
        `drop table if exists ${schema}"${sqlsanitize(this.name)}__history"`
      );
    //limited refresh if we do not have a client
    if (!db.getRequestContext()?.client) await Table.state_refresh(true);
  }

  /***
   * Get Table SQL Name
   * @type {string}
   */
  get sql_name(): string {
    return `${db.getTenantSchemaPrefix()}"${sqlsanitize(this.name)}"`;
  }

  /**
   * Reset Sequence
   */
  async resetSequence() {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    const fields = this.fields;
    const pk = fields.find((f) => f.primary_key);
    if (!pk) {
      throw new Error("Unable to find a field with a primary key.");
    }

    if (
      db.reset_sequence &&
      instanceOfType(pk.type) &&
      pk.type.name === "Integer"
    )
      await db.reset_sequence(this.name, this.pk_name);
  }

  /**
   * Role threshold at or below which a user may update or delete any row
   * (not only owned rows): the user must be allowed to both read and write
   * all rows; otherwise ownership is enforced. Used by deleteRows (updateRow
   * applies the same rule inline) and by the RLS UPDATE/DELETE policies.
   */
  private get min_role_modify_any(): number {
    return Math.min(this.min_role_read, this.min_role_write);
  }

  /**
   * update Where with Ownership
   * @param where
   * @param fields
   * @param user
   * @param forRead true for read access, "delete" for row deletion,
   *   falsy for other write access
   */
  updateWhereWithOwnership(
    where: Where,
    user?: AbstractUser,
    forRead?: boolean | "delete"
  ): { notAuthorized?: boolean } | undefined {
    let use_user = (this.constructor as typeof Table).fixed_user || user;

    const role = use_user?.role_id;
    const min_role =
      forRead === "delete"
        ? this.min_role_modify_any
        : forRead
          ? this.min_role_read
          : this.min_role_write;
    if (
      role &&
      role > min_role &&
      ((!this.ownership_field_id && !this.ownership_formula) || role === 100)
    )
      return { notAuthorized: true };
    if (
      use_user &&
      role &&
      role < 100 &&
      role > min_role &&
      this.ownership_field_id
    ) {
      const owner_field = this.fields.find(
        (f) => f.id === this.ownership_field_id
      );
      if (!owner_field)
        throw new Error(`Owner field in table ${this.name} not found`);
      mergeIntoWhere(where, {
        [owner_field.name]: use_user.id,
      });
    } else if (
      use_user &&
      role &&
      role < 100 &&
      role > min_role &&
      this.ownership_formula
    ) {
      try {
        mergeIntoWhere(where, this.ownership_formula_where(use_user));
      } catch (e) {
        //ignore, ownership formula is too difficult to merge with where
        // TODO user groups
      }
    }
  }

  private async addDeleteSyncInfo(
    ids: Row[],
    timestamp: Date,
    ownerFieldName?: string | null,
    ownershipFormula?: string | null
  ): Promise<void> {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    // Top-level keys referenced by the formula (strip join path suffixes,
    // drop "user"). Stored in owner_fields so is_owner() can re-evaluate later.
    const formulaTopKeys: string[] | null = ownershipFormula
      ? [
          ...new Set(
            [...freeVariables(ownershipFormula)]
              .map((v) => v.split(/[.Ⱶ]/)[0])
              .filter((v) => v !== "user")
          ),
        ]
      : null;

    await db.tryCatchInTransaction(
      async () => {
        if (ids.length > 0) {
          const schema = db.getTenantSchemaPrefix();
          const pkName = this.pk_name || "id";
          if (isNode()) {
            const pkVals = ids.map((row) => String(row[pkName]));
            if (db.supports_array_param_in) {
              await db.query(
                `delete from ${schema}"${db.sqlsanitize(
                  this.name
                )}_sync_info" where ref = ANY($1::text[])`,
                [pkVals]
              );
            } else {
              const ph = pkVals.map((_, i) => `$${i + 1}`).join(",");
              await db.query(
                `delete from ${schema}"${db.sqlsanitize(
                  this.name
                )}_sync_info" where ref in (${ph})`,
                pkVals
              );
            }
            const tsParam = timestamp.valueOf() / 1000.0;
            const insertParams: any[] = [tsParam];
            const valueClauses = pkVals.map((pkVal, i) => {
              const ownerVal = ownerFieldName
                ? (ids[i][ownerFieldName] ?? null)
                : null;
              const ownerFieldsVal =
                formulaTopKeys && formulaTopKeys.length > 0
                  ? JSON.stringify(
                      Object.fromEntries(
                        formulaTopKeys.map((k) => [k, ids[i][k] ?? null])
                      )
                    )
                  : null;
              insertParams.push(pkVal);
              insertParams.push(ownerVal);
              insertParams.push(ownerFieldsVal);
              return `(${syncTextParam(`$${insertParams.length - 2}`)}, ${syncTsExpr(
                "$1"
              )}, true, $${insertParams.length - 1}, $${insertParams.length})`;
            });
            await db.query(
              `insert into ${schema}"${db.sqlsanitize(
                this.name
              )}_sync_info" (ref, last_modified, deleted, owner_id, owner_fields)
              values ${valueClauses.join(",")}`,
              insertParams
            );
          } else {
            const pkVals = ids.map((row) => String(row[pkName]));
            await db.query(
              `update "${db.sqlsanitize(this.name)}_sync_info"
           set deleted = true, modified_local = true
           where ref in (${pkVals.map(sqlTextLiteral).join(",")})`
            );
          }
        }
      },
      (e: Error) => {
        nsState.getState()!.log(2, `Error in addDeleteSyncInfo: ${e.message}`);
      }
    );
  }

  /**
   * Delete rows from table. The first argument is a where expression indicating the conditions for the rows to be deleted
   *
   * @example
   * ```
   * // delete all books where author = "Friedrich Nietzsche"
   * await Table.findOne({name: "books"}).deleteRows({author: "Friedrich Nietzsche"})
   * ```
   *
   * @param where - condition
   * @param user - optional user, if null then no authorization will be checked
   * @returns
   */
  async deleteRows(
    where: Where,
    user?: AbstractUser,
    noTrigger?: boolean,
    resultCollector?: any
  ) {
    let use_user = (this.constructor as typeof Table).fixed_user || user;
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");
    return this.withRlsUser(use_user, async () => {
      //Fast truncate if user is admin and where is blank
      const cfields = await Field.find(
        { reftable_name: this.name },
        { cached: true }
      );
      if (
        (!use_user || use_user?.role_id === 1) &&
        Object.keys(where).length == 0 &&
        db.truncate &&
        noTrigger &&
        !cfields.length
      ) {
        let done = false;
        await db.tryCatchInTransaction(async () => {
          await db.truncate(this.name);
          done = true;
        });
        if (done) return;
      }

      // get triggers on delete
      const triggers = await Trigger.getTableTriggers("Delete", this);
      const fields = this.fields;

      const ownerFieldName: string | null = (() => {
        if (!this.has_sync_info || !this.ownership_field_id) return null;
        const f = fields?.find((f) => f.id === this.ownership_field_id);
        return f?.name ?? null;
      })();

      if (
        !this.canEnforceRls() &&
        this.updateWhereWithOwnership(where, use_user, "delete")?.notAuthorized
      ) {
        const state = nsState.getState()!;
        state.log(4, `Not authorized to deleteRows in table ${this.name}.`);
        return;
      }
      this.normalise_fkey_values(where);
      const calc_agg_fields = await Field.find(
        {
          calculated: true,
          stored: true,
          expression: "__aggregation",
          attributes: { json: { table: this.name } },
        },
        { cached: true }
      );
      // Ownership formula must be re-checked on each row to be deleted when
      // the user may not delete all rows (the where merge is best-effort).
      const checkFormulaOwnership = !!(
        !this.canEnforceRls() &&
        use_user &&
        use_user.role_id > this.min_role_modify_any &&
        this.ownership_formula
      );
      // Join fields needed to evaluate ownership_formula and to snapshot its
      // values into sync_info. Computed once here; used either via the
      // existing rows fetch (if it runs) or via a separate minimal fetch in
      // the else branch below.
      const ownershipJoinFields: JoinFields = {};
      if (
        (this.has_sync_info || checkFormulaOwnership) &&
        this.ownership_formula
      ) {
        add_free_variables_to_joinfields(
          freeVariables(this.ownership_formula),
          ownershipJoinFields,
          fields
        );
      }

      let rows: any;
      if (calc_agg_fields.length || checkFormulaOwnership) {
        rows = await this.getJoinedRows({
          where,
          forUser: use_user,
          forPublic: use_user?.role_id === 100,
          joinFields: ownershipJoinFields,
        });
        if (checkFormulaOwnership)
          rows = rows.filter((row: Row) => this.is_owner(use_user, row));
      }

      const deleteFileFields = fields.filter(
        (f) => f.type === "File" && f.attributes?.also_delete_file
      );
      const deleteFiles: Array<File> = [];
      if ((triggers.length > 0 || deleteFileFields.length > 0) && !noTrigger) {
        if (!rows)
          rows = await this.getJoinedRows({
            where,
            forUser: use_user,
            forPublic: use_user?.role_id === 100,
          });
        for (const trigger of triggers) {
          for (const row of rows) {
            // run triggers on delete
            if (trigger.haltOnOnlyIf?.(row, use_user)) continue;
            const runres = await trigger.run!(row, { user: use_user });

            if (runres && resultCollector)
              mergeActionResults(resultCollector, runres);
          }
        }
        if (isNode()) {
          for (const deleteFile of deleteFileFields) {
            for (const row of rows) {
              if (row[deleteFile.name]) {
                const file = await File.findOne({
                  filename: row[deleteFile.name],
                });
                deleteFiles.push(file!);
              }
            }
          }
        }
      }
      await db.tryCatchInTransaction(
        async () => {
          if (rows) {
            const pkIds = rows.map((r: GenObj) => r[this.pk_name]);
            if (db.supports_large_bind_lists) {
              await db.deleteWhere(this.name, {
                [this.pk_name]: { in: pkIds },
              });
            } else {
              await db.query(
                `delete from "${db.sqlsanitize(
                  this.name
                )}" where "${db.sqlsanitize(this.pk_name)}" in (${pkIds.join(
                  ","
                )})`
              );
            }
            for (const row of rows)
              await this.auto_update_calc_aggregations(row);
            if (this.has_sync_info) {
              const dbTime = await db.time();
              await this.addDeleteSyncInfo(
                rows,
                dbTime,
                ownerFieldName,
                this.ownership_formula
              );
            }
          } else {
            let preDeleteRows: any[] | null = null;
            if (this.has_sync_info) {
              if (this.ownership_formula) {
                // ownership_formula: fetch all fields (including join fields) so
                // addDeleteSyncInfo can snapshot them into owner_fields.
                preDeleteRows = await this.getJoinedRows({
                  where,
                  joinFields: ownershipJoinFields,
                });
              } else {
                // Simple case: fetch only the pk (and owner field if present).
                const selectFields = ownerFieldName
                  ? [this.pk_name, ownerFieldName]
                  : [this.pk_name];
                preDeleteRows = await db.select(this.name, where, {
                  fields: selectFields,
                });
              }
            }

            await db.deleteWhere(this.name, where);
            if (this.has_sync_info && preDeleteRows) {
              const dbTime = await db.time();
              await this.addDeleteSyncInfo(
                preDeleteRows,
                dbTime,
                ownerFieldName,
                this.ownership_formula
              );
            }
          }
          //if (fields.find((f) => f.primary_key)) await this.resetSequence();
          for (const file of deleteFiles) {
            await file.delete();
          }
        },
        (e: any) => {
          if (+e.code == 23503 && e.table) {
            const table = Table.findOne(e.table);
            const field = table?.fields.find(
              (f) =>
                f.reftable_name === this.name && f.attributes.fkey_error_msg
            );
            // TODO there could in theory be multiple key fields onto this table.
            // check if e.constraint matches tableName_fieldName_fkey. if yes that is field
            if (field) throw new Error(field.attributes.fkey_error_msg);
            else throw e;
          } else throw e;
        }
      );
      if (this.has_sync_info) {
        const state = nsState.getState()!;
        if (state.pushHelper) state.pushHelper.queuePushSync();
      }
    });
  }

  /**
   * Returns row with only fields that can be read from db (readFromDB flag)
   * @param row
   * @returns {*}
   */
  private readFromDB(row: Row): Row {
    if (this.fields) {
      for (const f of this.fields) {
        if (f.type && instanceOfType(f.type) && f.type.readFromDB)
          row[f.name] = f.type.readFromDB(row[f.name], f);
      }
    }
    return row;
  }

  /**
   * Get one row from the table in the database. The matching row will be returned in a promise - use await to read the value.
   * If no matching rule can be found, null will be returned. If more than one row matches, the first found row
   * will be returned.
   *
   * The first argument to get row is a where-expression With the conditions the returned row should match.
   *
   * The second document is optional and is an object that can modify the search. This is mainly useful
   * in case there is more than one matching row for the where-expression in the first argument and you
   * want to give an explicit order. For example, use `{orderBy: "name"}` as the second argument to pick
   * the first row by the name field, ordered ascending. `{orderBy: "name", orderDesc: true}` to order by name,
   * descending
   *
   * This is however rare and usually getRow is run with a single argument of a
   * Where expression that uniquely determines the row to return, if it exisits.
   *
   * @example
   * ```
   * const bookTable = Table.findOne({name: "books"})
   *
   *
   * // get the row in the book table with id = 5
   * const myBook = await bookTable.getRow({id: 5})
   *
   * // get the row for the last book published by Leo Tolstoy
   * const myBook = await bookTable.getRow({author: "Leo Tolstoy"}, {orderBy: "published", orderDesc: true})
   * ```
   *
   * @param where
   * @param selopts
   * @returns {Promise<null|*>}
   */
  /**
   * A relation filter (inSelectWithLevels, from a view embedded or linked
   * through a relation) is an SQL subquery along the relation path. SQL can't
   * run it when an external or provided table is on the path, or is the table
   * being queried (forProvidedTable). Then look the path up step by step and
   * replace the filter with the key values it selects. Changes where in place.
   * @param where filter to resolve
   * @param forProvidedTable the filter is for an external or provided table:
   *   always resolve, and give one value as a plain value, which every provider
   *   understands
   * @returns true if a resolved filter selects nothing, so there are no rows
   */
  static async resolveRelationFilters(
    where: Where | undefined,
    forProvidedTable: boolean = false
  ): Promise<boolean> {
    if (!where) return false;
    const isProvided = (t: any) => !!(t?.external || t?.provider_name);
    // rows of table where col is one of values
    const rowsWhereIn = async (table: any, col: string, values: any[]) => {
      const distinct = [
        ...new Set(values.filter((v) => v !== null && v !== undefined)),
      ];
      if (!distinct.length || !table) return [];
      if (!isProvided(table))
        return await table.getRows({ [col]: { in: distinct } });
      const rows = [];
      for (const v of distinct)
        rows.push(...(await table.getRows({ [col]: v })));
      return rows;
    };
    // the values the subquery selects, as in db-common's inSelectWithLevels
    const levelValues = async (levels: any[], levelWhere: Where) => {
      const pkOf = (level: any) => level.pk_name || "id";
      const first = Table.findOne({ name: levels[0].table });
      let rows: Row[] = first ? await first.getRows(levelWhere) : [];
      if (levels.length === 1) return rows.map((r: Row) => r[pkOf(levels[0])]);
      for (let i = 1; i < levels.length; i++) {
        const { table, fkey, inboundKey, ref_name } = levels[i];
        const isLast = i === levels.length - 1;
        if (fkey && isLast) return rows.map((r: Row) => r[fkey]);
        const levelTable = Table.findOne({ name: table });
        rows = fkey
          ? await rowsWhereIn(
              levelTable,
              pkOf(levels[i]),
              rows.map((r: Row) => r[fkey])
            )
          : await rowsWhereIn(
              levelTable,
              inboundKey,
              rows.map((r: Row) => r[ref_name || "id"])
            );
        if (isLast) return rows.map((r: Row) => r[pkOf(levels[i])]);
      }
      return [];
    };
    let noRows = false;
    for (const [k, v] of Object.entries(where)) {
      const conds = Array.isArray(v) ? v : [v];
      if (!conds.some((c: any) => c?.inSelectWithLevels)) continue;
      const resolved = [];
      for (const cond of conds) {
        const sel = cond?.inSelectWithLevels;
        if (
          !sel ||
          !(
            forProvidedTable ||
            sel.joinLevels.some((l: any) =>
              isProvided(Table.findOne({ name: l.table }))
            )
          )
        ) {
          resolved.push(cond);
          continue;
        }
        const values = [
          ...new Set(await levelValues(sel.joinLevels, sel.where)),
        ];
        if (!values.length) noRows = true;
        resolved.push(
          forProvidedTable && values.length === 1 ? values[0] : { in: values }
        );
      }
      where[k] =
        Array.isArray(v) && !(forProvidedTable && resolved.length === 1)
          ? resolved
          : resolved[0];
    }
    return noRows;
  }

  async getRow(
    where: Where = {},
    selopts: SelectOptions & ForUserRequest = {}
  ): Promise<Row | null> {
    // covers explicit null too, not just undefined (mobile API can send null)
    where = where || {};
    await Table.resolveRelationFilters(where);
    const fields = this.fields;
    const { forUser, forPublic, ...selopts1 } = selopts;
    const use_forUser =
      (this.constructor as typeof Table).fixed_user || forUser;

    const role = use_forUser ? use_forUser.role_id : forPublic ? 100 : null;
    const ownershipJoinFields: JoinFields = {};
    if (
      !this.canEnforceRls() &&
      role &&
      role > this.min_role_read &&
      this.ownership_formula
    )
      add_free_variables_to_joinfields(
        freeVariables(this.ownership_formula),
        ownershipJoinFields,
        fields
      );
    const includePrimaryKeyForOwnership =
      !db.isSQLite &&
      Object.keys(ownershipJoinFields).length > 0 &&
      !!selopts1.fields &&
      !selopts1.fields.includes(this.pk_name);
    return this.withRlsUser(use_forUser, async () => {
      this.normalise_fkey_values(where);
      const row = await db.selectMaybeOne(
        this.name,
        where,
        this.processSelectOptions({
          ...selopts1,
          fields: includePrimaryKeyForOwnership
            ? [...(selopts1.fields || []), this.pk_name]
            : selopts1.fields,
        })
      );
      if (!row || !this.fields) return null;
      if (!this.canEnforceRls() && role && role > this.min_role_read) {
        //check ownership
        if (forPublic) return null;
        else if (this.ownership_field_id) {
          const owner_field = fields.find(
            (f) => f.id === this.ownership_field_id
          );
          if (!owner_field)
            throw new Error(`Owner field in table ${this.name} not found`);
          if (row[owner_field.name] !== (use_forUser as AbstractUser).id)
            return null;
        } else if (this.ownership_formula || this.name === "users") {
          if (Object.keys(ownershipJoinFields).length) {
            const joinedRow = await this.getJoinedRow({
              where: { [this.pk_name]: row[this.pk_name] },
              forUser: use_forUser,
              ignore_errors: selopts.ignore_errors,
            });
            if (!joinedRow) return null;
          } else if (!this.is_owner(use_forUser, row)) return null;
        } else return null; //no ownership
      }
      const result = apply_calculated_fields(
        [this.readFromDB(this.parse_json_fields(row))],
        this.fields
      )[0];
      if (includePrimaryKeyForOwnership) delete result[this.pk_name];
      return result;
    });
  }

  /**
   * Get all matching rows from the table in the database.
   *
   * The arguments are the same as for getRow. The first argument is where-expression with the conditions to match,
   * and the second argument is an optional object and allows you to set ordering and limit options. Keywords that
   * can be used in the second argument are orderBy, orderDesc, limit and offset.
   *
   * getRows will return an array of rows matching the where-expression in the first argument, wrapped in a Promise
   * (use await to read the array).
   *
   * @example
   * ```
   * const bookTable = Table.findOne({name: "books"})
   *
   * // get the rows in the book table with author = "Henrik Pontoppidan"
   * const myBooks = await bookTable.getRows({author: "Henrik Pontoppidan"})
   *
   * // get the 3 most recent books written by "Henrik Pontoppidan" with more than 500 pages
   * const myBooks = await bookTable.getRows({author: "Henrik Pontoppidan", pages: {gt: 500}}, {orderBy: "published", orderDesc: true})
   * ```
   *
   * @param where
   * @param selopts
   * @returns {Promise<void>}
   */
  async getRows(
    where: Where = {},
    selopts: SelectOptions & ForUserRequest = {}
  ): Promise<Row[]> {
    // covers explicit null too, not just undefined (mobile API can send null)
    where = where || {};
    await Table.resolveRelationFilters(where);
    const fields = this.fields;
    if (!this.fields) return [];
    const { forUser, forPublic, ...selopts1 } = selopts;
    const use_forUser =
      (this.constructor as typeof Table).fixed_user || forUser;
    const role = use_forUser ? use_forUser.role_id : forPublic ? 100 : null;
    const ownershipJoinFields: JoinFields = {};
    if (
      !this.canEnforceRls() &&
      role &&
      role > this.min_role_read &&
      this.ownership_formula &&
      !selopts.disable_ownership_postqfilter
    )
      add_free_variables_to_joinfields(
        freeVariables(this.ownership_formula),
        ownershipJoinFields,
        fields
      );
    const includePrimaryKeyForOwnership =
      !db.isSQLite &&
      Object.keys(ownershipJoinFields).length > 0 &&
      !!selopts1.fields &&
      !selopts1.fields.includes(this.pk_name);
    return this.withRlsUser(use_forUser, async () => {
      if (
        !this.canEnforceRls() &&
        role &&
        this.updateWhereWithOwnership(
          where,
          use_forUser || { role_id: 100 },
          true
        )?.notAuthorized
      ) {
        return [];
      }
      this.normalise_fkey_values(where);
      let rows = await db.select(
        this.name,
        where,
        this.processSelectOptions({
          ...selopts1,
          fields: includePrimaryKeyForOwnership
            ? [...(selopts1.fields || []), this.pk_name]
            : selopts1.fields,
        })
      );
      if (!this.canEnforceRls() && role && role > this.min_role_read) {
        //check ownership
        if (forPublic) return [];
        else if (this.ownership_field_id) {
          //already dealt with by changing where
        } else if (this.ownership_formula || this.name === "users") {
          if (!selopts?.disable_ownership_postqfilter) {
            if (Object.keys(ownershipJoinFields).length && rows.length) {
              const ownedPrimaryKeys = new Set<Value>();
              const primaryKey = this.pk_name;
              for (let offset = 0; offset < rows.length; offset += 500) {
                const batch = rows.slice(offset, offset + 500);
                const joinedRows = await this.getJoinedRows({
                  where: {
                    [primaryKey]: {
                      in: batch.map((row: Row) => row[primaryKey]),
                    },
                  },
                  forUser: use_forUser,
                  ignore_errors: selopts.ignore_errors,
                });
                joinedRows.forEach((row: Row) =>
                  ownedPrimaryKeys.add(row[primaryKey])
                );
              }
              rows = rows.filter((row: Row) =>
                ownedPrimaryKeys.has(row[primaryKey])
              );
            } else {
              rows = rows.filter((row: Row) => this.is_owner(use_forUser, row));
            }
          }
        } else return []; //no ownership
      }
      const result = apply_calculated_fields(
        rows.map((r: Row) => this.readFromDB(this.parse_json_fields(r))),
        this.fields,
        !!selopts.ignore_errors
      );
      if (includePrimaryKeyForOwnership)
        result.forEach((row: Row) => delete row[this.pk_name]);
      return result;
    });
  }

  processSelectOptions(
    selopts: SelectOptions & ForUserRequest = {}
  ): SelectOptions & ForUserRequest {
    if (
      typeof selopts?.orderBy === "object" &&
      "operator" in selopts?.orderBy &&
      typeof selopts.orderBy.operator === "string"
    ) {
      const field = this.getField(selopts.orderBy.field);
      if (!instanceOfType(field?.type)) return selopts;
      const operator =
        field?.type?.distance_operators?.[selopts.orderBy.operator];
      selopts.orderBy.operator = operator;
    }
    return selopts;
  }

  /**
   * Count the number of rows in db table. The argument is a where-expression with conditions the
   * counted rows should match. countRows returns the number of matching rows wrapped in a promise.
   *
   * @example
   * ```
   * const bookTable = Table.findOne({name: "books"})
   *
   * // Count the total number of rows in the books table
   * const totalNumberOfBooks = await bookTable.countRows({})
   *
   * // Count the number of books where the cover_color field has the value is "Red"
   * const numberOfRedBooks = await bookTable.countRows({cover_color: "Red"})
   *
   * // Count number of books with more than 500 pages
   * const numberOfLongBooks = await bookTable.countRows({pages: {gt: 500}})
   * ```
   *
   * If `forUser` or `forPublic` is given, only rows that user may read are counted.
   * Ownership formulas that cannot be converted to a where-expression are not applied.
   * @param where
   * @param opts
   * @returns {Promise<number>}
   */
  async countRows(
    where?: Where,
    opts?: SelectOptions & ForUserRequest
  ): Promise<number> {
    const use_forUser =
      (this.constructor as typeof Table).fixed_user || opts?.forUser;
    const { forUser, forPublic, ...selopts } = opts || {};
    const role = use_forUser ? use_forUser.role_id : forPublic ? 100 : null;
    await Table.resolveRelationFilters(where);
    return this.withRlsUser(use_forUser, async () => {
      const useWhere: Where = { ...(where || {}) };
      if (
        !this.canEnforceRls() &&
        role &&
        this.updateWhereWithOwnership(
          useWhere,
          use_forUser || { role_id: 100 },
          true
        )?.notAuthorized
      )
        return 0;
      this.normalise_fkey_values(useWhere);
      return await db.count(this.name, useWhere, selopts);
    });
  }

  /**
   * Return distinct Values for column in table
   * ????
   * @param fieldnm
   * @returns {Promise<Object[]>}
   */
  async distinctValues(
    fieldnm: string,
    whereObj?: Where,
    user?: AbstractUser
  ): Promise<any[]> {
    const use_user = (this.constructor as typeof Table).fixed_user || user;
    return this.withRlsUser(use_user, async () => {
      const useWhere = { ...(whereObj || {}) };
      if (
        !this.canEnforceRls() &&
        use_user &&
        use_user.role_id > this.min_role_read &&
        !(this.ownership_field_id || this.ownership_formula)
      ) {
        return [];
      }
      if (
        !this.canEnforceRls() &&
        use_user &&
        use_user.role_id > this.min_role_read &&
        (this.ownership_field_id || this.ownership_formula)
      ) {
        this.updateWhereWithOwnership(useWhere, use_user, true);
      }
      if (Object.keys(useWhere).length) {
        const { where, values } = mkWhere(useWhere, db.isSQLite);
        const res = await db.query(
          `select distinct "${db.sqlsanitize(fieldnm)}" from ${
            this.sql_name
          } ${where} order by "${db.sqlsanitize(fieldnm)}" limit 1000`,
          values
        );
        return res.rows.map((r: Row) => r[fieldnm]);
      } else {
        const res = await db.query(
          `select distinct "${db.sqlsanitize(fieldnm)}" from ${
            this.sql_name
          } order by "${db.sqlsanitize(fieldnm)}" limit 1000`
        );
        return res.rows.map((r: Row) => r[fieldnm]);
      }
    });
  }

  /**
   *
   */
  private storedExpressionJoinFields() {
    let freeVars: Set<string> = new Set([]);
    for (const f of this.fields!)
      if (f.calculated && f.stored && f.expression)
        freeVars = new Set([...freeVars, ...freeVariables(f.expression)]);
    const joinFields = {};
    add_free_variables_to_joinfields(freeVars, joinFields, this.fields);
    return joinFields;
  }

  /**
   * Update a single row in the table database.
   *
   * The first two arguments are mandatory. The first is an object with the new values to set in the row.
   * The second argument is the value of the primary key of the row to update. Typically this is the id
   * field of an existing row object
   *
   * @example
   * ```
   * const bookTable = Table.findOne({name: "books"})
   *
   * // get the row in the book table for Moby Dick
   * const moby_dick = await bookTable.getRow({title: "Moby Dick"})
   *
   * // Update the read field to true and the rating field to 5
   * await bookTable.updateRow({read: true, rating: 5}, moby_dick.id)
   *
   * // if you want to update more than one row, you must first retrieve all the rows and
   * // then update them individually
   *
   * const allBooks = await bookTable.getRows()
   * for(const book of allBooks) {
   *   await bookTable.updateRow({price: book.price*0.8}, book.id)
   * }
   * ```
   * @param v_in - columns with values to update
   * @param id - id value
   * @param user - user
   * @param noTrigger
   * @param resultCollector
   * @param restore_of_version
   * @param syncTimestamp
   * @param additionalTriggerValues
   * @param autoRecalcIterations
   * @param extraArgs
   * @returns
   */
  async updateRow(
    v_in: Row,
    id_in: PrimaryKeyValue | Row,
    user?: AbstractUser,
    noTrigger?:
      | boolean
      | {
          noTrigger?: boolean;
          resultCollector?: object;
          restore_of_version?: number;
          syncTimestamp?: Date;
          additionalTriggerValues?: Row;
          autoRecalcIterations?: number;
          extraArgs?: any;
        },
    resultCollector?: object,
    restore_of_version?: number,
    syncTimestamp?: Date,
    additionalTriggerValues?: Row,
    autoRecalcIterations?: number,
    extraArgs?: any
  ): Promise<string | void> {
    let use_user = (this.constructor as typeof Table).fixed_user || user;
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");
    return this.withRlsUser(use_user, async () => {
      // migrating to options arg
      if (typeof noTrigger === "object") {
        const extraOptions = noTrigger;
        resultCollector = extraOptions.resultCollector;
        restore_of_version = extraOptions.restore_of_version;
        syncTimestamp = extraOptions.syncTimestamp;
        additionalTriggerValues = extraOptions.additionalTriggerValues;
        autoRecalcIterations = extraOptions.autoRecalcIterations;
        noTrigger = extraOptions.noTrigger;
        extraArgs = extraOptions.extraArgs;
      }

      if (typeof autoRecalcIterations === "number" && autoRecalcIterations > 5)
        return;
      let existing: Row | undefined | null;
      let changedFromCalc = new Set([]);
      let v = { ...v_in };
      if (typeof id_in === "undefined")
        throw new Error(
          this.name + " updateRow called without primary key value"
        );
      if (id_in === null)
        throw new Error(
          this.name + " updateRow called with null as primary key value"
        );

      const composite_pk_names = this.composite_pk_names;
      const id: PrimaryKeyValue | Row = composite_pk_names
        ? id_in
        : typeof id_in === "object"
          ? id_in[this.pk_name]
          : id_in;
      //these may have changed
      let changedFieldNames = new Set([
        ...Object.keys(v_in),
        ...this.fields.filter((f) => f.calculated).map((f) => f.name),
      ]);
      const fields = this.fields;
      const pk_name = this.pk_name;
      const role = use_user?.role_id;
      const state = nsState.getState()!;
      let stringified = false;
      const sqliteJsonCols = !isNode()
        ? {
            jsonCols: this.fields
              .filter(
                (f) => typeof f.type !== "string" && f.type?.name === "JSON"
              )
              .map((f) => f.name),
          }
        : {};

      // normalise id passed from expanded join field

      this.normalise_fkey_values(v);

      let joinFields = {} as JoinFields;
      if (fields.some((f: Field) => f.calculated && f.stored)) {
        joinFields = this.storedExpressionJoinFields();
      }
      const getExisting = async () => {
        if (!existing)
          existing = await this.getJoinedRow({
            where: { [pk_name]: id },
            forUser: use_user,
            joinFields,
          });
      };
      if (this.ownership_formula)
        add_free_variables_to_joinfields(
          freeVariables(this.ownership_formula),
          joinFields,
          fields
        );
      if (
        use_user &&
        role &&
        (role > this.min_role_write || role > this.min_role_read)
      ) {
        if (role === 100) return "Not authorized"; //no possibility of ownership
        if (this.ownership_field_id) {
          const owner_field = fields.find(
            (f) => f.id === this.ownership_field_id
          );
          if (!owner_field)
            throw new Error(`Owner field in table ${this.name} not found`);
          if (v[owner_field.name] && v[owner_field.name] != use_user.id) {
            state.log(
              4,
              `Not authorized to updateRow in table ${this.name}. ${use_user.id} does not match owner field in updates`
            );
            return "Not authorized";
          }

          //need to check existing
          await getExisting();
          if (!existing || existing?.[owner_field.name] !== use_user.id) {
            state.log(
              4,
              `Not authorized to updateRow in table ${this.name}. ${use_user.id} does not match owner field in exisiting`
            );
            return "Not authorized";
          }
        }
        if (this.ownership_formula) {
          await getExisting();

          if (!existing || !this.is_owner(use_user, existing)) {
            state.log(
              4,
              `Not authorized to updateRow in table ${
                this.name
              }. User does not match formula: ${JSON.stringify(use_user)}`
            );
            return "Not authorized";
          }
        }
        if (!this.ownership_field_id && !this.ownership_formula) {
          state.log(
            4,
            `Not authorized to updateRow in table ${this.name}. No ownership`
          );
          return "Not authorized";
        }
      }
      if (this.constraints.filter((c) => c.type === "Formula").length) {
        await getExisting();
        const newRow = { ...existing, ...v };
        let constraint_check = this.check_table_constraints(newRow);
        if (constraint_check) return constraint_check;
      }
      if (use_user && fields.some((f) => f.attributes?.min_role_write)) {
        await getExisting();
        let field_write_check = this.check_field_write_role(
          v,
          use_user,
          existing as Row
        );

        if (field_write_check) return field_write_check;
      }

      //check validation here
      if (Trigger.hasTableTriggers("Validate", this)) {
        if (!existing)
          existing = await this.getJoinedRow({
            where: { [pk_name]: id },
            forUser: use_user,
            joinFields,
          });
        const valResCollector = resultCollector || {};
        await Trigger.runTableTriggers(
          "Validate",
          this,
          { ...(additionalTriggerValues || {}), ...existing, ...v },
          valResCollector,
          use_user,
          { old_row: existing, updated_fields: v_in, ...(extraArgs || {}) }
        );
        if ("error" in valResCollector) return valResCollector.error as string;
        if ("set_fields" in valResCollector)
          Object.assign(v, valResCollector.set_fields);
      }
      this.strip_non_stored_calculated(v);

      if (fields.some((f: Field) => f.calculated && f.stored)) {
        //if any freevars are join fields, update row in db first
        const freeVarFKFields = new Set(
          Object.values(joinFields).map((jf: JoinField) => jf.ref)
        );
        let need_to_update = Object.keys(v_in).some((k) =>
          freeVarFKFields.has(k)
        );
        existing = await this.getJoinedRow({
          where: { [pk_name]: id },
          forUser: use_user,
          joinFields,
        });
        let updated;
        if (need_to_update) {
          state.log(
            6,
            `Updating ${this.name} because calculated fields: ${JSON.stringify(
              v
            )}, id=${id}`
          );
          this.prepare_row_for_writing(v);
          stringified = true;
          await db.update(this.name, v, id, {
            pk_name,
            ...sqliteJsonCols,
          });
          updated = await this.getJoinedRow({
            where: { [pk_name]: id },
            forUser: use_user,
            joinFields,
          });
        }

        let calced = await apply_calculated_fields_stored(
          need_to_update ? updated || {} : { ...existing, ...v_in },
          this.fields,
          this,
          use_user
        );

        for (const f of fields)
          if (f.calculated && f.stored) {
            if (
              typeof f.type !== "string" &&
              f.type?.name === "JSON" &&
              stringified &&
              db.json_write_needs_stringify
            ) {
              v[f.name] = JSON.stringify(calced[f.name]);
            } else v[f.name] = calced[f.name];
          }
      }

      if (this.versioned) {
        const existing1 = await db.selectOne(this.name, { [pk_name]: id });
        if (!existing) existing = existing1;
        await this.insert_history_row({
          ...existing1,
          ...v,
          [pk_name]: id,
          _version: {
            next_version_by_id: id,
            pk_name,
          },
          _time: new Date(),
          _userid: use_user?.id,
          _restore_of_version: restore_of_version || null,
        });
      }
      if (typeof existing === "undefined") {
        const triggers = await Trigger.getTableTriggers("Update", this);
        if (triggers.length > 0)
          existing = await this.getJoinedRow({
            where: { [pk_name]: id },
            forUser: use_user,
            joinFields,
          });
      }
      state.log(6, `Updating ${this.name}: ${JSON.stringify(v)}, id=${id}`);
      if (!stringified) this.prepare_row_for_writing(v);
      const really_changed_field_names: Set<string> = existing
        ? new Set(Object.keys(v).filter((k) => v[k] !== (existing as Row)[k]))
        : changedFieldNames;
      let keyChanged = false;
      for (const fnm of really_changed_field_names || []) {
        const field = this.getField(fnm);
        if (field?.is_fkey) {
          keyChanged = true;
          break;
        }
      }
      if (!existing && really_changed_field_names.size && keyChanged)
        existing = await this.getJoinedRow({
          where: { [pk_name]: id },
          forUser: use_user,
          joinFields,
        });
      await db.update(this.name, v, id, { pk_name, ...sqliteJsonCols });

      if (this.has_sync_info) {
        const oldInfo = await this.latestSyncInfo(id as PrimaryKeyValue);
        if (oldInfo && !oldInfo.deleted)
          await this.updateSyncInfo(
            id as PrimaryKeyValue,
            v,
            oldInfo.last_modified,
            syncTimestamp
          );
        else await this.insertSyncInfo(id as PrimaryKeyValue, v, syncTimestamp);
        if (state.pushHelper) state.pushHelper.queuePushSync();
      }
      const newRow = { ...existing, ...v, [pk_name]: id };
      if (really_changed_field_names.size > 0) {
        await this.auto_update_calc_aggregations(
          newRow,
          !existing,
          (autoRecalcIterations || 0) + 1,
          really_changed_field_names,
          keyChanged
        );
        if (existing && keyChanged)
          await this.auto_update_calc_aggregations(
            existing,
            !existing,
            (autoRecalcIterations || 0) + 1,
            really_changed_field_names,
            keyChanged
          );
      }

      if (!noTrigger) {
        await Trigger.runTableTriggers(
          "Update",
          this,
          { ...(additionalTriggerValues || {}), ...newRow },
          resultCollector,
          role === 100 ? undefined : use_user,
          { old_row: existing, updated_fields: v_in, ...(extraArgs || {}) }
        );
      }
    });
  }

  static async analyze_all_indexed_tables() {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    const tables = await Table.find({}, { cached: true });
    const schemaPrefix = db.getTenantSchemaPrefix();

    for (const table of tables)
      if (table.constraints.some((c) => c.type === "Index"))
        await db.query(`analyze ${schemaPrefix}"${sqlsanitize(table.name)}";`);
  }

  async insert_history_row(v0: Row, retry = 0) {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    // sometimes there is a race condition in history inserts
    // https://dba.stackexchange.com/questions/212580/concurrent-transactions-result-in-race-condition-with-unique-constraint-on-inser
    // solution: retry 3 times, if fails run with on conflict do nothing

    //legacy workaround: delete calc fields which may be in row
    const calcFields = this.fields.filter((f) => f.calculated && !f.stored);
    const v1 = { ...v0 };
    calcFields.forEach((f) => {
      // delete v1[f.name];
    });
    // users__history has no such column, but sqlite rows may still have it.
    if (this.name === "users") delete v1.last_mobile_login;

    this.prepare_row_for_writing(v1);

    const id = await db.insert(this.name + "__history", v1, {
      onConflictDoNothing: true,
      pk_name: this.pk_name,
    });
    if (!id && retry <= 3) await this.insert_history_row(v1, retry + 1);
  }

  async latestSyncInfo(id: PrimaryKeyValue): Promise<Row | null> {
    const rows = await this.latestSyncInfos([id]);
    return rows?.length === 1 ? rows[0] : null;
  }

  async latestSyncInfos(ids: PrimaryKeyValue[]): Promise<Row[] | null> {
    return await db.tryCatchInTransaction(
      async () => {
        const schema = db.getTenantSchemaPrefix();
        // engine-specific SQL: postgres uses `= ANY(array-param)`; sqlite has no
        // array params; mysql expands to `ref in ($1,$2,...)`.
        const isSqlite = db.isSQLite;
        const strIds = ids.map((id) => String(id));
        const groupedFrom = (refClause: string) => `
  SELECT s.last_modified, s.ref, s.updated_fields
  FROM ${schema}"${db.sqlsanitize(this.name)}_sync_info" s
  JOIN (
    SELECT
      ref,
      MAX(last_modified) AS last_modified
    FROM ${schema}"${db.sqlsanitize(this.name)}_sync_info"
    WHERE ${refClause}
    GROUP BY ref
  ) m
    ON s.ref = m.ref
   AND s.last_modified = m.last_modified`;
        let sql: string;
        let params: any[];
        if (isSqlite) {
          sql = `
  SELECT MAX(last_modified) "last_modified", ref
  FROM ${schema}"${db.sqlsanitize(this.name)}_sync_info"
  GROUP BY ref HAVING ref = ($1)`;
          params = strIds;
        } else if (!db.supports_array_param_in) {
          const ph = strIds.map((_, i) => `$${i + 1}`).join(",");
          sql = groupedFrom(`ref in (${ph})`);
          params = strIds;
        } else {
          sql = groupedFrom(`ref = ANY ($1)`);
          params = [strIds];
        }
        const result = await db.query(sql, params);
        return result.rows;
      },
      (e: Error) => {
        nsState.getState()!.log(2, `Error in latestSyncInfos: ${e.message}`);
        return null;
      }
    );
  }

  private async insertSyncInfo(
    id: PrimaryKeyValue,
    updates: Row,
    syncTimestamp?: Date
  ) {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    await db.tryCatchInTransaction(
      async () => {
        const schema = db.getTenantSchemaPrefix();
        if (isNode()) {
          const timestamp = syncTimestamp ? syncTimestamp : await db.time();
          const fieldTimestamps: any = {};
          for (const k of Object.keys(updates).filter(
            (key) => key !== this.pk_name
          )) {
            fieldTimestamps[k] = timestamp;
          }

          await db.query(
            `insert into ${schema}"${db.sqlsanitize(
              this.name
            )}_sync_info" (ref, last_modified, updated_fields)
            values(
              ${syncTextParam("$1")},
              ${syncTsExpr("$2")},
              ${syncJsonParam("$3")}
            )`,
            [id, timestamp.valueOf() / 1000.0, JSON.stringify(fieldTimestamps)]
          );
        } else {
          await db.query(
            `insert into "${db.sqlsanitize(this.name)}_sync_info"
         (ref, modified_local, deleted)
         values(${sqlTextLiteral(id)}, true, false)`
          );
        }
      },
      (e: Error) => {
        nsState.getState()!.log(2, `Error in insertSyncInfo: ${e.message}`);
      }
    );
  }

  private async updateSyncInfo(
    id: PrimaryKeyValue,
    v: Row,
    oldLastModified: Date,
    syncTimestamp?: Date | number
  ) {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    await db.tryCatchInTransaction(
      async () => {
        const schema = db.getTenantSchemaPrefix();
        // engine-specific sync SQL (postgres date_trunc/to_timestamp/jsonb vs
        // sqlite). A new backend needs its own variant here.
        if (db.driverName !== "sqlite") {
          const timestamp = syncTimestamp
            ? new Date(syncTimestamp)
            : await db.time();
          const fieldTimestamps: any = {};
          for (const k of Object.keys(v).filter(
            (key) => key !== this.pk_name
          )) {
            fieldTimestamps[k] = timestamp;
          }
          const mergedUpdatedFields = db.jsonMergeExpr("updated_fields", "$4");
          await db.query(
            `update ${schema}"${db.sqlsanitize(this.name)}_sync_info"
            set
              last_modified=${syncTsExpr("$1")},
              updated_fields = ${mergedUpdatedFields}
            where
              ref=${syncTextParam("$2")} and last_modified = ${syncTsMatchExpr(
                "$3"
              )}`,
            [
              timestamp.valueOf() / 1000.0,
              id,
              oldLastModified.valueOf() / 1000.0,
              JSON.stringify(fieldTimestamps),
            ]
          );
        } else {
          await db.query(
            `update "${db.sqlsanitize(
              this.name
            )}_sync_info" set modified_local = true
         where ref = ${sqlTextLiteral(id)} and last_modified = $1`,
            [oldLastModified ? oldLastModified.valueOf() : null]
          );
        }
      },
      (e: Error) => {
        nsState.getState()!.log(2, `Error in updateSyncInfo: ${e.message}`);
      }
    );
  }

  /**
   * Try to Update row
   * @param v
   * @param id
   * @param _userid
   * @param resultCollector
   * @returns {Promise<{error}|{success: boolean}>}
   */
  async tryUpdateRow(
    v: Row,
    id: PrimaryKeyValue,
    user?: AbstractUser,
    resultCollector?: object,
    extraArgs?: any
  ): Promise<ResultMessage> {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    let use_user = (this.constructor as typeof Table).fixed_user || user;
    try {
      const maybe_err = await this.updateRow(v, id, use_user, {
        noTrigger: false,
        resultCollector,
        extraArgs,
      });
      if (typeof maybe_err === "string") return { error: maybe_err };
      else return { success: true };
    } catch (e) {
      return {
        error: this.normalise_error_message((e as ErrorObj).message),
        errorObj: e as Error,
      };
    }
  }

  /**
   * ????
   * @param id
   * @param field_name
   * @returns {Promise<void>}
   */
  async toggleBool(
    id: PrimaryKeyValue,
    field_name: string,
    user?: AbstractUser
  ): Promise<void> {
    let use_user = (this.constructor as typeof Table).fixed_user || user;
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    const row = await this.getRow({ [this.pk_name]: id });
    if (row)
      await this.updateRow({ [field_name]: !row[field_name] }, id, use_user);
  }

  delete_url(row: Row, moreQuery?: string) {
    const comppk = this.composite_pk_names;
    if (!comppk)
      return `/delete/${this.name}/${encodeURIComponent(row[this.pk_name])}${
        moreQuery ? `?${moreQuery}` : ""
      }`;
    else
      return `/delete/${this.name}?${comppk
        .map(
          (pknm) =>
            `${encodeURIComponent(pknm)}=${encodeURIComponent(row[pknm])}`
        )
        .join("&")}${moreQuery ? `&${moreQuery}` : ""}`;
  }

  get composite_pk_names(): string[] | null {
    const pkFields = this.fields?.filter((f: Field) => f.primary_key);
    if (pkFields.length < 2) return null;
    return pkFields.map((f) => f.name);
  }

  /**
   * Get primary key field name
   * @type {string}
   */
  get pk_name(): string {
    const pkField = this.fields?.find((f: Field) => f.primary_key)?.name;
    if (!pkField) {
      throw new Error(`A primary key field is mandatory (Table ${this.name})`);
    }
    return pkField;
  }

  get pk_type(): Type {
    const pkField = this.fields?.find((f: Field) => f.primary_key);
    if (!pkField) {
      throw new Error(`A primary key field is mandatory (Table ${this.name})`);
    }
    if (!instanceOfType(pkField.type)) {
      throw new Error(
        `A primary key field must have a type (Table ${this.name})`
      );
    }
    return pkField.type;
  }

  /**
   * Check table constraints against a row object. Will return a string With an error message if the
   * table constraints are violated, `undefined` if the row does not violate any constraints
   *
   * @param row
   */

  check_table_constraints(row0: Row): string | undefined {
    const row = { ...row0 };
    this.fields.forEach((f) => {
      if (typeof row[f.name] === "undefined") row[f.name] = null;
    });

    const fmls = this.constraints
      .filter((c) => c.type === "Formula")
      .map((c) => c.configuration);
    for (const { formula, errormsg } of fmls) {
      if (!eval_expression(formula, row, undefined, "Contraint formula"))
        return errormsg;
    }
    return undefined;
  }

  /**
   *
   * @param row
   * @param user
   */
  private check_field_write_role(
    row: Row,
    user: AbstractUser,
    existing: Row
  ): string | undefined {
    let use_user = (this.constructor as typeof Table).fixed_user || user;
    for (const field of this.fields) {
      if (
        typeof row[field.name] !== "undefined" &&
        field.attributes?.min_role_write &&
        use_user.role_id > +field.attributes?.min_role_write &&
        row[field.name] != existing[field.name]
      )
        return "Not authorized";
    }
    return undefined;
  }

  // non-stored calculated fields have no database column
  private strip_non_stored_calculated(v_in: Row) {
    for (const field of this.fields)
      if (field.calculated && !field.stored && field.name in v_in) {
        nsState
          .getState()
          ?.log(
            4,
            `Ignoring value for non-stored calculated field ${field.name} in table ${this.name}`
          );
        delete v_in[field.name];
      }
  }

  private normalise_fkey_values(v_in: Row | Where) {
    for (const field of this.fields)
      if (
        field.is_fkey &&
        v_in[field.name] &&
        typeof v_in[field.name] === "object"
      ) {
        //get pkey
        const pk = Table.findOne({ name: field.reftable_name })?.pk_name;
        if (pk && v_in[field.name][pk]) v_in[field.name] = v_in[field.name][pk];
      }
  }

  async run_trigger(
    trigger_name: string,
    row: Row,
    user?: AbstractUser,
    extraArgs?: GenObj
  ): Promise<any> {
    let use_user = (this.constructor as typeof Table).fixed_user || user;
    const trigger = Trigger.findOne({ name: trigger_name });
    return await trigger!.runWithoutRow({
      row,
      user: use_user,
      ...(extraArgs || {}),
    });
  }

  /**
   * Insert row into the table. By passing in the user as
   * the second argument, it will check write rights. If a user object is not
   * supplied, the insert goes ahead without checking write permissions.
   *
   * Returns the primary key value of the inserted row.
   *
   * This will throw an exception if the row
   * does not conform to the table constraints. If you would like to insert a row
   * with a function that can return an error message, use {@link Table.tryInsertRow} instead.
   *
   * @example
   * ```
   * await Table.findOne("People").insertRow({ name: "Jim", age: 35 })
   * ```
   *
   * @param v_in
   * @param user
   * @param resultCollector
   * @param noTrigger
   * @param syncTimestamp
   * @returns
   */
  async insertRow(
    v_in0: Row,
    user?: AbstractUser,
    resultCollector?: object,
    noTrigger?: boolean,
    syncTimestamp?: Date
  ): Promise<any> {
    let use_user = (this.constructor as typeof Table).fixed_user || user;
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");
    return this.withRlsUser(use_user, async () => {
      const v_in = { ...v_in0 };
      const fields = this.fields;
      const pk_name = this.pk_name;
      const joinFields = this.storedExpressionJoinFields();
      if (this.ownership_formula)
        add_free_variables_to_joinfields(
          freeVariables(this.ownership_formula),
          joinFields,
          fields
        );
      let v: Row, id;
      const state = nsState.getState()!;
      const sqliteJsonCols = !isNode()
        ? {
            jsonCols: this.fields
              .filter(
                (f) => typeof f.type !== "string" && f.type?.name === "JSON"
              )
              .map((f) => f.name),
          }
        : {};

      this.normalise_fkey_values(v_in);

      if (
        !this.canEnforceRls() &&
        use_user &&
        use_user.role_id > this.min_role_write
      ) {
        if (this.ownership_field_id) {
          const owner_field = fields.find(
            (f) => f.id === this.ownership_field_id
          );
          if (!owner_field)
            throw new Error(`Owner field in table ${this.name} not found`);
          if (v_in[owner_field.name] != use_user.id) {
            state.log(
              4,
              `Not authorized to insertRow in table ${this.name}. ${use_user.id} does not match owner field`
            );

            return;
          }
        }
        if (!this.ownership_field_id && !this.ownership_formula) {
          state.log(
            4,
            `Not authorized to insertRow in table ${this.name}. No ownership.`
          );
          return;
        }
      }
      let constraint_check = this.check_table_constraints(v_in);
      if (constraint_check) throw new Error(constraint_check);
      if (use_user) {
        let field_write_check = this.check_field_write_role(v_in, use_user, {});
        if (field_write_check) return field_write_check;
      }
      //check validate here based on v_in
      const valResCollector: ResultType = resultCollector || {};
      await Trigger.runTableTriggers(
        "Validate",
        this,
        { ...v_in },
        valResCollector,
        use_user
      );
      if ("error" in valResCollector) return valResCollector; //???
      if ("set_fields" in valResCollector)
        Object.assign(v_in, valResCollector.set_fields);

      // Apply expression defaults for fields not provided or left null by the caller
      for (const field of fields) {
        if (
          !field.primary_key &&
          field.attributes?.default_expression &&
          (!(field.name in v_in) || v_in[field.name] == null)
        ) {
          try {
            const exprFn = get_async_expression_function(
              field.attributes.default_expression,
              fields,
              {}
            );
            v_in[field.name] = await exprFn(v_in, use_user);
          } catch (_e) {
            state.log(
              4,
              `Error applying default_expression for field ${field.name}: ${
                (_e as Error).message
              }`
            );
          }
        }
      }
      this.strip_non_stored_calculated(v_in);

      // On mobile (SQLite), PKs with a client-side default (e.g. UUID via the
      // uuid-type plugin's default_js) must be generated before the insert.
      if (!isNode() && v_in[pk_name] == null) {
        const pkField = fields?.find((f) => f.primary_key && !f.is_fkey);
        const defaultJs = (pkField?.type as any)?.primaryKey?.default_js;
        if (typeof defaultJs === "function") {
          v_in[pk_name] = defaultJs();
        }
      }

      if (
        Object.keys(joinFields).length > 0 ||
        fields.some((f) => f.expression === "__aggregation")
      ) {
        state.log(
          6,
          `Inserting ${this.name} because join fields: ${JSON.stringify(v_in)}`
        );
        this.prepare_row_for_writing(v_in);
        id = await db.insert(this.name, v_in, { pk_name, ...sqliteJsonCols });
        // db.insert returns SQLite rowid, not the PK for non-integer PK types
        if (!isNode() && v_in[pk_name] != null) id = v_in[pk_name];
        let existing = await this.getJoinedRows({
          where: { [pk_name]: id },
          joinFields,
          forUser: use_user,
        });
        if (!existing?.[0]) {
          //failed ownership test
          if (id) await db.deleteWhere(this.name, { [pk_name]: id });
          state.log(
            4,
            `Not authorized to insertRow in table ${this.name}. Inserted row not retrieved.`
          );
          return;
        }

        let calced = await apply_calculated_fields_stored(
          existing[0],
          fields,
          this,
          use_user
        );
        v = { ...v_in };

        for (const f of fields)
          if (f.calculated && f.stored) v[f.name] = calced[f.name];
        state.log(
          6,
          `Updating ${this.name} because join fields: ${JSON.stringify(v_in)}`
        );
        await db.update(this.name, v, id, { pk_name, ...sqliteJsonCols });
      } else {
        v = await apply_calculated_fields_stored(v_in, fields, this, use_user);
        this.prepare_row_for_writing(v);
        state.log(6, `Inserting ${this.name} row: ${JSON.stringify(v)}`);
        id = await db.insert(this.name, v, { pk_name, ...sqliteJsonCols });
        // db.insert returns SQLite rowid, not the PK for non-integer PK types
        if (!isNode() && v[pk_name] != null) id = v[pk_name];
      }
      if (
        use_user &&
        use_user.role_id > this.min_role_write &&
        this.ownership_formula
      ) {
        let existing = await this.getJoinedRow({
          where: { [pk_name]: id },
          joinFields,
          forUser: use_user,
        });

        if (!existing || !this.is_owner(use_user, existing)) {
          await this.deleteRows({ [pk_name]: id });
          state.log(
            4,
            `Not authorized to insertRow in table ${
              this.name
            }. User does not match formula: ${JSON.stringify(use_user)}`
          );
          return;
        }
      }
      if (this.versioned)
        await this.insert_history_row({
          ...v,
          [pk_name]: id,
          _version: {
            next_version_by_id: id,
            pk_name,
          },
          _userid: use_user?.id,
          _time: new Date(),
        });

      if (this.has_sync_info) {
        await db.tryCatchInTransaction(
          async () => {
            if (isNode()) {
              // sync_info for insert
              const schemaPrefix = db.getTenantSchemaPrefix();
              const tsParam =
                (syncTimestamp ? syncTimestamp : await db.time()).valueOf() /
                1000.0;
              await db.query(
                `insert into ${schemaPrefix}"${db.sqlsanitize(
                  this.name
                )}_sync_info"
              (ref, last_modified) values(${syncTextParam("$1")}, ${syncTsExpr(
                "$2"
              )})`,
                [id, tsParam]
              );
            } else {
              await db.query(
                `insert into "${db.sqlsanitize(this.name)}_sync_info"
           (last_modified, ref, modified_local, deleted)
           values(NULL, ${sqlTextLiteral(id)}, true, false)`
              );
            }
          },
          (e: Error) => {
            state.log(
              2,
              `Error inserting sync info for table ${this.name}: ${e.message}`
            );
          }
        );
        if (state.pushHelper) state.pushHelper.queuePushSync();
      }
      const newRow = { [pk_name]: id, ...v };
      await this.auto_update_calc_aggregations(newRow);
      if (!noTrigger) {
        apply_calculated_fields([newRow], this.fields);
        await Trigger.runTableTriggers(
          "Insert",
          this,
          newRow,
          resultCollector,
          use_user
        );
      }
      return id;
    });
  }

  private async auto_update_calc_aggregations(
    v0: Row,
    refetch?: boolean,
    iterations: number = 1,
    changedFields?: Set<string>,
    keyChanged: boolean = false
  ) {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    const state = nsState.getState()!;
    const pk_name = this.pk_name;
    state.log(
      6,
      `auto_update_calc_aggregations table=${this.name} id=${
        v0[pk_name]
      } iters=${iterations}${
        changedFields ? ` changedFields=${[...(changedFields || [])]}` : ""
      }`
    );
    if (iterations > 5) return;
    const calc_agg_fields = await Field.find(
      {
        calculated: true,
        stored: true,
        expression: "__aggregation",
        attributes: { json: { table: this.name } },
      },
      { cached: true }
    );
    const calc_join_agg_fields = await Field.find(
      {
        calculated: true,
        stored: true,
        expression: "__aggregation",
        attributes: { json: { table: { ilike: `->${this.name}` } } },
      },
      { cached: true }
    );

    let v = v0;
    if (refetch && (calc_agg_fields.length || calc_join_agg_fields.length)) {
      v = (await this.getJoinedRow({
        where: { [pk_name]: v0[pk_name] },
      })) as Row;
    }

    //track which rows in which tables are updated
    const updated: { [k: string]: Set<PrimaryKeyValue> } = {};

    for (const calc_field of calc_agg_fields) {
      const agg_field_name = calc_field.attributes.agg_field.split("@")[0];
      if (changedFields && !changedFields.has(agg_field_name) && !keyChanged)
        continue;

      const refTable = Table.findOne({ id: calc_field.table_id });
      if (!refTable || !v[calc_field.attributes.ref]) continue;
      const val0 = v[calc_field.attributes.ref];
      const val = typeof val0 === "object" ? val0[pk_name] : val0;
      const rows = await refTable?.getRows({
        [refTable.pk_name]: val,
      });
      if (!updated[refTable.name]) updated[refTable.name] = new Set();

      for (const row of rows) {
        if (!updated[refTable.name].has(row[refTable.pk_name])) {
          updated[refTable.name].add(row[refTable.pk_name]);
          await refTable?.updateRow?.(
            {},
            row[refTable.pk_name],
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            iterations + 1
          );
        }
      }
    }
    for (const calc_field of calc_join_agg_fields) {
      const [joinField, thisName] = calc_field.attributes.table.split("->");
      const agg_field_name = calc_field.attributes.agg_field.split("@")[0];

      if (changedFields && !changedFields.has(agg_field_name)) continue;

      const refTable = Table.findOne({ id: calc_field.table_id });

      if (!refTable || !v[calc_field.attributes.ref]) continue;

      const val0 = v[calc_field.attributes.ref];
      const val = typeof val0 === "object" ? val0[pk_name] : val0;

      const rows = await refTable?.getRows({
        [joinField]: val,
      });
      if (!updated[refTable.name]) updated[refTable.name] = new Set();

      for (const row of rows || []) {
        if (!updated[refTable.name].has(row[refTable.pk_name])) {
          updated[refTable.name].add(row[refTable.pk_name]);
          await refTable?.updateRow?.(
            {},
            row[refTable.pk_name],
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            iterations + 1
          );
        }
      }
    }

    // expressions involving joinfields. uses attribute set by
    // Field.set_calc_joinfields
    const stored_fields = await Field.find(
      {
        calculated: true,
        stored: true,
      },
      { cached: true }
    );
    for (const field of stored_fields) {
      if (!field.attributes.calc_joinfields) continue;
      const matchings = field.attributes.calc_joinfields.filter(
        (jf: CalcJoinfield) => jf.targetTable === this.name
      );
      if (!matchings.length) continue;
      const refTable =
        (field.table as Table) || Table.findOne({ id: field.table_id });
      if (!updated[refTable.name]) updated[refTable.name] = new Set();

      for (const matching of matchings) {
        //console.log({ matching, changedFields });
        if (
          changedFields &&
          matching.targetField &&
          !changedFields.has(matching.targetField)
        )
          continue;
        if (matching.through?.length === 1) {
          // select readings where patient_id.favbook = v.id
          // select reftable where field.through[0] = v.id
          const rows = await refTable!.getRows({
            [matching.field]: {
              inSelect: {
                table: matching.throughTable[0],
                field: Table.findOne(matching.throughTable[0])?.pk_name || "id",
                tenant: db.supports_multiple_schemas
                  ? db.getTenantSchema()
                  : undefined,
                where: { [matching.through[0]]: v[this.pk_name] },
              },
            },
          });
          for (const row of rows)
            if (!updated[refTable.name].has(row[refTable.pk_name])) {
              updated[refTable.name].add(row[refTable.pk_name]);
              await refTable?.updateRow?.(
                {},
                row[refTable.pk_name],
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                iterations + 1
              );
            }
        } else {
          //no through
          const rows = await refTable!.getRows({
            [matching.field]: v[this.pk_name],
          });
          for (const row of rows) {
            if (!updated[refTable.name].has(row[refTable.pk_name])) {
              updated[refTable.name].add(row[refTable.pk_name]);
              await refTable?.updateRow?.(
                {},
                row[refTable.pk_name],
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                iterations + 1
              );
            }
          }
        }
      }
    }
  }

  /**
   * Try to Insert row
   * @param v
   * @param _userid
   * @param resultCollector
   * @returns {Promise<{error}|{success: *}>}
   */
  async tryInsertRow(
    v: Row,
    user?: AbstractUser,
    resultCollector?: object
  ): Promise<
    { error: string; errorObj?: Error } | { success: PrimaryKeyValue }
  > {
    let use_user = (this.constructor as typeof Table).fixed_user || user;
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    try {
      const id = await this.insertRow(v, use_user, resultCollector);
      if (!id) return { error: "Not authorized" };
      if (id?.includes?.("Not authorized")) return { error: id };
      if (id?.error) return id;
      return { success: id };
    } catch (e) {
      await nsState.getState()!.log(5, e);
      return {
        error: this.normalise_error_message((e as ErrorObj).message),
        errorObj: e as Error,
      };
    }
  }

  /**
   *
   * @param msg
   */
  normalise_error_message(msg: string): string {
    let fieldnm: string = "";
    const lower = msg.toLowerCase();
    if (
      lower.includes("unique constraint") ||
      (lower.includes("duplicate entry") && lower.includes("for key"))
    ) {
      fieldnm = db.parseUniqueConstraintError(msg, this.name);
      if (fieldnm) {
        const field = this.fields.find((f) => f.name === fieldnm);
        if (field?.attributes?.unique_error_msg)
          return field?.attributes?.unique_error_msg;
        else {
          const tc_unique = this.constraints.find((c) => {
            if (c.type !== "Unique") return false;
            const conNm = db.uniqueConstraintFieldsKey(
              c.configuration.fields,
              this.name
            );
            return c.configuration.errormsg && conNm === fieldnm;
          });

          if (tc_unique) return tc_unique.configuration.errormsg;
          return `Duplicate value for unique field: ${field?.label || fieldnm}`;
        }
      }
    }
    return msg;
  }

  /**
   * Get Fields list for table
   * @returns {Promise<Field[]>}
   */
  getFields(): Field[] {
    return this.fields;
  }

  /**
   * get foreign keys, without the 'File' type
   * @returns array of FK Fields
   */
  getForeignKeys(): Field[] {
    return this.fields.filter((f) => f.is_fkey && f.type !== "File");
  }

  /**
   * Get a field, possibly by relation
   * @returns {Promise<Field | undefined>}
   */
  getField(path: string): Field | undefined {
    const fields = this.fields;
    if (typeof path !== "string") {
      // Prevent type confusion if not a string
      return undefined;
    }
    const hasDot = path.includes(".");
    const hasHalfH = path.includes("Ⱶ");
    if (path.includes("->")) {
      const joinPath = path.split(".");
      const tableName = joinPath[0];
      const joinTable = Table.findOne({ name: tableName });
      if (!joinTable)
        throw new Error(`The table '${tableName}' does not exist.`);
      const joinedField = joinPath[1].split("->")[1];
      const fields = joinTable.getFields();
      return fields.find((f) => f.name === joinedField);
    } else if (hasDot || hasHalfH) {
      //TODO the recusive implementation in json_list_to_external_table is better
      const keypath = path.split(hasDot ? "." : "Ⱶ");
      let field,
        theFields = fields;
      for (let i = 0; i < keypath.length; i++) {
        const refNm = keypath[i];
        field = theFields.find((f) => f.name === refNm);
        if (!field || !field.reftable_name) break;
        const table = Table.findOne({ name: field.reftable_name });
        if (!table) break;
        theFields = table.fields;
      }
      return field;
    } else return fields.find((f) => f.name === path);
  }

  /**
   * Create history table
   * @returns {Promise<void>}
   */
  // todo create function that returns history table name for table
  private async create_history_table(): Promise<void> {
    const schemaPrefix = db.getTenantSchemaPrefix();

    const fields = [...this.fields];
    if (this.name === "users")
      fields.push(
        new Field({ name: "password", type: "String" }),
        new Field({ name: "reset_password_token", type: "String" }),
        new Field({ name: "reset_password_expiry", type: "Date" }),
        new Field({ name: "language", type: "String" }),
        new Field({ name: "disabled", type: "Bool" }),
        new Field({ name: "api_token", type: "String" }),
        new Field({ name: "verification_token", type: "String" }),
        new Field({ name: "verified_on", type: "Date" })
      );
    const flds = fields
      .filter((f) => !f.calculated || f.stored)
      .map((f: Field) => `,"${sqlsanitize(f.name)}" ${f.sql_bare_type}`);
    const pk = fields.find((f) => f.primary_key)?.name;
    if (!pk) {
      throw new Error("Unable to find a field with a primary key.");
    }

    // create history table
    await db.query(
      `create table ${schemaPrefix}"${sqlsanitize(this.name)}__history" (
          _version integer,
          _time ${db.millis_timestamp_sql_type},
          _restore_of_version integer,
          _userid integer
          ${flds.join("")}
          ${this.name === "users" ? `,_attributes ${db.json_sql_type}` : ""}
          ,PRIMARY KEY("${pk}", _version)
          );`
    );
  }

  private async create_sync_info_table(): Promise<void> {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    await db.tryCatchInTransaction(
      async () => {
        const schemaPrefix = db.getTenantSchemaPrefix();
        const fields = this.fields;
        const pk = fields.find((f) => f.primary_key)?.name;
        if (!pk) {
          throw new Error("Unable to find a field with a primary key.");
        }
        await db.query(
          `create table ${schemaPrefix}"${sqlsanitize(this.name)}_sync_info" (
            ref ${db.indexable_text_sql_type} not null,
            last_modified ${db.millis_timestamp_sql_type},
            deleted boolean default false,
            updated_fields ${db.json_sql_type},
            owner_id integer,
            owner_fields ${db.json_sql_type})`
        );
        await db.query(
          `create index "${sqlsanitize(
            this.name
          )}_sync_info_ref_index" on ${schemaPrefix}"${sqlsanitize(
            this.name
          )}_sync_info"(ref)`
        );
        await db.query(
          `create index "${sqlsanitize(
            this.name
          )}_sync_info_lm_index" on ${schemaPrefix}"${sqlsanitize(
            this.name
          )}_sync_info"(last_modified)`
        );
        await db.query(
          `create index "${sqlsanitize(
            this.name
          )}_sync_info_deleted_index" on ${schemaPrefix}"${sqlsanitize(
            this.name
          )}_sync_info"(deleted)`
        );
      },
      (e: Error) => {
        nsState
          .getState()!
          .log(
            2,
            `Error creating sync_info table for ${this.name}: ${e.message}`
          );
      }
    );
  }

  private async drop_sync_table(): Promise<void> {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    await db.tryCatchInTransaction(
      async () => {
        const schemaPrefix = db.getTenantSchemaPrefix();
        await db.query(`
        drop table ${schemaPrefix}"${sqlsanitize(this.name)}_sync_info";`);
      },
      (e: any) => {
        nsState
          .getState()!
          .log(
            2,
            `Error dropping sync_info table for ${this.name}: ${e.message}`
          );
      }
    );
  }

  /**
   * Restore Row Version
   * @param id
   * @param version
   * @param user
   */
  async restore_row_version(
    id: PrimaryKeyValue,
    version: number,
    user?: AbstractUser
  ): Promise<void> {
    let use_user = (this.constructor as typeof Table).fixed_user || user;
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    const row = await db.selectOne(`${db.sqlsanitize(this.name)}__history`, {
      [this.pk_name]: id,
      _version: version,
    });
    var r: Row = {};
    this.fields.forEach((f: Field) => {
      if (!f.calculated) r[f.name] = row[f.name];
    });
    //console.log("restore_row_version", r);

    await this.updateRow(r, id, use_user, false, undefined, version);
  }

  /**
   * Undo row chnages
   * @param id
   * @param user
   */
  async undo_row_changes(
    id: PrimaryKeyValue,
    user?: AbstractUser
  ): Promise<void> {
    let use_user = (this.constructor as typeof Table).fixed_user || user;
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    const current_version_row = await db.selectMaybeOne(
      `${sqlsanitize(this.name)}__history`,
      { [this.pk_name]: id },
      { orderBy: "_version", orderDesc: true, limit: 1 }
    );
    //get max that is not a restore
    const last_non_restore = await db.selectMaybeOne(
      `${sqlsanitize(this.name)}__history`,
      {
        [this.pk_name]: id,
        _version: {
          lt: current_version_row._restore_of_version
            ? current_version_row._restore_of_version
            : current_version_row._version,
        },
      },
      { orderBy: "_version", orderDesc: true, limit: 1 }
    );
    if (last_non_restore) {
      await this.restore_row_version(id, last_non_restore._version, use_user);
    }
  }

  /**
   * Redo row changes
   * @param id
   * @param user
   */
  async redo_row_changes(
    id: PrimaryKeyValue,
    user?: AbstractUser
  ): Promise<void> {
    let use_user = (this.constructor as typeof Table).fixed_user || user;
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    const current_version_row = await db.selectMaybeOne(
      `${sqlsanitize(this.name)}__history`,
      { [this.pk_name]: id },
      { orderBy: "_version", orderDesc: true, limit: 1 }
    );

    if (current_version_row._restore_of_version) {
      const next_version = await db.selectMaybeOne(
        `${sqlsanitize(this.name)}__history`,
        {
          [this.pk_name]: id,
          _version: {
            gt: current_version_row._restore_of_version,
          },
        },
        { orderBy: "_version", limit: 1 }
      );

      if (next_version) {
        await this.restore_row_version(id, next_version._version, use_user);
      }
    }
  }

  /**
   * Compress history by minimal interval and/or deleting unchanged rows. Can be called
   * with options object, or just minimal interval for legacy code
   */
  async compress_history(
    options: { interval_secs?: number; delete_unchanged?: boolean } | number
  ) {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    const interval_secs =
      typeof options === "number" ? options : options?.interval_secs;
    const schemaPrefix = db.getTenantSchemaPrefix();
    const pk = this.pk_name;

    if (typeof interval_secs === "number" && interval_secs > 0.199) {
      const trimSubselect = `select h1."${sqlsanitize(pk)}", h1._version
              FROM ${schemaPrefix}"${sqlsanitize(this.name)}__history" h1
              JOIN ${schemaPrefix}"${sqlsanitize(
                this.name
              )}__history" h2 ON h1."${sqlsanitize(pk)}" = h2."${sqlsanitize(
                pk
              )}"
              AND h1._version < h2._version
              AND h1._time < h2._time
              AND ${db.timeDiffWithinSql("h1._time", "h2._time", +interval_secs)}`;
      await db.query(`
        delete from ${schemaPrefix}"${sqlsanitize(this.name)}__history"
          where ("${sqlsanitize(pk)}", _version) in (${db.wrapDeleteSubselect(
            trimSubselect
          )});`);
    }
    if (typeof options === "object" && options?.delete_unchanged) {
      const isDistinct = this.fields
        .map((f) =>
          db.isDistinctFromSql(`curr."${f.name}"`, `prev."${f.name}"`)
        )
        .join(" OR ");
      const changedSubquery = `select id, this_version from paired where not is_changed`;
      await db.query(`
        WITH ordered_versions AS (
        SELECT *,
                ROW_NUMBER() OVER (ORDER BY "${pk}", "_version") AS rn
        FROM ${schemaPrefix}"${sqlsanitize(this.name)}__history"
        WHERE "${sqlsanitize(pk)}" IS NOT NULL
        ),
        paired AS (
        SELECT
          curr."_version" AS this_version,
          prev."_version" AS prev_version,
          curr."${pk}" AS id,
          (${isDistinct}) AS is_changed
        FROM ordered_versions curr
        LEFT JOIN ordered_versions prev
          ON curr.rn = prev.rn + 1 AND curr."${pk}" = prev."${pk}"
        )
        DELETE FROM ${schemaPrefix}"${sqlsanitize(this.name)}__history"
          where ("${sqlsanitize(pk)}", _version) in (${db.wrapDeleteSubselect(
            changedSubquery
          )});`);
    }
  }
  /**
   * Drop history table
   * @returns {Promise<void>}
   */
  private async drop_history_table(): Promise<void> {
    const schemaPrefix = db.getTenantSchemaPrefix();
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    await db.query(`
      drop table ${schemaPrefix}"${sqlsanitize(this.name)}__history";`);
  }

  /**
   * Rename table
   * @param new_name
   * @returns {Promise<void>}
   */
  async rename(new_name: string): Promise<void> {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    //in transaction
    if (!db.supports_alter_table)
      throw new InvalidAdminAction("Cannot rename table on this database");
    const schemaPrefix = db.getTenantSchemaPrefix();

    //rename table
    await db.query(
      `alter table ${schemaPrefix}"${sqlsanitize(
        this.name
      )}" rename to "${sqlsanitize(new_name)}";`
    );
    //change refs
    await db.query(
      `update ${schemaPrefix}_sc_fields set reftable_name=$1 where reftable_name=$2`,
      [new_name, this.name]
    );
    //rename history
    if (this.versioned)
      await db.query(
        `alter table ${schemaPrefix}"${sqlsanitize(
          this.name
        )}__history" rename to "${sqlsanitize(new_name)}__history";`
      );
    //1. change record
    await this.update({ name: new_name });
    //limited refresh if we do not have a client
    if (!db.getRequestContext()?.client) await Table.state_refresh(true);
  }

  /**
   * Update Table description in _sc_table
   * Also creates / drops history table for table
   * @param new_table_rec
   * @returns {Promise<void>}
   */
  async update(
    new_table_rec: Partial<Table>,
    opts?: { skipRls?: boolean }
  ): Promise<string | void> {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    if (new_table_rec.ownership_field_id === ("" as any))
      delete (new_table_rec as any).ownership_field_id;
    const existing = Table.findOne({ id: this.id });
    if (!existing) {
      throw new Error(`Unable to find table with id: ${this.id}`);
    }
    const { external, fields, constraints, ...upd_rec } = new_table_rec;
    upd_rec.updated_at = new Date();
    const new_table = new Table({ ...this, ...upd_rec });

    const ownershipChanged =
      new_table.ownership_field_id !== existing.ownership_field_id ||
      new_table.ownership_formula !== existing.ownership_formula ||
      new_table.min_role_read !== existing.min_role_read ||
      new_table.min_role_write !== existing.min_role_write ||
      new_table.rls_enabled !== existing.rls_enabled;

    // Open the savepoint BEFORE the _sc_tables DML so that a policy DDL failure
    // rolls back the metadata row together with the policy statements, keeping
    // _sc_tables and pg_policy in sync.
    const _ctx = db.getRequestContext();
    const txClient =
      ownershipChanged && !opts?.skipRls && _ctx?.inTransaction
        ? _ctx.client
        : undefined;
    if (txClient) await txClient.query("SAVEPOINT sc_rls");

    try {
      await db.update("_sc_tables", upd_rec, this.id);
      //limited refresh if we do not have a client
      if (!db.getRequestContext()?.client) await Table.state_refresh(true);
      if (new_table.versioned && !existing.versioned) {
        await new_table.create_history_table();
      } else if (!new_table.versioned && existing.versioned) {
        await new_table.drop_history_table();
      }
      if (new_table.has_sync_info && !existing.has_sync_info) {
        await this.create_sync_info_table();
      } else if (!new_table.has_sync_info && existing.has_sync_info) {
        await new_table.drop_sync_table();
      }
      if (ownershipChanged && !opts?.skipRls) {
        if (
          new_table.rls_enabled &&
          (new_table.ownership_field_id || new_table.ownership_formula)
        )
          await new_table.enableOwnershipRLS();
        else await new_table.disableOwnershipRLS();
      }
      if (txClient) await txClient.query("RELEASE SAVEPOINT sc_rls");
    } catch (e: any) {
      if (txClient) {
        await txClient.query("ROLLBACK TO SAVEPOINT sc_rls");
        await txClient.query("RELEASE SAVEPOINT sc_rls");
      } else if (ownershipChanged && !opts?.skipRls) {
        // No open transaction: the _sc_tables UPDATE already auto-committed.
        // Restore the original ownership/RLS columns to keep metadata in sync.
        try {
          await db.update(
            "_sc_tables",
            {
              rls_enabled: existing.rls_enabled,
              ownership_field_id: existing.ownership_field_id ?? null,
              ownership_formula: existing.ownership_formula ?? null,
              min_role_read: existing.min_role_read,
              min_role_write: existing.min_role_write,
              updated_at: new Date(),
            },
            this.id
          );
          await Table.state_refresh(true);
        } catch (_) {}
      }
      return e?.message || String(e);
    }
    Object.assign(this, new_table_rec);
  }

  static async state_refresh(noSignal?: boolean) {
    try {
      await nsState.getState()!.refresh_tables(noSignal);
    } catch {
      //ignore
    }
  }

  /**
   * Get table history data
   * @param id
   * @returns {Promise<*>}
   */
  async get_history(id?: PrimaryKeyValue): Promise<Row[]> {
    return await db.select(
      `${sqlsanitize(this.name)}__history`,
      id ? { [this.pk_name]: id } : {},
      { orderBy: "_version" }
    );
  }

  /**
   * Enable constraints
   * @returns {Promise<void>}
   */
  async enable_fkey_constraints(): Promise<void> {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    const fields = this.fields;
    for (const f of fields) await f.enable_fkey_constraint(this);
  }

  /**
   * Table Create from CSV
   * @param name
   * @param filePath
   * @returns {Promise<{error: string}|{error: string}|{error: string}|{error: string}|{error: string}|{success: string}|{error: (string|string|*)}>}
   */
  static async create_from_csv(
    name: string,
    filePath: string
  ): Promise<ResultMessage> {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    let rows;
    const state = await nsState.getState()!;
    try {
      let lines_limit = state.getConfig("csv_types_detection_rows", 500);
      if (!lines_limit || lines_limit < 0) lines_limit = 500; // default

      const s = await getLines(filePath, lines_limit);
      rows = await csvtojson().fromString(s); // t
    } catch (e) {
      return { error: `Error processing CSV file` };
    }
    const table = await Table.create(name);
    const fieldsErr = await Table.create_fields_from_sample(table, rows);
    if (fieldsErr) return fieldsErr;
    const parse_res = await table.import_csv_file(filePath);
    if (instanceOfErrorMsg(parse_res)) {
      await table.delete();
      return { error: parse_res.error };
    }

    parse_res.table = table;
    //limited refresh if we do not have a client
    if (!db.getRequestContext()?.client) await Table.state_refresh(true);

    return parse_res;
  }

  /**
   * Create a table from rows read by a file importer, inferring field types
   * from the first rows, then import all the rows into it.
   * @param name table name
   * @param rows rows keyed by column name
   * @param options.fields field definitions overriding the inferred ones
   * @param options.columns column order; defaults to the keys of the rows
   */
  static async create_from_rows(
    name: string,
    rows: Row[],
    options?: { fields?: FieldLike[]; columns?: string[] }
  ): Promise<ResultMessage> {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");
    if (!rows.length && !options?.columns?.length)
      return { error: "No rows found in file" };

    const state = nsState.getState()!;
    let lines_limit = state.getConfig("csv_types_detection_rows", 500);
    if (!lines_limit || lines_limit < 0) lines_limit = 500; // default

    const table = await Table.create(name);
    const fieldsErr = await Table.create_fields_from_sample(
      table,
      rows.slice(0, lines_limit),
      {
        overrides: options?.fields,
        columns: options?.columns,
        objects_as_json: true,
      }
    );
    if (fieldsErr) return fieldsErr;
    const parse_res = await table.import_rows(rows, {
      columns: options?.columns,
    });
    if (instanceOfErrorMsg(parse_res)) {
      await table.delete();
      return { error: parse_res.error };
    }

    parse_res.table = table;
    //limited refresh if we do not have a client
    if (!db.getRequestContext()?.client) await Table.state_refresh(true);

    return parse_res;
  }

  /**
   * Create a new table's fields by inferring their types from sample rows.
   * Values may be strings (as read from CSV) or typed values from an importer.
   * Deletes the table and returns an error if a column cannot be created.
   * @param table newly created table
   * @param rows sample rows
   * @param opts.overrides field definitions that replace the inferred ones, matched by name
   * @param opts.columns column order; defaults to the keys of the rows
   * @param opts.objects_as_json infer JSON for object values (not for CSV,
   *   where csvtojson nests dotted headers into objects)
   */
  private static async create_fields_from_sample(
    table: Table,
    rows: Row[],
    opts: {
      overrides?: FieldLike[];
      columns?: string[];
      objects_as_json?: boolean;
    } = {}
  ): Promise<{ error: string } | undefined> {
    const { overrides, columns, objects_as_json } = opts;
    const state = nsState.getState()!;
    const rowsTr = transposeObjects(rows);
    if (columns) for (const c of columns) if (!(c in rowsTr)) rowsTr[c] = [];
    const colNames = columns || Object.keys(rowsTr);
    const isBools = state
      .getConfig("csv_bool_values", "true false yes no on off y n t f")
      .split(" ");
    const isValidJSON = (v: string) => {
      try {
        JSON.parse(v);
        return true;
      } catch {
        return false;
      }
    };
    const isEmpty = (v: any) => v === "" || v === null || v === undefined;
    for (const k of colNames) {
      const vs: any[] = rowsTr[k];
      const required = vs.every((v) => !isEmpty(v));
      const nonEmpties = vs.filter((v) => !isEmpty(v));

      let type;
      if (
        nonEmpties.every(
          (v) =>
            typeof v === "boolean" ||
            //https://www.postgresql.org/docs/11/datatype-boolean.html
            (typeof v === "string" && isBools.includes(v.toLowerCase()))
        )
      )
        type = "Bool";
      else if (
        nonEmpties.every(
          (v) =>
            typeof v === "number" || (typeof v === "string" && !isNaN(v as any))
        )
      )
        if (
          nonEmpties.every(
            (v) =>
              Number.isSafeInteger(+v) && v <= 2147483647 && v > -2147483648
          )
        )
          type = "Integer";
        else if (nonEmpties.every((v) => Number.isSafeInteger(+v)))
          type = "String";
        else type = "Float";
      else if (
        nonEmpties.every(
          (v: any) =>
            (v instanceof Date && !isNaN(v as any)) ||
            (typeof v === "string" && isDate(v as any))
        )
      )
        type = "Date";
      else if (
        state.types.UUID &&
        nonEmpties.every((v: any) => typeof v === "string" && isValidUUID(v))
      )
        type = "UUID";
      else if (
        state.types.JSON &&
        nonEmpties.every(
          (v: any) =>
            (objects_as_json &&
              typeof v === "object" &&
              !(v instanceof Date)) ||
            (typeof v === "string" &&
              (v[0] === "{" || v[0] === "[") &&
              isValidJSON(v))
        )
      )
        type = "JSON";
      else type = "String";
      const label = (k.charAt(0).toUpperCase() + k.slice(1)).replace(/_/g, " ");

      const override: any = overrides?.find(
        (o: any) => o.name === k || o.name === Field.labelToName(k)
      );
      if (override?.type)
        type =
          typeof override.type === "string"
            ? override.type
            : override.type.name;

      //can fail here if: non integer id, duplicate headers, invalid name

      const fld = new Field({
        label,
        required,
        ...(override || {}),
        name: Field.labelToName(k),
        type,
        table,
      });
      //console.log(fld);
      if (db.sqlsanitize(k.toLowerCase()) === "id") {
        if (!db.supports_non_integer_pk && type !== "Integer") {
          await table.delete();
          return { error: `Columns named "id" must have only integers` };
        }
        if (!required) {
          await table.delete();
          return { error: `Columns named "id" must not have missing values` };
        }
        if (
          typeof fld.type === "object" &&
          (fld.type.name === "String" || fld.type.name === "UUID")
        ) {
          const existing = table.getField("id")!;
          await existing.update({ type: fld.type.name });
        }
        continue;
      }
      if (db.sqlsanitize(fld.name) === "") {
        await table.delete();
        return {
          error: `Invalid column name ${k} - Use A-Z, a-z, 0-9, _ only`,
        };
      }
      try {
        await Field.create(fld);
      } catch (e) {
        await table.delete();
        return { error: `Error in header ${k}: ${(e as ErrorObj).message}` };
      }
    }
    return undefined;
  }

  /**
   *
   * @param state
   */
  read_state_strict(state: Row): Row | string {
    let errorString = "";
    this.fields.forEach((f) => {
      const current = state[f.name];
      //console.log(f.name, current, typeof current);

      if (typeof current !== "undefined") {
        if (instanceOfType(f.type) && f.type?.read) {
          const readval = f.type?.read(current, f.attributes);
          if (typeof readval === "undefined") {
            if (current === "" && (!f.required || f.primary_key))
              delete state[f.name];
            else errorString += `No valid value for required field ${f.name}. `;
          }
          if (f.type && f.type.validate) {
            const vres = f.type.validate(f.attributes || {})(readval);
            if (vres.error)
              errorString += `Validation error in field ${f.name}. `;
          }
          state[f.name] = readval;
        } else if (f.type === "Key")
          state[f.name] =
            current === "null" || current === "" || current === null
              ? null
              : +current;
        else if (f.type === "File")
          state[f.name] =
            current === "null" || current === "" || current === null
              ? null
              : current;
      } else if (f.required && !f.primary_key)
        errorString += `No valid value for required field ${f.name}. `;
    });
    return errorString || state;
  }

  async dump_to_json(filePath: string) {
    await pipeline(this.dump_to_json_stream(), createWriteStream(filePath));
  }
  async dump_history_to_json(filePath: string) {
    await pipeline(
      this.dump_history_to_json_stream(),
      createWriteStream(filePath)
    );
  }

  /**
   * The table contents as a stream of JSON. Used by backups, which put the
   * contents straight into the zip file: neither the caller nor the backup
   * ever holds a whole table in memory.
   */
  dump_to_json_stream(): Readable {
    if (db.copyToJson) return Readable.from(dump_table_to_json(this.name));
    return Readable.from(
      (async function* (table: Table) {
        const rows = await table.getRows({}, { ignore_errors: true });
        yield Buffer.from(JSON.stringify(rows));
      })(this)
    );
  }

  /**
   * The table history as a stream of JSON
   */
  dump_history_to_json_stream(): Readable {
    if (db.copyToJson)
      return Readable.from(
        dump_table_to_json(`${sqlsanitize(this.name)}__history`)
      );
    return Readable.from(
      (async function* (table: Table) {
        const rows = await table.get_history();
        yield Buffer.from(JSON.stringify(rows));
      })(this)
    );
  }

  /** The table contents as a JSON array, in memory */
  async dump_to_json_buffer(): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of this.dump_to_json_stream())
      chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  }
  /**
   * Import CSV file to existing table
   * @param filePath
   * @param recalc_stored
   * @param skip_first_data_row
   * @returns {Promise<{error: string}|{success: string}>}
   */
  async import_csv_file(
    filePath: string,
    options?: {
      recalc_stored?: boolean;
      skip_first_data_row?: boolean;
      no_table_write?: boolean;
      no_transaction?: boolean;
      extra_row_values?: Row;
      overwrite_csv_fields?: boolean;
      method?: "Auto" | "copy" | "row-by-row";
      delimiter?: string;
    }
  ): Promise<ResultMessage> {
    //todo user check
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    if (typeof options === "boolean") {
      options = { recalc_stored: options };
    }
    let headers: string[];
    let headerStr;
    try {
      headerStr = await getLines(filePath, 1);
      [headers] = await csvtojson({
        output: "csv",
        delimiter: options?.delimiter || "auto",
        noheader: true,
      }).fromString(headerStr); // todo argument type unknown
    } catch (e: any) {
      console.error(e);
      return { error: `Error processing CSV file header: ${e.message || e}` };
    }
    const headerMap = this.map_import_headers(headers);
    if ("error" in headerMap) return headerMap;
    const { okHeaders, renames, fkey_fields, json_schema_fields } = headerMap;
    const fieldNames = headers.map((hnm) => {
      if (okHeaders[hnm]) return okHeaders[hnm].name;
    });
    // also id
    // todo support uuid
    if (headers.includes(`id`)) okHeaders.id = { type: "Integer" };

    const renamesInv: {
      [k: string]: string | undefined;
    } = {};
    renames.forEach(({ from, to }) => {
      renamesInv[to] = from;
    });
    const colRe = new RegExp(
      `(${Object.keys(okHeaders)
        .map((k) => `^${renamesInv[k] || k}$`)
        .join("|")})`
    );

    let i = 1;
    const stats = { rejects: 0, rejectDetails: "" };
    const client =
      !db.pools_connections || options?.no_transaction
        ? db
        : await db.getClient();

    const fileStats = await stat(filePath);
    const fileSizeInMegabytes = fileStats.size / (1024 * 1024);

    // start sql transaction
    if (!options?.no_transaction) await client.query("BEGIN");
    await db.deferForeignKeys(client);

    const readStream = createReadStream(filePath);
    const returnedRows: any = [];
    const ctx = {
      client,
      options,
      renames,
      fkey_fields,
      json_schema_fields,
      imported_pk_set: new Set(),
      summary_field_cache: {},
      returnedRows,
      stats,
    };

    try {
      // for files more 1MB
      if (
        options?.method === "copy" ||
        (options?.method !== "row-by-row" &&
          db.copyFrom &&
          fileSizeInMegabytes > 1 &&
          !options?.extra_row_values)
      ) {
        let theError;

        const copyres = await db
          .copyFrom(readStream, this.name, fieldNames, client)
          .catch((cate: Error) => {
            theError = cate;
          });
        if (theError || (copyres && copyres.error)) {
          theError = theError || copyres.error;
          return {
            error: `Error processing CSV file: ${
              !theError
                ? theError
                : theError.error || theError.message || theError
            }`,
          };
        }
      } else {
        await new Promise<void>((resolve, reject) => {
          csvtojson({
            includeColumns: colRe,
            delimiter: options?.delimiter || "auto",
          })
            .fromStream(readStream)
            .subscribe(
              async (rec: { [key: string]: any }) => {
                i += 1;
                if (options?.skip_first_data_row && i === 2) return;
                try {
                  await this.import_one_row(rec, i, ctx);
                } catch (e) {
                  if (!options?.no_transaction) await client.query("ROLLBACK");

                  if (db.pools_connections && !options?.no_transaction)
                    await client.release(true);
                  if (e instanceof Error)
                    reject({ error: `${e.message} in row ${i}` });
                }
              },
              (err: Error) => {
                reject({ error: !err ? err : err.message || err });
              },
              () => {
                resolve();
              }
            );
        });
        readStream.destroy();
      }
    } catch (e) {
      return {
        error: `Error processing CSV file: ${
          !e ? e : (e as ErrorObj).error || (e as ErrorObj).message || e
        }
${stats.rejectDetails}`,
      };
    }

    return await this.finish_import({
      client,
      options,
      i,
      stats,
      returnedRows,
    });
  }

  /**
   * Import rows read by a file importer into this table. Columns are matched
   * to fields as in CSV import (by name or label, `field.key` for JSON
   * fields). Values may be strings or typed values. With `no_table_write`,
   * nothing is written and the processed rows are returned for a preview.
   * @param rows rows keyed by column name
   * @param options.columns column names; defaults to the keys of the rows
   */
  async import_rows(
    rows: Row[],
    options?: {
      recalc_stored?: boolean;
      no_table_write?: boolean;
      no_transaction?: boolean;
      extra_row_values?: Row;
      overwrite_csv_fields?: boolean;
      columns?: string[];
    }
  ): Promise<ResultMessage> {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    const headers = options?.columns || Object.keys(transposeObjects(rows));
    const headerMap = this.map_import_headers(headers);
    if ("error" in headerMap) return headerMap;
    const { okHeaders, renames, fkey_fields, json_schema_fields } = headerMap;

    const stats = { rejects: 0, rejectDetails: "" };
    const client =
      !db.pools_connections || options?.no_transaction
        ? db
        : await db.getClient();
    if (!options?.no_transaction) await client.query("BEGIN");
    await db.deferForeignKeys(client);

    const returnedRows: Row[] = [];
    const ctx = {
      client,
      options,
      renames,
      fkey_fields,
      json_schema_fields,
      imported_pk_set: new Set(),
      summary_field_cache: {},
      returnedRows,
      stats,
    };
    let i = 0;
    for (const row of rows) {
      i += 1;
      const rec = this.normalise_import_row(row, okHeaders, json_schema_fields);
      try {
        await this.import_one_row(rec, i, ctx);
      } catch (e) {
        if (!options?.no_transaction) await client.query("ROLLBACK");
        if (db.pools_connections && !options?.no_transaction)
          await client.release(true);
        return {
          error: `Error importing rows: ${(e as ErrorObj)?.message || e} in row ${i}
${stats.rejectDetails}`,
        };
      }
    }
    // finish_import counts rows as CSV lines, after a header line
    return await this.finish_import({
      client,
      options,
      i: i + 1,
      stats,
      returnedRows,
    });
  }

  /**
   * Prepare a row from a file importer for import_one_row, so it looks like a
   * row read by csvtojson: keep only matched columns, nest `field.key`
   * columns into JSON fields, use "" for missing values and convert typed
   * values for String fields to strings.
   */
  private normalise_import_row(
    row: Row,
    okHeaders: any,
    json_schema_fields: Field[]
  ): Row {
    const rec: Row = {};
    for (const jfield of json_schema_fields) {
      if (!rec[jfield.name]) rec[jfield.name] = {};
      rec[jfield.name][jfield.attributes.subfield] = "";
    }
    for (const [k, v0] of Object.entries(row)) {
      const fld = okHeaders[k];
      if (!fld) continue;
      let v = v0 === null || v0 === undefined ? "" : v0;
      if (fld.attributes?.subfield && json_schema_fields.includes(fld)) {
        rec[fld.name][fld.attributes.subfield] = v;
        continue;
      }
      if (fld.type?.name === "String" && typeof v !== "string")
        v =
          v instanceof Date
            ? v.toISOString()
            : typeof v === "object"
              ? JSON.stringify(v)
              : String(v);
      rec[k] = v;
    }
    return rec;
  }

  /**
   * Match import column headers to this table's fields, by name, label or
   * label converted to a name. Headers `field.key` map to keys of JSON fields.
   * @param headers column headers in the imported file
   */
  private map_import_headers(headers: string[]):
    | { error: string }
    | {
        okHeaders: any;
        renames: Array<{ from: string; to: string }>;
        fkey_fields: Field[];
        json_schema_fields: Field[];
      } {
    const fields = this.fields.filter((f) => !f.calculated);
    const okHeaders: any = {};
    const renames: Array<{
      from: string;
      to: string;
    }> = [];
    const fkey_fields: Field[] = [];
    const json_schema_fields: Field[] = [];

    for (const f of fields) {
      if (headers.includes(f.name)) okHeaders[f.name] = f;
      else if (headers.includes(f.label)) {
        okHeaders[f.label] = f;
        renames.push({ from: f.label, to: f.name });
      } else if (
        headers.map((h: string) => Field.labelToName(h)).includes(f.name)
      ) {
        okHeaders[f.name] = f;
        renames.push({
          from:
            headers.find((h: string) => Field.labelToName(h) === f.name) || "",
          to: f.name,
        });
      } else if (
        instanceOfType(f.type) &&
        f.type?.name === "JSON" &&
        headers.some((h) => h.startsWith(`${f.name}.`))
      ) {
        const hs = headers.filter((h) => h.startsWith(`${f.name}.`));
        hs.forEach((h) => {
          const f1 = new Field({
            ...f,
            attributes: structuredClone(f.attributes),
          });
          f1.attributes.subfield = h.replace(`${f.name}.`, "");
          okHeaders[h] = f1;
          json_schema_fields.push(f1);
        });
      } else if (f.required && !f.primary_key) {
        return { error: `Required field missing: ${f.label}` };
      }
      if (
        f.is_fkey &&
        (okHeaders[f.name] || okHeaders[f.label]) &&
        f.attributes.summary_field
      )
        fkey_fields.push(f);
    }
    return { okHeaders, renames, fkey_fields, json_schema_fields };
  }

  /**
   * Import one row: rename columns, fill extra values, convert JSON subfields,
   * look up foreign keys by summary field, validate, then insert or update
   * (or collect it when `no_table_write`). Rejected rows are counted in
   * `ctx.stats`; throws on errors that abort the import.
   */
  private async import_one_row(
    rec: { [key: string]: any },
    i: number,
    ctx: {
      client: any;
      options?: {
        no_table_write?: boolean;
        extra_row_values?: Row;
        overwrite_csv_fields?: boolean;
      };
      renames: Array<{ from: string; to: string }>;
      fkey_fields: Field[];
      json_schema_fields: Field[];
      imported_pk_set: Set<any>;
      summary_field_cache: any;
      returnedRows: Row[];
      stats: { rejects: number; rejectDetails: string };
    }
  ): Promise<void> {
    const {
      client,
      options,
      renames,
      fkey_fields,
      json_schema_fields,
      imported_pk_set,
      summary_field_cache,
      returnedRows,
      stats,
    } = ctx;
    const pk_name = this.pk_name;
    renames.forEach(({ from, to }) => {
      rec[to] = rec[from];
      delete rec[from];
    });

    if (options?.extra_row_values && options.extra_row_values !== null) {
      const extras = options.extra_row_values;
      const overwrite = options.overwrite_csv_fields !== false; // default true
      if (overwrite) {
        Object.assign(rec, extras);
      } else {
        for (const [k, v] of Object.entries(extras)) {
          if (typeof rec[k] === "undefined" || rec[k] === "" || rec[k] === null)
            rec[k] = v;
        }
      }
    }

    for (const jfield of json_schema_fields) {
      const sf = jfield.attributes.subfield;
      const jtype = jfield.attributes.schema.find(
        ({ key }: { key: string }) => key === sf
      );

      if (rec[jfield.name][sf] === "") delete rec[jfield.name][sf];
      else if (jtype?.type === "Integer" || jtype?.type === "Float") {
        rec[jfield.name][sf] = +rec[jfield.name][sf];
        if (isNaN(rec[jfield.name][sf])) delete rec[jfield.name][sf];
      }
    }

    for (const fkfield of fkey_fields) {
      const current = rec[fkfield.name];
      if (
        !(current === "null" || current === "" || current === null) &&
        isNaN(+current)
      ) {
        //need to look up summary fields
        if (summary_field_cache[current])
          rec[fkfield.name] = summary_field_cache[current];
        else {
          const tbl = Table.findOne({
            name: fkfield.reftable_name,
          });
          const row = await tbl?.getRow({
            [fkfield.attributes.summary_field]: current,
          });
          if (tbl && row) {
            rec[fkfield.name] = row[tbl.pk_name];
            summary_field_cache[current] = row[tbl.pk_name];
          }
        }
        if (isNaN(+rec[fkfield.name])) {
          stats.rejectDetails += `Reject row ${i} because in field ${
            fkfield.name
          } value "${text(current)}" not matched by a value in table ${
            fkfield.reftable_name
          } field ${fkfield.attributes.summary_field}.\n`;
          stats.rejects += 1;
          return;
        }
      }
    }
    const rowOk = this.read_state_strict(rec);

    if (typeof rowOk !== "string") {
      if (typeof rec[this.pk_name] !== "undefined") {
        //TODO replace with upsert - optimisation
        if (imported_pk_set.has(rec[this.pk_name]))
          throw new Error("Duplicate primary key values: " + rec[this.pk_name]);
        imported_pk_set.add(rec[this.pk_name]);
        const existing = await db.selectMaybeOne(this.name, {
          [this.pk_name]: rec[this.pk_name],
        });
        this.prepare_row_for_writing(rec);
        if (options?.no_table_write) {
          if (existing) {
            Object.entries(existing).forEach(([k, v]) => {
              if (typeof rec[k] === "undefined") rec[k] = v;
            });
          }
          returnedRows.push(rec);
        } else if (existing)
          await db.update(this.name, rec, rec[this.pk_name], {
            pk_name,
            client,
          });
        else
          try {
            // TODO check constraints???
            await db.insert(this.name, rec, {
              noid: true,
              client,
              pk_name,
            });
          } catch (e) {
            console.log(e);

            if (
              !((e as ErrorObj)?.message || "").includes(
                "current transaction is aborted, commands ignored until end of transaction"
              )
            )
              stats.rejectDetails += `Reject row ${i} because: ${
                (e as ErrorObj)?.message
              }\n`;
            stats.rejects += 1;
          }
      } else if (options?.no_table_write) {
        returnedRows.push(rec);
      } else
        try {
          // TODO check constraints???
          delete rec[this.pk_name]; // pk value can be set to undefined
          await db.insert(this.name, rec, {
            noid: true,
            client,
            pk_name,
          });
        } catch (e: any) {
          stats.rejectDetails += `Reject row ${i} because: ${
            (e as ErrorObj)?.message
          }\n`;
          stats.rejects += 1;
        }
    } else {
      stats.rejectDetails += `Reject row ${i} because: ${rowOk}\n`;
      stats.rejects += 1;
    }
  }

  /**
   * Commit an import transaction, then reset the id sequence and recalculate
   * stored fields, and report how many rows were imported or rejected.
   */
  private async finish_import({
    client,
    options,
    i,
    stats,
    returnedRows,
  }: {
    client: any;
    options?: {
      no_transaction?: boolean;
      no_table_write?: boolean;
      recalc_stored?: boolean;
    };
    i: number;
    stats: { rejects: number; rejectDetails: string };
    returnedRows: Row[];
  }): Promise<ResultMessage> {
    const state = nsState.getState()!;
    if (stats.rejectDetails)
      state.log(6, `Import rejectDetails: ` + stats.rejectDetails);

    // stop sql transaction
    if (!options?.no_transaction) await client.query("COMMIT");

    if (db.pools_connections && !options?.no_transaction)
      await client.release(true);

    if (options?.no_table_write) {
      return {
        success:
          `Found ${i > 1 ? i - 1 - stats.rejects : ""} rows for table ${this.name}` +
          (stats.rejects ? `. Rejected ${stats.rejects} rows.` : ""),
        details: stats.rejectDetails,
        rows: returnedRows,
      };
    }
    // reset id sequence
    await this.resetSequence();
    // recalculate fields
    if (
      options?.recalc_stored &&
      this.fields &&
      this.fields.some((f) => f.calculated && f.stored)
    ) {
      await recalculate_for_stored(this);
    }
    return {
      details: stats.rejectDetails,
      success:
        `Imported ${i > 1 ? i - 1 - stats.rejects : ""} rows into table ${
          this.name
        }` + (stats.rejects ? `. Rejected ${stats.rejects} rows.` : ""),
    };
  }

  private prepare_row_for_writing(v1: Row) {
    this.fields.forEach((f) => {
      if (
        typeof f.type !== "string" &&
        f?.type?.name === "Integer" &&
        !f.required &&
        typeof v1[f.name] === "number" &&
        isNaN(v1[f.name])
      )
        v1[f.name] = null;
      if (
        (f.type === "Key" ||
          (typeof f.type !== "string" && f?.type?.name === "Integer")) &&
        v1[f.name] === ""
      )
        v1[f.name] = null;
    });
    if (!db.json_write_needs_stringify) return;
    this.fields
      .filter((f) => typeof f.type !== "string" && f?.type?.name === "JSON")
      .forEach((f) => {
        if (typeof v1[f.name] !== "undefined")
          v1[f.name] = JSON.stringify(v1[f.name]);
      });
  }
  private parse_json_fields(v1: Row): Row {
    if (db.json_read_returns_string)
      this.fields
        .filter((f) => typeof f.type !== "string" && f?.type?.name === "JSON")
        .forEach((f) => {
          if (typeof v1[f.name] === "string")
            try {
              v1[f.name] = JSON.parse(v1[f.name]);
            } catch (e) {}
        });
    return v1;
  }

  async import_json_history_file(filePath: string) {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    return await async_json_stream(filePath, async (row: Row) => {
      await this.insert_history_row(row);
    });
  }

  /**
   * Import JSON table description
   * @param filePath
   * @param skip_first_data_row
   * @returns {Promise<{error: string}|{success: string}>}
   */
  async import_json_file(
    filePath: string,
    skip_first_data_row?: boolean
  ): Promise<ResultMessage> {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    const fields = this.fields;
    const pk_name = this.pk_name;
    const jsonFields = fields.filter(
      (f) => typeof f.type !== "string" && f?.type?.name === "JSON"
    );
    let i = 1;
    let importError: string | undefined;
    const client = db.pools_connections ? await db.getClient() : db;
    await client.query("BEGIN");
    await db.deferForeignKeys(client);
    const consume = async (rec: Row) => {
      i += 1;
      if (skip_first_data_row && i === 2) return;
      if (importError) return;
      fields
        .filter((f) => f.calculated && !f.stored)
        .forEach((f) => {
          if (typeof rec[f.name] !== "undefined") {
            delete rec[f.name];
          }
        });

      try {
        readState(rec, fields);
        jsonFields.forEach((f) => {
          if (
            db.json_write_needs_stringify &&
            typeof rec[f.name] !== "undefined"
          )
            rec[f.name] = JSON.stringify(rec[f.name]);
        });
        if (this.name === "users") {
          if (rec.role_id < 11 && rec.role_id > 1)
            rec.role_id = rec.role_id * 10;
          // Backups made before last_mobile_login was dropped still have it.
          delete rec.last_mobile_login;
        }
        await db.insert(this.name, rec, { noid: true, client, pk_name });
      } catch (e) {
        await client.query("ROLLBACK");

        if (db.pools_connections) await client.release(true);
        importError = `${(e as ErrorObj).message} in row ${i}`;
      }
    };
    await async_json_stream(filePath, async (row: Row) => {
      await consume(row);
    });
    if (importError) return { error: importError };

    await client.query("COMMIT");
    if (db.pools_connections) await client.release(true);

    await this.resetSequence();

    return {
      success: `Imported ${i - 1} rows into table ${this.name}`,
    };
  }

  /**
   * get join-field-options joined from a field in this table
   * @param allow_double
   * @param allow_triple
   * @returns
   */
  async get_join_field_options(
    allow_double?: boolean,
    allow_triple?: boolean
  ): Promise<JoinFieldOption[]> {
    const fields = this.fields;
    const result = [];
    for (const f of fields) {
      if (f.is_fkey && f.type !== "File") {
        const table = Table.findOne({ name: f.reftable_name });
        if (!table) throw new Error(`Unable to find table '${f.reftable_name}`);
        table.getFields();
        if (!table.fields)
          throw new Error(`The table '${f.reftable_name} has no fields.`);
        const subOne = {
          name: f.name,
          table: table.name,
          subFields: new Array<any>(),
          fieldPath: f.name,
        };
        for (const pf of table.fields.filter(
          (f: Field) => !f.calculated || f.stored
        )) {
          const subTwo: SubField = {
            name: pf.name,
            subFields: new Array<any>(),
            fieldPath: `${f.name}.${pf.name}`,
          };
          if (pf.is_fkey && pf.type !== "File" && allow_double) {
            const table1 = Table.findOne({ name: pf.reftable_name });
            if (!table1)
              throw new Error(`Unable to find table '${pf.reftable_name}`);
            await table1.getFields();
            subTwo.table = table1.name;
            if (!table1.fields)
              throw new Error(`The table '${pf.reftable_name} has no fields.`);
            if (table1.fields)
              for (const gpf of table1.fields.filter(
                (f: Field) => !f.calculated || f.stored
              )) {
                const subThree: SubField = {
                  name: gpf.name,
                  subFields: new Array<any>(),
                  fieldPath: `${f.name}.${pf.name}.${gpf.name}`,
                };
                if (allow_triple && gpf.is_fkey && gpf.type !== "File") {
                  const gpfTbl = Table.findOne({
                    name: gpf.reftable_name,
                  });
                  if (gpfTbl) {
                    subThree.table = gpfTbl.name;
                    const gpfFields = await gpfTbl.getFields();
                    for (const ggpf of gpfFields.filter(
                      (f: Field) => !f.calculated || f.stored
                    )) {
                      subThree.subFields.push({
                        name: ggpf.name,
                        fieldPath: `${f.name}.${pf.name}.${gpf.name}.${ggpf.name}`,
                      });
                    }
                  }
                }
                subTwo.subFields.push(subThree);
              }
          }
          subOne.subFields.push(subTwo);
        }
        result.push(subOne);
      }
    }
    return result;
  }

  /**
   * get relation-options joined from a field of another table
   * @returns
   */
  async get_relation_options(): Promise<RelationOption[]> {
    return await Promise.all(
      (await this.get_relation_data()).map(
        async ({ relationTable, relationField }: RelationData) => {
          const path = `${relationTable.name}.${relationField.name}`;
          const relFields = await relationTable.getFields();
          const names = relFields
            .filter((f: Field) => f.type !== "Key")
            .map((f: Field) => f.name);
          return { relationPath: path, relationFields: names };
        }
      )
    );
  }

  /**
   * get relation-data joined from a field of another table
   * @returns
   */
  async get_relation_data(unique = true): Promise<RelationData[]> {
    const result = new Array<RelationData>();
    const o2o_rels = await Field.find(
      {
        reftable_name: this.name,
        is_unique: unique,
      },
      { cached: true }
    );
    for (const field of o2o_rels) {
      const relTbl = Table.findOne({ id: field.table_id });
      if (relTbl) result.push({ relationTable: relTbl, relationField: field });
    }
    return result;
  }

  /**
   * Get parent relations for table
   * @param allow_double
   * @param allow_triple
   * @returns {Promise<{parent_relations: object[], parent_field_list: object[]}>}
   */
  async get_parent_relations(
    allow_double?: boolean,
    allow_triple?: boolean
  ): Promise<ParentRelations> {
    const fields = this.fields;
    let parent_relations = [];
    let parent_field_list = [];
    for (const f of fields) {
      if (f.is_fkey && f.type !== "File") {
        const table = Table.findOne({ name: f.reftable_name });
        if (!table) throw new Error(`Unable to find table '${f.reftable_name}`);
        table.getFields();
        if (!table.fields)
          throw new Error(`The table '${f.reftable_name} has no fields.`);

        for (const pf of table.fields.filter(
          (f: Field) => !f.calculated || f.stored
        )) {
          parent_field_list.push(`${f.name}.${pf.name}`);
          if (pf.is_fkey && pf.type !== "File" && allow_double) {
            const table1 = Table.findOne({ name: pf.reftable_name });
            if (!table1)
              throw new Error(`Unable to find table '${pf.reftable_name}`);
            await table1.getFields();
            if (!table1.fields)
              throw new Error(`The table '${pf.reftable_name} has no fields.`);
            if (table1.fields)
              for (const gpf of table1.fields.filter(
                (f: Field) => !f.calculated || f.stored
              )) {
                parent_field_list.push(`${f.name}.${pf.name}.${gpf.name}`);
                if (allow_triple && gpf.is_fkey && gpf.type !== "File") {
                  const gpfTbl = Table.findOne({
                    name: gpf.reftable_name,
                  });
                  if (gpfTbl) {
                    const gpfFields = await gpfTbl.getFields();
                    for (const ggpf of gpfFields.filter(
                      (f: Field) => !f.calculated || f.stored
                    )) {
                      parent_field_list.push(
                        `${f.name}.${pf.name}.${gpf.name}.${ggpf.name}`
                      );
                    }
                  }
                }
              }

            parent_relations.push({ key_field: pf, through: f, table: table1 });
          }
        }
        parent_relations.push({ key_field: f, table });
      }
    }
    const o2o_rels = await Field.find(
      {
        reftable_name: this.name,
        is_unique: true,
      },
      { cached: true }
    );
    for (const relation of o2o_rels) {
      const related_table = Table.findOne({ id: relation.table_id });
      if (related_table) {
        const relfields = await related_table.getFields();
        for (const relfield of relfields) {
          parent_field_list.push(
            `${related_table.name}.${relation.name}->${relfield.name}`
          );
          parent_relations.push({
            key_field: relation,
            ontable: related_table,
          });
        }
      }
    }

    return { parent_relations, parent_field_list };
  }

  async field_options(
    nrecurse: number = 0,
    fieldWhere: (f: Field) => boolean = () => true,
    prefix: string = ""
  ): Promise<string[]> {
    const fields = this.fields;
    const these = fields.filter(fieldWhere).map((f) => prefix + f.name);
    const those: string[] = [];
    if (nrecurse > 0)
      for (const field of fields) {
        if (field.is_fkey) {
          const thatTable = Table.findOne({ name: field.reftable_name });
          if (thatTable) {
            those.push(
              ...(await thatTable.field_options(
                nrecurse - 1,
                fieldWhere,
                prefix + field.name + "."
              ))
            );
          }
        }
      }
    return [...these, ...those];
  }

  /**
   * Get child relations for table
   * @returns {Promise<{child_relations: object[], child_field_list: object[]}>}
   */
  async get_child_relations(
    allow_join_aggregations?: boolean
  ): Promise<ChildRelations> {
    const cfields = await Field.find(
      { reftable_name: this.name },
      { cached: true }
    );
    let child_relations = [];
    let child_field_list = [];
    for (const f of cfields) {
      if (f.is_fkey) {
        const table = Table.findOne({ id: f.table_id });
        if (!table) {
          throw new Error(`Unable to find table with id: ${f.table_id}`);
        }
        child_field_list.push(`${table.name}.${f.name}`);
        table.getFields();
        child_relations.push({ key_field: f, table });
      }
    }
    if (allow_join_aggregations) {
      const fields = this.fields;
      for (const f of fields) {
        if (f.is_fkey && f.type !== "File") {
          const refTable = Table.findOne({ name: f.reftable_name });
          if (!refTable)
            throw new Error(`Unable to find table '${f.reftable_name}`);

          const join_crels = await refTable.get_child_relations(false);
          join_crels.child_relations.forEach(({ key_field, table }) => {
            child_field_list.push(`${f.name}->${table.name}.${key_field.name}`);
            child_relations.push({ key_field, table, through: f });
          });
        }
      }
    }
    return { child_relations, child_field_list };
  }

  /**
   * Returns aggregations for this table, possibly on a subset by where-expression
   */
  async aggregationQuery(
    aggregations: {
      [nm: string]: {
        field?: string;
        valueFormula?: string;
        aggregate: string;
      };
    },
    options?: {
      where?: Where;
      groupBy?: string[] | string;
    } & ForUserRequest
  ): Promise<Row> {
    const { forUser, forPublic } = options || {};
    const role = forUser ? forUser.role_id : forPublic ? 100 : null;
    const use_forUser =
      (this.constructor as typeof Table).fixed_user || forUser;
    return this.withRlsUser(use_forUser, async () => {
      const where = { ...(options?.where || {}) };
      if (
        !this.canEnforceRls() &&
        role &&
        this.updateWhereWithOwnership(
          where,
          use_forUser || { role_id: 100 },
          true
        )?.notAuthorized
      ) {
        const emptyRet: Row = {};
        Object.entries(aggregations).forEach(([nm, aggObj]) => {
          const agg = aggObj?.aggregate?.toLowerCase?.() || "count";
          if (agg === "array_agg") emptyRet[nm] = [];
          if (agg.startsWith("Percent")) emptyRet[nm] = null;
          if (agg.startsWith("Latest ")) emptyRet[nm] = null;
          if (agg.startsWith("Earliest ")) emptyRet[nm] = null;
          else emptyRet[nm] = 0;
        });
        return emptyRet;
      }
      const { sql, values, groupBy } = aggregation_query_fields(
        this.name,
        aggregations,
        { ...options, where }
      );
      const res = await db.query(sql, values);
      coerceAggResultTypes(res.rows, aggregations);
      if (groupBy) return res.rows;
      return res.rows[0];
    });
  }

  ownership_formula_where(user: AbstractUser) {
    let use_user = (this.constructor as typeof Table).fixed_user || user;
    if (!this.ownership_formula) return {};
    const wh = jsexprToWhere(
      this.ownership_formula,
      { user: use_user },
      this.fields
    );
    if (wh.eq && Array.isArray(wh.eq)) {
      let arr = wh.eq as any[];
      for (let index = 0; index < arr.length; index++) {
        const element = arr[index];
        if (typeof element === "symbol") {
          const field = this.getField((element as any).description!);
          if (field) {
            wh[field!.name] = arr[arr.length - index - 1];
            delete wh.eq;
          }
        }
      }
    }
    const isConstant = (x: unknown) =>
      ["string", "number", "boolean"].includes(typeof x);
    //TODO user groups
    if (wh.eq && !wh.eq.every(isConstant)) return {};
    return wh;
  }

  /**
   *
   * @param opts
   * @returns {Promise<{values, sql: string}>}
   */
  async getJoinedQuery(
    opts: JoinOptions & ForUserRequest & { ignoreExternal?: boolean } = {}
  ): Promise<
    Partial<JoinOptions> & {
      sql?: string;
      values?: Value[];
      notAuthorized?: boolean;
    }
  > {
    const fields = this.fields;
    let fldNms = [];
    let joinq = "";
    let joinTables: string[] = [];
    let joinFields: JoinFields = opts.joinFields || {};
    let aggregations = opts.aggregations || {};
    const schema = opts.schema
      ? `"${opts.schema}".`
      : db.getTenantSchemaPrefix();
    const { forUser, forPublic } = opts;
    const use_forUser =
      (this.constructor as typeof Table).fixed_user || forUser;
    const role = use_forUser ? use_forUser.role_id : forPublic ? 100 : null;
    if (role && role > this.min_role_read && this.ownership_formula) {
      const freeVars = freeVariables(this.ownership_formula);
      add_free_variables_to_joinfields(freeVars, joinFields, fields);
    }
    if (!opts.where) opts.where = {};
    if (role && role > this.min_role_read && this.ownership_field_id) {
      if (forPublic) return { notAuthorized: true };
      const owner_field = fields.find((f) => f.id === this.ownership_field_id);
      if (!owner_field)
        throw new Error(`Owner field in table ${this.name} not found`);

      mergeIntoWhere(opts.where, {
        [owner_field.name]: (use_forUser as AbstractUser).id,
      });
    } else if (
      use_forUser &&
      role &&
      role > this.min_role_read &&
      this.ownership_formula
    ) {
      if (forPublic || role === 100) return { notAuthorized: true }; //TODO may not be true
      try {
        mergeIntoWhere(opts.where, this.ownership_formula_where(use_forUser));
      } catch (e) {
        //ignore, ownership formula is too difficult to merge with where
        // TODO user groups
      }
    }
    this.normalise_fkey_values(opts.where);

    // does a later hop of the join path reach an external or provided table?
    // Those can't be SQL joins, so the whole path is then looked up row by row
    const throughReachesProvided = (
      firstTable: any,
      through?: string | string[]
    ): boolean => {
      let table = firstTable;
      const throughs = Array.isArray(through)
        ? through
        : through
          ? [through]
          : [];
      for (const thr of throughs) {
        const kfield = table?.getField(thr);
        if (!kfield?.reftable_name) return false;
        table = Table.findOne({ name: kfield.reftable_name });
        if (table?.external || table?.provider_name) return true;
      }
      return false;
    };

    for (const [fldnm, { ref, target, through, ontable }] of Object.entries(
      joinFields
    )) {
      let reffield;
      if (ontable) {
        const ontableTbl = Table.findOne({ name: ontable });
        if (!ontableTbl)
          throw new InvalidConfiguration(
            `Related table ${ontable} not found in table ${this.name}`
          );
        reffield = (await ontableTbl.getFields()).find((f) => f.name === ref);
      } else {
        reffield = fields.find((f) => f.name === ref);
      }
      if (!reffield)
        throw new InvalidConfiguration(
          `Key field ${ref} not found in table ${this.name}`
        );
      const reftable = ontable || reffield.reftable_name;
      if (!reftable)
        throw new InvalidConfiguration(`Field ${ref} is not a key field`);
      const reftable_table = reffield.reftable || Table.findOne(reftable);
      if (
        !opts.ignoreExternal &&
        reftable_table &&
        (reftable_table.external ||
          reftable_table.provider_name ||
          (!ontable && throughReachesProvided(reftable_table, through)))
      ) {
        joinFields[fldnm].lookupFunction = async (row: GenObj) => {
          const rpk = reftable_table.pk_name;
          const rpkval = row[ref];
          const refrow = await reftable_table.getRow({ [rpk]: rpkval });
          let val = refrow?.[target];
          if (through) {
            const throughs = Array.isArray(through) ? through : [through];
            let prevTable = reftable_table;
            let prevRow = refrow;
            for (const thr of throughs) {
              if (!prevRow) {
                val = null;
                break;
              }
              const kfield = prevTable.getField(thr);
              const nextTable = Table.findOne({ name: kfield!.reftable_name })!;
              const nextRow = await nextTable!.getRow({
                [nextTable!.pk_name]: prevRow[thr],
              });
              val = nextRow?.[target];
              prevRow = nextRow;
              prevTable = nextTable!;
            }
          }
          return val;
        };
        continue;
      }

      const jtNm = `${sqlsanitize(reftable)}_jt_${sqlsanitize(ref)}`;
      if (!joinTables.includes(jtNm)) {
        joinTables.push(jtNm);
        if (ontable)
          joinq += `\n left join ${schema}"${sqlsanitize(
            reftable
          )}" "${jtNm}" on "${jtNm}"."${sqlsanitize(ref)}"=a."${
            reffield.refname
          }"`;
        else
          joinq += `\n left join ${schema}"${sqlsanitize(
            reftable
          )}" "${jtNm}" on "${jtNm}"."${reffield.refname}"=a."${sqlsanitize(
            ref
          )}"`;
      }
      if (through) {
        const throughs = Array.isArray(through) ? through : [through];
        let last_reffield = reffield;
        let jtNm1;
        let lastJtNm = jtNm;
        for (let i = 0; i < throughs.length; i++) {
          const through1 = throughs[i];
          const throughPath = throughs.slice(0, i + 1);
          const throughTable = Table.findOne({
            name: last_reffield.reftable_name,
          });
          if (!throughTable)
            throw new InvalidConfiguration(
              `Join-through table ${last_reffield.reftable_name} not found`
            );
          const throughTableFields = await throughTable.getFields();
          const throughRefField = throughTableFields.find(
            (f: Field) => f.name === through1
          );
          if (!throughRefField)
            throw new InvalidConfiguration(
              `Reference field field ${through} not found in table ${throughTable.name}`
            );
          const finalTable = throughRefField.reftable_name;
          const finalTableObj = Table.findOne({ name: finalTable })!;
          jtNm1 = `${sqlsanitize(
            last_reffield.reftable_name as string
          )}_jt_${sqlsanitize(throughPath.join("_"))}_jt_${sqlsanitize(ref)}`;

          if (!joinTables.includes(jtNm1)) {
            if (!finalTable)
              throw new Error(
                "Unable to build a joind without a reftable_name."
              );
            joinTables.push(jtNm1);
            joinq += `\n left join ${schema}"${sqlsanitize(
              finalTable
            )}" "${jtNm1}" on "${jtNm1}"."${
              finalTableObj!.pk_name
            }"="${lastJtNm}"."${sqlsanitize(through1)}"`;
          }

          last_reffield = throughRefField;
          lastJtNm = jtNm1;
        }
        // todo warning variable might not have been initialized
        fldNms.push(
          `"${jtNm1}"."${sqlsanitize(target)}" as "${sqlsanitize(fldnm)}"`
        );
      } else {
        fldNms.push(
          `"${jtNm}"."${sqlsanitize(target)}" as "${sqlsanitize(fldnm)}"`
        );
      }
    }
    if (opts.starFields) fldNms.push("a.*");
    else
      for (const f of fields.filter((f) => !f.calculated || f.stored)) {
        if (!opts.fields || opts.fields.includes(f.name))
          fldNms.push(`a."${sqlsanitize(f.name)}"`);
      }
    const whereObj = prefixFieldsInWhere(opts.where, "a");
    const { where, values } = mkWhere(whereObj, db.isSQLite);

    process_aggregations(this, aggregations, fldNms, values, schema);

    const odbUnderscore =
      typeof opts.orderBy === "string" ? opts.orderBy.replace(/\./g, "_") : "";
    const selectopts: SelectOptions = this.processSelectOptions({
      limit: opts.limit,
      orderBy:
        opts.orderBy &&
        (orderByIsObject(opts.orderBy) || orderByIsOperator(opts.orderBy)
          ? opts.orderBy
          : typeof opts.orderBy === "string" &&
              (joinFields[opts.orderBy] || aggregations[opts.orderBy])
            ? opts.orderBy
            : joinFields[odbUnderscore]
              ? odbUnderscore
              : typeof opts.orderBy === "string" &&
                  opts.orderBy.toLowerCase?.() === "random()"
                ? opts.orderBy
                : "a." + opts.orderBy),
      orderDesc: opts.orderDesc,
      offset: opts.offset,
    });

    const sql = `SELECT ${fldNms.join()} FROM ${schema}"${sqlsanitize(
      this.name
    )}" a ${joinq} ${where}  ${mkSelectOptions(
      selectopts,
      values,
      db.isSQLite
    )}`;

    return { sql, values, joinFields, aggregations };
  }

  /**
   * @param {object} [opts = {}]
   * @returns {Promise<object[]>}
   */
  async getJoinedRow(
    opts: (JoinOptions & ForUserRequest) | any = {}
  ): Promise<Row | null> {
    const rows = await this.getJoinedRows(opts);
    return rows.length > 0 ? rows[0] : null;
  }

  /**
   * Get rows along with joined and aggregated fields. The argument to `getJoinedRows` is an object
   * with several different possible fields, all of which are optional
   *
   * * `where`: A Where expression indicating the criterion to match
   * * `joinFields`: An object with the joinfields to retrieve
   * * `aggregations`: An object with the aggregations to retrieve
   * * `orderBy`: A string with the name of the field to order by
   * * `orderDesc`: If true, descending order
   * * `limit`: A number with the maximum number of rows to retrieve
   * * `offset`: The number of rows to skip in the result before returning rows
   *
   * @example
   * ```
   * const patients = Table.findOne({ name: "patients" });
   * const patients_rows = await patients.getJoinedRows({
   *      where: { age: { gt: 65 } },
   *      orderBy: "id",
   *      aggregations: {
   *        avg_temp: {
   *          table: "readings",
   *          ref: "patient_id",
   *          field: "temperature",
   *          aggregate: "avg",
   *       },
   *      },
   *      joinFields: {
   *        pages: { ref: "favbook", target: "pages" },
   *        author: { ref: "favbook", target: "author" },
   *      },
   * });
   * ```
   *
   * @param {object} [opts = {}]
   * @returns {Promise<object[]>}
   */
  async getJoinedRows(
    opts: JoinOptions & ForUserRequest & { ignoreExternal?: boolean } = {}
  ): Promise<Array<Row>> {
    await Table.resolveRelationFilters(opts.where);
    const fields = this.fields;
    const { forUser, forPublic, ...selopts1 } = opts;
    const use_forUser =
      (this.constructor as typeof Table).fixed_user || forUser;
    const role = use_forUser ? use_forUser.role_id : forPublic ? 100 : null;
    return this.withRlsUser(use_forUser, async () => {
      const { sql, values, notAuthorized, joinFields, aggregations } =
        await this.getJoinedQuery(opts);

      if (!this.canEnforceRls() && notAuthorized) return [];
      const res = await db.query(sql as string, values);
      if (res.rows?.length === 0) return []; // check
      let calcRow = apply_calculated_fields(
        res.rows.map((row: Row) => this.parse_json_fields(row)),
        fields,
        !!opts?.ignore_errors
      );
      coerceAggResultTypes(calcRow, aggregations || {});
      //need to json parse array agg values when the driver returns them as text
      if (
        db.json_read_returns_string &&
        Object.values(aggregations || {}).some(
          (agg) => agg.aggregate.toLowerCase() === "array_agg"
        )
      ) {
        Object.entries(aggregations || {}).forEach(([k, agg]: any) => {
          if (agg.aggregate.toLowerCase() === "array_agg") {
            calcRow.forEach((row) => {
              if (row[k]) row[k] = JSON.parse(row[k]);
            });
          }
        });
      }
      await mapProvidedArrayAggKeys(calcRow, aggregations || {});
      // lookups (joins to external/provider tables) must run before renaming,
      // which replaces the key value with an object
      for (const k of Object.keys(joinFields || {})) {
        if (!joinFields?.[k].lookupFunction) continue;
        for (const row of calcRow) {
          row[k] = await joinFields[k].lookupFunction(row);
        }
      }

      //rename aggregations and joinfields
      if (
        Object.values(joinFields || {}).some((jf: any) => jf.rename_object) ||
        Object.values(aggregations || {}).some((jf: any) => jf.rename_to)
      ) {
        const f = joinfield_renamer(joinFields, aggregations);
        calcRow = calcRow.map(f);
      }

      if (!this.canEnforceRls() && role && role > this.min_role_read) {
        //check ownership
        if (forPublic) return [];
        else if (this.ownership_field_id) {
          //already dealt with by changing where
        } else if (this.ownership_formula || this.name === "users") {
          calcRow = calcRow.filter((row: Row) =>
            this.is_owner(use_forUser, row)
          );
        } else return []; //no ownership
      }
      return calcRow;
    });
  }

  /**
   *
   */
  async slug_options(): Promise<
    Array<{ label: string; steps: Array<SlugStepType> }>
  > {
    const fields = this.fields;
    const unique_fields = fields.filter((f) => f.is_unique);
    const opts: Array<{ label: string; steps: Array<SlugStepType> }> = [];
    unique_fields.forEach((f: Field) => {
      const label =
        instanceOfType(f.type) && f.type.name === "String"
          ? `/slugify-${f.name}`
          : `/:${f.name}`;
      opts.push({
        label,
        steps: [
          {
            field: f.name,
            unique: true,
            transform:
              instanceOfType(f.type) && f.type.name === "String"
                ? "slugify"
                : null,
          },
        ],
      });
    });
    opts.unshift({ label: "", steps: [] });
    return opts;
  }

  /**
   *
   */
  static async allSlugOptions(): Promise<{
    [nm: string]: Array<{ label: string; steps: Array<SlugStepType> }>;
  }> {
    const tables = await Table.find({}, { cached: true });
    const options: {
      [nm: string]: Array<{ label: string; steps: Array<SlugStepType> }>;
    } = {};
    for (const table of tables) {
      options[table.name] = await table.slug_options();
    }
    return options;
  }

  /**
   *
   */
  async getTags(): Promise<Array<AbstractTag>> {
    const Tag = (await import("./tag.js")).default;
    return await Tag.findWithEntries({ table_id: this.id });
  }

  /**
   *
   */
  async getForeignTables(): Promise<Array<AbstractTable>> {
    const result = new Array<AbstractTable>();
    if (this.fields) {
      for (const field of this.fields) {
        if (field.is_fkey) {
          const refTable = Table.findOne({ name: field.reftable_name! });
          if (refTable) result.push(refTable);
        }
      }
    }
    return result;
  }

  getFormulaExamples(typename: string) {
    return get_formula_examples(
      typename,
      this.fields.filter((f) => !f.calculated)
    );
  }
  async repairCompositePrimary() {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");

    const primaryKeys = this.fields.filter((f) => f.primary_key);
    const nonSerialPKS = primaryKeys.some((f) => f.attributes?.NonSerial);
    const schemaPrefix = db.getTenantSchemaPrefix();
    if (primaryKeys.length == 0) {
      await db.query(
        `alter table ${schemaPrefix}"${this.name}" add column id ${
          db.serial_pk_sql_type || "serial"
        } primary key;`
      );
      await db.insert("_sc_fields", {
        table_id: this.id,
        name: "id",
        label: "ID",
        type: "Integer",
        attributes: {},
        required: true,
        is_unique: true,
        primary_key: true,
      });
    } else if (primaryKeys.length > 1) {
      await db.dropPrimaryKey(schemaPrefix, this.name, db.getTenantSchema());
      for (const field of this.fields) {
        if (field.primary_key) await field.update({ primary_key: false });
      }
      const { pk_type, pk_sql_type } = Table.pkSqlType(this.fields);

      await db.query(
        `alter table ${schemaPrefix}"${this.name}" add column id ${pk_sql_type} primary key;`
      );
      await db.insert("_sc_fields", {
        table_id: this.id,
        name: "id",
        label: "ID",
        type: pk_type,
        attributes: {},
        required: true,
        is_unique: true,
        primary_key: true,
      });
    } else if (nonSerialPKS) {
      //https://stackoverflow.com/questions/23578427/changing-primary-key-int-type-to-serial
      await db.query(`CREATE SEQUENCE ${schemaPrefix}"${this.name}_id_seq";`);
      await db.query(
        `ALTER SEQUENCE ${schemaPrefix}"${this.name}_id_seq" OWNED BY ${schemaPrefix}"${this.name}"."${this.pk_name}"`
      );
      await db.query(
        `SELECT setval('${schemaPrefix}"${this.name}_id_seq"', MAX(a."${this.pk_name}")) from ${schemaPrefix}"${this.name}" a`
      );
      await db.query(
        `ALTER TABLE ${schemaPrefix}"${this.name}" ALTER COLUMN "${this.pk_name}" SET DEFAULT nextval('${schemaPrefix}"${this.name}_id_seq"')`
      );
      const pk = this.getField(this.pk_name)!;
      const attrs = { ...pk.attributes };
      delete attrs.NonSerial;
      await pk.update({ attributes: attrs });
    }
    //limited refresh if we do not have a client
    if (!db.getRequestContext()?.client) await Table.state_refresh(true);
  }

  async move_include_fts_to_search_context() {
    if ((this.constructor as typeof Table).read_only)
      throw new Error("Read-only access");
    const include_fts_fields = this.fields.filter(
      (f: Field) => f.attributes?.include_fts
    );
    if (!include_fts_fields.length) return;
    let expressions: string[] = [];
    for (const ftsfield of include_fts_fields)
      expressions.push(
        `${ftsfield.name}?.${ftsfield?.attributes?.summary_field || "id"}||""`
      );
    const existing_ctx_field = this.getField("search_context");
    if (
      existing_ctx_field &&
      existing_ctx_field.stored &&
      existing_ctx_field.expression
    ) {
      await existing_ctx_field.update({
        expression:
          existing_ctx_field.expression +
          ' + " " + ' +
          expressions.join(' + " " + '),
      });
    } else {
      await Field.create({
        table: this,
        label: "Search context",
        name: "search_context",
        type: "String",
        calculated: true,
        expression: expressions.join(' + " " + '),
        stored: true,
      });
    }
    for (const ftsfield of this.fields)
      if (ftsfield.attributes?.include_fts) {
        ftsfield.attributes.include_fts = false;
        await ftsfield.update({
          attributes: ftsfield.attributes,
        });
      }
  }
}

/**
 * Copy a table out of the database as a JSON array, a chunk at a time. Each
 * row arrives as `{...},\n`, so the last two bytes are held back: the final
 * row's trailing comma becomes the closing bracket.
 */
async function* dump_table_to_json(tableName: string): AsyncGenerator<Buffer> {
  const client = db.pools_connections ? await db.getClient() : db;
  const rows = new PassThrough();
  let copyError: any;
  // the copy feeds `rows` while the loop below reads from it
  const copying = db.copyToJson!(rows, tableName, client).catch((e: any) => {
    copyError = e;
    rows.destroy(e);
  });
  try {
    yield Buffer.from("[");
    let held = Buffer.alloc(0);
    for await (const chunk of rows) {
      const buf = Buffer.concat([held, chunk as Buffer]);
      if (buf.length > 2) {
        held = Buffer.from(buf.subarray(buf.length - 2));
        yield buf.subarray(0, buf.length - 2);
      } else held = buf;
    }
    await copying;
    if (copyError) throw copyError;
    if (held.length === 2 && held[0] === 0x2c /* , */) yield Buffer.from("]\n");
    else if (held.length) yield Buffer.concat([held, Buffer.from("]")]);
    else yield Buffer.from("]");
  } finally {
    if (db.pools_connections) await client.release(true);
  }
}

// declaration merging
namespace Table {
  export type ParentRelations = {
    parent_relations: {
      key_field: Field;
      table?: Table;
      ontable?: Table;
    }[];
    parent_field_list: string[];
  };

  export type ChildRelations = {
    child_relations: {
      key_field: Field;
      table: Table;
    }[];
    child_field_list: string[];
  };

  export type RelationData = {
    relationTable: Table;
    relationField: Field;
  };
}

type ParentRelations = Table.ParentRelations;
type ChildRelations = Table.ChildRelations;
type RelationData = Table.RelationData;

export default Table;
