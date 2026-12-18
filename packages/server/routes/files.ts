/**
 * Files Route
 * @category server
 * @module routes/files
 * @subcategory routes
 */

import { createRequire } from "module";
const require = createRequire(import.meta.url);
import Router from "express-promise-router";
import File from "@saltcorn/data/models/file";
import User from "@saltcorn/data/models/user";
import View from "@saltcorn/data/models/view";
import Form from "@saltcorn/data/models/form";
import { getState } from "@saltcorn/data/db/state";
import s3storage from "../s3storage.js";
// @ts-ignore
import resizer from "resize-with-sharp-or-jimp";
import db from "@saltcorn/data/db";

import { renderForm } from "@saltcorn/markup";
import {
  isAdmin,
  error_catcher,
  setTenant,
  is_relative_url,
  isAdminOrHasConfigMinRole,
  safe_redirect,
} from "./utils.js";
import {
  h1,
  div,
  text,
  script,
  style,
  link,
  domReady,
  img,
  a,
} from "@saltcorn/markup/tags";
import { editRoleForm, fileUploadForm } from "../markup/forms.js";
import { strictParseInt } from "@saltcorn/data/plugin-helper";
import {
  send_files_page,
  config_fields_form,
  save_config_from_form,
} from "../markup/admin.js";
import fs from "fs";
import path from "path";
import { ZipBuilder } from "@saltcorn/admin-models/models/zip";
import _am_backup from "@saltcorn/admin-models/models/backup";
const { extract } = _am_backup;
import createDOMPurify from "dompurify";
import { Req, Res } from "@saltcorn/types/base_types";
/**
 * @type {object}
 * @const
 * @namespace filesRouter
 * @category server
 * @subcategory routes
 */
const router = Router();
export default router;

router.use(
  error_catcher(async (req: Req, res: Res, next: any) => {
    const state = getState()!;
    const maintenanceModeEnabled = state.getConfig(
      "maintenance_mode_enabled",
      false
    );
    if (maintenanceModeEnabled && (!req.user || req.user!.role_id > 1)) {
      res.status(503).send("Page Unavailable: in maintenance mode");
      return;
    }
    next();
  })
);

const send_files_picker = async (
  folder: any,
  noSubdirs: any,
  inputId: any,
  req: Req,
  res: any,
  file_exts: any
) => {
  res.set("SaltcornModalWidth", "1200px");
  res.sendWrap(req.__("Please select a file"), {
    above: [
      script({
        src: `/static_assets/${db.connectObj.version_tag}/bundle.js`,
        defer: true,
      }),
      script(
        domReady(
          `$("head").append('${link({
            rel: "stylesheet",
            href: `/static_assets/${db.connectObj.version_tag}/bundle.css`,
          })}')`
        )
      ),
      div({
        id: "saltcorn-file-manager",
        full_manager: "false",
        folder: folder,
        input_id: inputId,
        ...(noSubdirs ? { no_subdirs: "true" } : {}),
        ...(file_exts ? { file_exts } : {}),
      }),
    ],
  });
};

router.get(
  "/picker",
  error_catcher(async (req: Req, res: Res) => {
    const { folder, input_id, no_subdirs, file_exts } = req.query;
    send_files_picker(folder, no_subdirs, input_id, req, res, file_exts);
  })
);

router.get(
  "/visible_entries",
  error_catcher(async (req: Req, res: Res) => {
    const role = req.user?.role_id ? req.user!.role_id : 100;
    const userId = req.user?.id;
    const min_role_edit_files = getState()!.getConfig("min_role_edit_files", 1);
    if (role > min_role_edit_files) {
      // check if there is a use_picker set
      let role_needed = min_role_edit_files;

      const all_views = (await View.find({}, { cached: true }))!;
      for (const view of all_views)
        if (JSON.stringify(view.configuration).includes('"use_picker":true'))
          role_needed = Math.max(role_needed, view.min_role);

      if (role > role_needed) {
        res.json({ error: "Not authorized" });
        return;
      }
    }
    const { dir, no_subdirs, file_exts } = req.query;
    const noSubdirs = no_subdirs === "true";
    const safeDir = File.normalise(dir || "/");
    const absFolder = File.normalise_in_base(
      db.connectObj.file_store,
      db.getTenantSchema(),
      dir || "/"
    );
    if (absFolder === null) {
      res.json({ error: "Invalid path" });
      return;
    }
    const dirOnDisk = await File.from_file_on_disk(
      path.basename(absFolder),
      path.dirname(absFolder)
    );
    if (dirOnDisk.min_role_read < role) {
      getState()!.log(5, `Directory denied. path=${dir} role=${role}`);
      res.json({ files: [], roles: [], directories: [] });
      return;
    }
    let rows = (
      await File.find({ folder: dir }, { orderBy: "filename" })
    ).filter((f: any) => {
      if (noSubdirs && f.isDirectory) return false;
      else return role <= f.min_role_read || (userId && userId === f.user_id);
    });
    const roles = await User.get_roles();
    if (!no_subdirs && safeDir && safeDir !== "/" && safeDir !== ".") {
      let dirname = path.dirname(safeDir);
      if (dirname === ".") dirname = "/";
      rows.unshift(
        new File({
          filename: "..",
          location: dirname,
          isDirectory: true,
          mime_super: "",
          mime_sub: "",
        } as any)
      );
    }

    for (const file of rows) {
      file.location = file.isDirectory ? file.path_to_serve : file.field_value;
    }
    if (file_exts) {
      const escapeRegex = (s: any) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(
        `\\.(${file_exts
          .split(",")
          .map((s: any) => escapeRegex(s.trim()))
          .join("|")})$`,
        "i"
      );
      rows = rows.filter((f: any) => re.test(f.location));
    }
    const directories = !noSubdirs
      ? (await File.allDirectories(true)).filter(
          (dir: any) => role <= dir.min_role_read
        )
      : [];
    for (const dir of directories) {
      dir.location = dir.path_to_serve;
    }
    res.json({ files: rows, roles, directories });
  })
);

/**
 * @name get
 * @function
 * @memberof module:routes/files~filesRouter
 * @function
 */
router.get(
  "/",
  isAdminOrHasConfigMinRole("min_role_edit_files"),
  error_catcher(async (req: Req, res: Res) => {
    // todo limit select from file by 10 or 20
    const { dir, search } = req.query;
    const safeDir = File.normalise(dir || "/");
    const rows = (await File.find(
      { folder: dir, search },
      { orderBy: "filename" }
    ))!;
    const roles = await User.get_roles();
    if (safeDir && safeDir !== "/" && safeDir !== ".") {
      let dirname = path.dirname(safeDir);
      if (dirname === ".") dirname = "/";
      rows.unshift(
        new File({
          filename: "..",
          location: dirname,
          isDirectory: true,
          mime_super: "",
          mime_sub: "",
        } as any)
      );
    }
    if (req.xhr) {
      for (const file of rows) {
        file.location = file.isDirectory
          ? file.path_to_serve
          : file.field_value;
      }
      const directories = await File.allDirectories(true);
      for (const file of directories) {
        file.location = file.path_to_serve;
      }
      res.json({ files: rows, roles, directories });
      return;
    }
    send_files_page({
      res,
      req,
      headers: [
        {
          script: `/static_assets/${db.connectObj.version_tag}/bundle.js`,
          defer: true,
        },
        {
          css: `/static_assets/${db.connectObj.version_tag}/bundle.css`,
        },
      ],
      active_sub: "Files",
      contents: {
        type: "card",
        contents: [
          div({ full_manager: "true", id: "saltcorn-file-manager" }),
          fileUploadForm(req, safeDir),
        ],
      },
    });
  })
);

/**
 * @name get/download/:id
 * @function
 * @memberof module:routes/files~filesRouter
 * @function
 */
router.get(
  "/download/*serve_path",
  error_catcher(async (req: Req, res: Res) => {
    const role = req.user && req.user!.id ? req.user!.role_id : 100;
    const user_id = req.user && req.user!.id;
    const serve_path = path.join(...req.params.serve_path);
    const file = (await File.findOne(serve_path))!;

    if (
      file &&
      (role <= file.min_role_read || (user_id && user_id === file.user_id))
    ) {
      if (file.s3_store) {
        await s3storage.redirectToObject(file, res, true);
        return;
      }
      res.type(file.mimetype);
      res.download(file.location, file.filename, { dotfiles: "allow" });
    } else {
      res
        .status(404)
        .sendWrap(req.__("Not found"), h1(req.__("File not found")));
    }
  })
);

router.post(
  "/download-zip",
  isAdminOrHasConfigMinRole("min_role_edit_files"),
  error_catcher(async (req: Req, res: Res) => {
    const role = req.user && req.user!.id ? req.user!.role_id : 100;
    const user_id = req.user && req.user!.id;
    const files = (req.body || {}).files;
    const location = (req.body || {}).location;

    res.type("application/zip");
    res.attachment(
      `${getState()!.getConfig("site_name", db.getTenantSchema())}-files.zip`
    );

    // streamed to the browser as it is built, so downloading a large folder
    // does not put the whole archive in memory first
    const zip = await ZipBuilder.toStream();
    const sent = new Promise<void>((resolve, reject) => {
      zip.stream!.on("error", reject);
      res.on("error", reject);
      res.on("finish", resolve);
      zip.stream!.pipe(res as any);
    });
    sent.catch((e) => zip.discard(e));
    try {
      for (const fileNm of files) {
        const file = (await File.findOne(path.join(location, fileNm)))!;
        if (
          file &&
          (role <= file.min_role_read || (user_id && user_id === file.user_id))
        ) {
          await zip.addLocalFile(path.basename(file.location), file.location);
        }
      }
      await zip.finish();
    } catch (e) {
      await zip.discard(e);
      throw e;
    }
    await sent;
  })
);

router.get(
  "/view/*serve_path",
  error_catcher(async (req: Req, res: Res) => {
    const role = req.user && req.user!.id ? req.user!.role_id : 100;
    const user_id = req.user && req.user!.id;
    const serve_path = path.join(...req.params.serve_path);
    const file = (await File.findOne(serve_path))!;
    const authorized =
      file &&
      (role <= file.min_role_read || (user_id && user_id === file.user_id));
    if (!file || !authorized) {
      res
        .status(404)
        .sendWrap(req.__("Not found"), h1(req.__("File not found")));
      return;
    }
    if (file.mime_super !== "image") {
      res.redirect(`/files/serve/${file.path_to_serve}`);
      return;
    }
    let imgSrc: any;
    if (file.s3_store) {
      try {
        imgSrc = await s3storage.getObjectUrl(file, false);
      } catch (e: any) {
        getState()!.log(3, e?.message || e);
        res.redirect(`/files/serve/${file.path_to_serve}`);
        return;
      }
    } else {
      imgSrc = `/files/serve/${file.path_to_serve}`;
    }
    const downloadUrl = `/files/download/${file.path_to_serve}`;
    res.sendWrap(req.__("Image preview"), {
      type: "card",
      contents: [
        div(
          { class: "mb-3" },
          a(
            { href: downloadUrl, class: "btn btn-secondary" },
            req.__("Download")
          )
        ),
        div(
          { class: "text-center" },
          img({
            src: imgSrc,
            alt: file.filename,
            style: "max-width: 100%; height: auto;",
          })
        ),
      ],
    });
  })
);

/**
 * @name get/serve/:id
 * @function
 * @memberof module:routes/files~filesRouter
 * @function
 */
router.get(
  "/serve/*serve_path",
  error_catcher(async (req: Req, res: Res) => {
    const serve_path = path.join(...req.params.serve_path);
    const role = req.user && req.user!.id ? req.user!.role_id : 100;
    const user_id = req.user && req.user!.id;
    //let file: any;
    //if (typeof strictParseInt(id) !== "undefined")
    const file = (await File.findOne(serve_path))!;

    if (
      file &&
      (role <= file.min_role_read || (user_id && user_id === file.user_id))
    ) {
      if (file.s3_store) {
        await s3storage.redirectToObject(file, res, false);
        return;
      }
      if (
        (file.mimetype === "text/html" ||
          file.mimetype === "application/xhtml+xml") &&
        !getState()!.getConfig("file_serve_html") &&
        user_id !== file.user_id
      )
        res.type("text/plain");
      else res.type(file.mimetype);
      const cacheability = file.min_role_read === 100 ? "public" : "private";
      const maxAge = getState()!.getConfig("files_cache_maxage", 86400);
      res.set("Cache-Control", `${cacheability}, max-age=${maxAge}`);
      if (
        file.mimetype === "image/svg+xml" ||
        file.mimetype === "application/mathml+xml"
      ) {
        // jsdom is heavy to load (~130ms) and only needed for svg/mathml
        // sanitization, so require it lazily rather than at module load.
        const { JSDOM } = require("jsdom");
        const window = new JSDOM("").window;
        const DOMPurify = createDOMPurify(window);
        const contents = await fs.promises.readFile(file.location, "utf-8");
        const clean = DOMPurify.sanitize(contents);
        res.send(clean);
        return;
      }
      res.sendFile(file.location, { dotfiles: "allow" });
    } else {
      getState()!.log(
        5,
        `File serve denied. path=${serve_path} file_exists=${!!file} file_min_role=${
          file?.min_role_read
        } role=${role} user_id=${user_id}`
      );
      res
        .status(404)
        .sendWrap(req.__("Not found"), h1(req.__("File not found")));
    }
  })
);

/**
 * @name get/resize/:id
 * @function
 * @memberof module:routes/files~filesRouter
 * @function
 */
router.get(
  "/resize/:width_str/:height_str/*serve_path",
  error_catcher(async (req: Req, res: Res) => {
    const role = req.user && req.user!.id ? req.user!.role_id : 100;
    const user_id = req.user && req.user!.id;
    const { width_str, height_str } = req.params;
    const serve_path = path.join(...req.params.serve_path);

    const file = (await File.findOne(serve_path))!;

    if (
      file &&
      (role <= file.min_role_read || (user_id && user_id === file.user_id))
    ) {
      const cacheability = file.min_role_read === 100 ? "public" : "private";
      const width = strictParseInt(width_str);
      const height =
        height_str && height_str !== "0" ? strictParseInt(height_str) : null;
      if (file.s3_store) {
        const resized = width
          ? await s3storage
              .resizeObject(file, width, height)
              .catch((e: any) => {
                getState()!.log(
                  2,
                  `S3 resize failed for ${file.location}: ${e.message || e}`
                );
                return null;
              })
          : null;
        // not an image, no width, or resize failed: serve the original
        if (!resized) {
          await s3storage.redirectToObject(file, res, false);
          return;
        }
        res.type(resized.mimetype);
        res.set("Cache-Control", `${cacheability}, max-age=86400`);
        res.sendFile(resized.location, { dotfiles: "allow" });
        return;
      }
      if (
        (file.mimetype === "text/html" ||
          file.mimetype === "application/xhtml+xml") &&
        !getState()!.getConfig("file_serve_html")
      )
        res.type("text/plain");
      else res.type(file.mimetype);

      res.set("Cache-Control", `${cacheability}, max-age=86400`);
      if (
        file.mimetype === "image/svg+xml" ||
        file.mimetype === "application/mathml+xml"
      ) {
        // jsdom is heavy to load (~130ms) and only needed for svg/mathml
        // sanitization, so require it lazily rather than at module load.
        const { JSDOM } = require("jsdom");
        const window = new JSDOM("").window;
        const DOMPurify = createDOMPurify(window);
        const contents = await fs.promises.readFile(file.location, "utf-8");
        const clean = DOMPurify.sanitize(contents);
        res.send(clean);
        return;
      }
      if (!width) {
        res.sendFile(file.location, { dotfiles: "allow" });
        return;
      }
      const basenm = path.join(
        path.dirname(file.location),
        "_resized_" + path.basename(file.location)
      );
      const fnm = `${basenm}_w${width}${height ? `_h${height}` : ""}`;
      if (!fs.existsSync(fnm)) {
        await resizer({
          fromFileName: file.location,
          width,
          height,
          toFileName: fnm,
        });
      }
      res.sendFile(fnm, { dotfiles: "allow" });
    } else {
      res
        .status(404)
        .sendWrap(req.__("Not found"), h1(req.__("File not found")));
    }
  })
);

/**
 * @name post/setrole/:id
 * @function
 * @memberof module:routes/files~filesRouter
 * @function
 */
router.post(
  "/setrole/*serve_path",
  isAdminOrHasConfigMinRole("min_role_edit_files"),
  error_catcher(async (req: Req, res: Res) => {
    const serve_path = path.join(...req.params.serve_path);
    const file = (await File.findOne(serve_path))!;
    const role = (req.body || {}).role;
    const roles = await User.get_roles();
    const roleRow = roles.find((r: any) => r.id === +role)!;

    if (roleRow && file) {
      await file.set_role(role);
    }

    res.redirect(
      file ? `/files?dir=${encodeURIComponent(file.current_folder)}` : "/files"
    );
  })
);

router.post(
  "/move/*serve_path",
  isAdminOrHasConfigMinRole("min_role_edit_files"),
  error_catcher(async (req: Req, res: Res) => {
    const serve_path = path.join(...req.params.serve_path);
    const file = (await File.findOne(serve_path))!;
    const new_path = (req.body || {}).new_path;

    if (file) {
      await file.move_to_dir(new_path);
    }
    if (req.xhr) {
      res.json({ success: "ok" });
      return;
    }
    res.redirect(
      file ? `/files?dir=${encodeURIComponent(file.current_folder)}` : "/files"
    );
  })
);

/**
 * @name post/setname/:id
 * @function
 * @memberof module:routes/files~filesRouter
 * @function
 */
router.post(
  "/setname/*serve_path",
  isAdminOrHasConfigMinRole("min_role_edit_files"),
  error_catcher(async (req: Req, res: Res) => {
    const serve_path = path.join(...req.params.serve_path);
    const filename = (req.body || {}).value;

    const file = (await File.findOne(serve_path))!;
    await file.rename(filename);

    res.redirect(`/files?dir=${encodeURIComponent(file.current_folder)}`);
  })
);

/**
 * @name post/unzip/:id
 * @function
 * @memberof module:routes/files~filesRouter
 * @function
 */
router.post(
  "/unzip/*serve_path",
  isAdminOrHasConfigMinRole("min_role_edit_files"),
  error_catcher(async (req: Req, res: Res) => {
    const serve_path = path.join(...req.params.serve_path);
    const filename = (req.body || {}).value;

    const file = (await File.findOne(serve_path))!;
    const dir = path.dirname(file.location);
    if (file) await extract(file.location, dir);
    res.redirect(`/files?dir=${encodeURIComponent(file.current_folder)}`);
  })
);

router.post(
  "/new-folder",
  isAdminOrHasConfigMinRole("min_role_edit_files"),
  error_catcher(async (req: Req, res: Res) => {
    const { name, folder } = req.body || {};
    await File.new_folder(name, folder);

    res.json({ success: "ok" });
  })
);

/**
 * @name post/upload
 * @function
 * @memberof module:routes/files~filesRouter
 * @function
 */
router.post(
  "/upload",
  setTenant,
  error_catcher(async (req: Req, res: Res) => {
    let { folder, sortBy, sortDesc } = req.body || {};
    let jsonResp: Record<string, any> = {};
    const min_role_upload = getState()!.getConfig("min_role_upload", 1);
    const role = req.user && req.user!.id ? req.user!.role_id : 100;
    let file_for_redirect: any;
    if (role > +min_role_upload) {
      if (!req.xhr) req.flash("warning", req.__("Not authorized"));
      else jsonResp = { error: "Not authorized" };
    } else if (!req.files || !req.files.file) {
      if (!req.xhr) req.flash("warning", req.__("No file found"));
      else jsonResp = { error: "No file found" };
    } else {
      const min_role_read =
        req.body || {} ? (req.body || {}).min_role_read || 1 : 1;
      const f = await File.from_req_files(
        req.files.file,
        req.user!.id,
        +min_role_read,
        folder ? File.normalise(folder) : undefined
      );
      const many = Array.isArray(f);
      file_for_redirect = many ? f[0] : f;
      const successMsg = req.__(
        `File %s uploaded`,
        many
          ? f.map((fl: any) => text(fl.filename)).join(", ")
          : text(f.filename)
      );
      const asLocation = (fl: any) =>
        File.fieldValueFromRelative(fl.path_to_serve);
      const asUrl = (fl: any) =>
        File.pathToServeUrl(asLocation(fl), { filename: fl.filename });
      if (!req.xhr) req.flash("success", successMsg);
      else
        jsonResp = {
          success: {
            filename: many ? f.map((fl: any) => fl.filename) : f.filename,
            location: many ? f.map(asLocation) : asLocation(f),
            url: many ? f.map(asUrl) : asUrl(f),
            msg: successMsg,
          },
        };
    }
    if (!req.xhr) {
      const sp = new URLSearchParams();
      if (file_for_redirect) sp.append("dir", file_for_redirect.current_folder);
      if (sortBy) sp.append("sortBy", sortBy);
      if (sortDesc) sp.append("sortDesc", sortDesc);
      const query = sp.toString();
      res.redirect(`/files${query ? `?${query}` : ""}`);
    } else res.json(jsonResp);
  })
);

/**
 * @name post/delete/:id
 * @function
 * @memberof module:routes/files~filesRouter
 * @function
 */
router.post(
  "/delete/*serve_path",
  isAdminOrHasConfigMinRole("min_role_edit_files"),
  error_catcher(async (req: Req, res: Res) => {
    const serve_path = path.join(...req.params.serve_path);
    const { redirect } = req.query;
    const f = (await File.findOne(serve_path))!;
    if (!f) {
      req.flash("error", req.__("File not found"));
      res.redirect("/files");
      return;
    }
    const result = await f.delete(
      f.s3_store ? s3storage.unlinkObject : (undefined as any)
    );
    if (result && result.error) {
      if (req.xhr) {
        const root = path.join(db.connectObj.file_store, db.getTenantSchema());
        res.json({
          error: (result.error as any).replaceAll(root, ""),
        });
        return;
      }
      req.flash("error", result.error);
    }
    if (!req.xhr)
      safe_redirect(
        res,
        redirect,
        `/files?dir=${encodeURIComponent(f.current_folder)}`
      );
    else res.json({ success: true });
  })
);

/**
 * S3 Storage settings form definition
 * @param {object} req request
 * @returns {Promise<Form>} form
 */
const storage_form = async (req: Req) => {
  return await config_fields_form({
    req,
    field_names: [
      "storage_s3_enabled",
      "storage_s3_bucket",
      "storage_s3_endpoint",
      "storage_s3_region",
      "storage_s3_access_key",
      "storage_s3_access_secret",
      "storage_s3_secure",
      "files_direct_s3_links",
    ],
    action: "/files/storage",
  });
};

/**
 * Show S3 Settings
 * @function
 * @memberof module:routes/admin~routes/adminRouter
 */
router.get(
  "/storage",
  isAdmin,
  error_catcher(async (req: Req, res: Res) => {
    const form = await storage_form(req);
    form.blurb = [
      `<div class="alert alert-warning">S3 storage is experimental</div>`,
    ];
    send_files_page({
      res,
      req,
      active_sub: "Storage",
      contents: {
        type: "card",
        title: req.__("Storage settings"),
        titleAjaxIndicator: true,
        contents: [renderForm(form, req.csrfToken())],
      },
    });
  })
);

/**
 * Update S3 Settings
 * @function
 * @memberof module:routes/admin~routes/adminRouter
 */
router.post(
  "/storage",
  isAdmin,
  error_catcher(async (req: Req, res: Res) => {
    const form = await storage_form(req);
    form.validate(req.body || {});
    if (form.hasErrors) {
      send_files_page({
        res,
        req,
        active_sub: "Storage",
        contents: {
          type: "card",
          title: req.__("Storage settings"),
          contents: [renderForm(form, req.csrfToken())],
        },
      });
    } else {
      await save_config_from_form(form);

      if (!req.xhr) {
        req.flash("success", req.__("Storage settings updated"));
        res.redirect("/files/storage");
      } else res.json({ success: "ok" });
    }
  })
);

/**
 * Files settings form definition
 * @param {object} req request
 * @returns {Promise<Form>} form
 */
const files_settings_form = async (req: Req) => {
  return await config_fields_form({
    req,
    field_names: [
      "min_role_upload",
      "file_accept_filter_default",
      "files_cache_maxage",
      // "files_direct_s3_links",
      "file_upload_debug",
      "file_upload_limit",
      "file_upload_timeout",
      "file_serve_html",
    ],
    action: "/files/settings",
  });
};

/**
 * Show Files Settings
 * @function
 * @memberof module:routes/admin~routes/adminRouter
 */
router.get(
  "/settings",
  isAdmin,
  error_catcher(async (req: Req, res: Res) => {
    const form = await files_settings_form(req);
    send_files_page({
      res,
      req,
      active_sub: "Settings",
      contents: {
        type: "card",
        titleAjaxIndicator: true,
        title: req.__("Files settings"),
        contents: [renderForm(form, req.csrfToken())],
      },
    });
  })
);

/**
 * Update Files Settings
 * @function
 * @memberof module:routes/admin~routes/adminRouter
 */
router.post(
  "/settings",
  isAdmin,
  error_catcher(async (req: Req, res: Res) => {
    const form = await files_settings_form(req);
    form.validate(req.body || {});
    if (form.hasErrors) {
      send_files_page({
        res,
        req,
        active_sub: "Settings",
        contents: {
          type: "card",
          title: req.__("Files settings"),
          contents: [renderForm(form, req.csrfToken())],
        },
      });
    } else {
      await save_config_from_form(form);

      if (!req.xhr) {
        req.flash("success", req.__("Files settings updated"));
        res.redirect("/files/settings");
      } else res.json({ success: "ok" });
    }
  })
);

const editableExtensions = [
  "html",
  "css",
  "js",
  "jsx",
  "ts",
  "tsx",
  "sql",
  "py",
  "bash",
  "sh",
  "txt",
  "json",
  "md",
  "yml",
];

/**
 * GET load the file editor
 */
router.get(
  "/edit/*serve_path",
  isAdminOrHasConfigMinRole("min_role_edit_files"),
  error_catcher(async (req: Req, res: Res) => {
    const role = req.user && req.user!.id ? req.user!.role_id : 100;
    const user_id = req.user && req.user!.id;
    const serve_path = path.join(...req.params.serve_path);
    const file = (await File.findOne(serve_path))!;
    if (
      file &&
      (role <= file.min_role_read || (user_id && user_id === file.user_id))
    ) {
      try {
        if (file.isDirectory) {
          res
            .status(400)
            .sendWrap(
              req.__("Error"),
              h1(req.__("File not editable")) +
                div(req.__("Directories cannot be edited"))
            );
          return;
        }
        const ext = path.extname(file.filename).toLowerCase().slice(1);
        if (!editableExtensions.includes(ext)) {
          res
            .status(400)
            .sendWrap(
              req.__("Error"),
              h1(req.__("File not editable")) +
                div(req.__("Files of this type cannot be edited"))
            );
          return;
        }
        const fileContent = await fs.promises.readFile(file.location, "utf8");
        const form = new Form({
          action: `/files/edit/${encodeURIComponent(serve_path)}`,
          onChange: "saveAndContinue(this)",
          submitLabel: req.__("Done"),
          noSubmitButton: true,
          noLabelCols: true,
          fields: [
            {
              name: "value",
              label: " ",
              input_type: "code",
              class: ["validate-statements", "enlarge-in-card"],
              attributes: {
                mode: `${file.mime_super}/${file.mime_sub}`,
              },
            },
          ],
          additionalButtons: [
            {
              label: req.__("Save"),
              id: "btnSaveId",
              class: "btn btn-primary",
              type: "submit",
            },
            {
              label: req.__("Close"),
              class: "btn btn-secondary ms-2",
              onclick: `location.href='/files?dir=${encodeURIComponent(
                file.current_folder
              )}'`,
            },
          ],
        });

        form.values = { value: fileContent };
        res.sendWrap(req.__("Edit file"), {
          above: [
            {
              type: "breadcrumbs",
              crumbs: [
                { text: req.__("Settings"), href: "/settings" },
                { text: req.__("Files"), href: "/files" },
                { text: req.__("Edit"), href: null },
              ],
            },
            {
              title: req.__("Editing %s", file.filename),
              type: "card",
              contents: renderForm(form, req.csrfToken()),
            },
          ],
        });
      } catch (err: any) {
        getState()!.log(3, `Error reading file ${serve_path}: ${err.message}`);
        res
          .status(500)
          .sendWrap(
            req.__("Error"),
            h1(req.__("Error reading file")) + div(err.message)
          );
      }
    } else {
      res
        .status(404)
        .sendWrap(req.__("Not found"), h1(req.__("File not found")));
    }
  })
);

/**
 * POST edit a file from the editor
 */
router.post(
  "/edit/*serve_path",
  isAdminOrHasConfigMinRole("min_role_edit_files"),
  error_catcher(async (req: Req, res: Res) => {
    const role = req.user && req.user!.id ? req.user!.role_id : 100;
    const user_id = req.user && req.user!.id;
    const serve_path = path.join(...req.params.serve_path);
    const file = (await File.findOne(serve_path))!;
    if (
      file &&
      (role <= file.min_role_read || (user_id && user_id === file.user_id))
    ) {
      try {
        if (file.isDirectory) {
          if (req.xhr) res.json({ error: "Directories cannot be edited" });
          else
            res
              .status(400)
              .sendWrap(
                req.__("Error"),
                h1(req.__("File not editable")) +
                  div(req.__("Directories cannot be edited"))
              );

          return;
        }
        const ext = path.extname(file.filename).toLowerCase().slice(1);
        if (!editableExtensions.includes(ext)) {
          if (req.xhr)
            res.json({ error: "Files of this type cannot be edited" });
          else
            res
              .status(400)
              .sendWrap(
                req.__("Error"),
                h1(req.__("File not editable")) +
                  div(req.__("Files of this type cannot be edited"))
              );
          return;
        }
        const newContent = req.body.value;
        await fs.promises.writeFile(file.location, newContent, "utf8");
        if (req.xhr) res.json({ success: true });
        else {
          const currentFolder = file.current_folder;
          res.redirect(`/files${currentFolder ? `?dir=${currentFolder}` : ""}`);
        }
      } catch (err: any) {
        getState()!.log(3, `Error writing file ${serve_path}: ${err.message}`);
        if (req.xhr) res.json({ error: err.message });
        else {
          req.flash("error", err.message);
          res.redirect(`/files/edit/${encodeURIComponent(serve_path)}`);
        }
      }
    } else {
      if (req.xhr) res.status(404).json({ error: "File not found" });
      else {
        req.flash("error", req.__("File not found"));
        res.redirect("/files");
      }
    }
  })
);
