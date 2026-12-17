/**
 * Finds and rewrites the places where a stored setting refers to a view by
 * name, so that renaming the view can update them. Used by View.rename
 * @category saltcorn-data
 * @module models/view_references
 * @subcategory models
 */

/**
 * What renaming a view updates (or would update), by kind and name.
 * conflicts names the items that keep the view name in a format the new
 * name does not fit, such as "ChildList:name.table.field" with a "." in it
 */
export type ViewRenamePlan = {
  views: string[];
  pages: string[];
  library: string[];
  triggers: string[];
  menu_items: string[];
  settings: string[];
  conflicts: string[];
};

/** Keys whose string value names a view, plainly or as a legacy relation */
const VIEW_NAME_KEYS = new Set([
  "view",
  "view_name",
  "viewname",
  "show_view",
  "list_view",
  "empty_view",
  "view_to_create",
  "msgview",
  "msgform",
  "edit_view",
]);

/**
 * The view name in a legacy relation string such as "Own:name" or
 * "ChildList:name.table.field", read the way parse_view_select reads it.
 * A string without ":" is the view name itself
 * @param value
 * @returns view name, or undefined if the string is not a relation
 */
const viewNameInRelation = (value: string): string | undefined => {
  const colonSplit = value.split(":");
  if (colonSplit.length === 1) return value;
  const [type, rest] = colonSplit;
  switch (type) {
    case "Own":
    case "Independent":
      return rest;
    case "ChildList":
    case "OneToOneShow":
    case "ParentShow":
      return rest.split(".")[0];
  }
  return undefined;
};

/**
 * Rename the view in a plain name or legacy relation string
 * @returns the new string, or undefined if it does not refer to oldName
 */
const renameInRelation = (
  value: string,
  oldName: string,
  newName: string
): string | undefined => {
  if (value === oldName) return newName;
  const colon = value.indexOf(":");
  if (colon < 0 || viewNameInRelation(value) !== oldName) return undefined;
  const type = value.substring(0, colon);
  const rest = value.substring(colon + 1);
  return `${type}:${newName}${rest.substring(oldName.length)}`;
};

/**
 * Rename the view in an Edit destination, "name" or "name.<fkfield>"
 * @returns the new string, or undefined if it does not refer to oldName
 */
const renameInDestination = (
  value: string,
  oldName: string,
  newName: string
): string | undefined => {
  const dot = value.indexOf(".");
  const name = dot < 0 ? value : value.substring(0, dot);
  if (name !== oldName) return undefined;
  return dot < 0 ? newName : newName + value.substring(dot);
};

/**
 * Rename the view in a link URL "/view/name", which may have a query
 * string or more path after the name
 * @returns the new URL, or undefined if it does not link to oldName
 */
const renameInViewUrl = (
  url: string,
  oldName: string,
  newName: string
): string | undefined => {
  const prefix = "/view/";
  if (!url.startsWith(prefix)) return undefined;
  const rest = url.substring(prefix.length);
  const end = rest.search(/[?#/]/);
  const name = end < 0 ? rest : rest.substring(0, end);
  let decoded = name;
  try {
    decoded = decodeURIComponent(name);
  } catch {
    // not encoded
  }
  if (decoded !== oldName) return undefined;
  const encode = name !== oldName || /[?#/%]/.test(newName);
  return (
    prefix +
    (encode ? encodeURIComponent(newName) : newName) +
    (end < 0 ? "" : rest.substring(end))
  );
};

/**
 * Copy a stored setting (a view configuration, a layout, a trigger
 * configuration, the menu...) with every reference to the view oldName
 * changed to newName. The value passed in is not changed.
 * A reference is a string under one of the keys that hold view names
 * (as a plain name or a legacy relation string), an Edit destination
 * (view_when_done, formula_destinations[].view), a ListShowList subtables
 * key, or the URL of a link to a view that is not a formula.
 * Names in HTML, free URLs, formulas and code are not found.
 * @param value
 * @param oldName
 * @param newName
 * @returns the copy, how many references it changed, and how many of those
 * cannot be read back as newName because of its "." or ":"
 */
export const renameViewIn = (
  value: any,
  oldName: string,
  newName: string
): { value: any; count: number; conflicts: number } => {
  let count = 0;
  let conflicts = 0;
  const found = (renamed: string, readBack: string | undefined) => {
    count++;
    if (readBack !== newName) conflicts++;
    return renamed;
  };
  const walk = (v: any, parentKey?: string): any => {
    if (Array.isArray(v)) return v.map((item) => walk(item, parentKey));
    if (!v || typeof v !== "object") return v;
    const out: any = {};
    for (const [key, val] of Object.entries(v)) {
      let newKey = key;
      if (parentKey === "subtables") {
        const renamedKey = renameInRelation(key, oldName, newName);
        if (renamedKey !== undefined)
          newKey = found(renamedKey, viewNameInRelation(renamedKey));
      }
      if (typeof val !== "string") {
        out[newKey] = walk(val, key);
        continue;
      }
      let renamed: string | undefined;
      if (
        key === "view_when_done" ||
        (key === "view" && parentKey === "formula_destinations")
      ) {
        renamed = renameInDestination(val, oldName, newName);
        if (renamed !== undefined)
          renamed = found(renamed, renamed.split(".")[0]);
      } else if (VIEW_NAME_KEYS.has(key)) {
        renamed = renameInRelation(val, oldName, newName);
        // view segments without a separate relation are read as a
        // legacy relation string, even when the name is plain
        const readAsRelation =
          renamed !== newName || (key === "view" && !v.relation);
        if (renamed !== undefined)
          renamed = found(
            renamed,
            readAsRelation ? viewNameInRelation(renamed) : renamed
          );
      } else if (key === "url" && v.link_src === "View" && !v.isFormula?.url) {
        renamed = renameInViewUrl(val, oldName, newName);
        if (renamed !== undefined) renamed = found(renamed, newName);
      }
      out[newKey] = renamed === undefined ? val : renamed;
    }
    return out;
  };
  return { value: walk(value), count, conflicts };
};
