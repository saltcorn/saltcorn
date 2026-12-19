/**
 * Serving of files from the file store.
 *
 * Users can upload files, so a file must never run script on the Saltcorn
 * origin with the session of whoever opens it. Every route that sends file
 * store content for inline display has to go through serveStoredFile.
 * @category server
 * @module routes/serve_file
 * @subcategory routes
 */
import { createRequire } from "module";
const require = createRequire(import.meta.url);
import fs from "fs";
import createDOMPurify from "dompurify";
import File from "@saltcorn/data/models/file";
import { getState } from "@saltcorn/data/db/state";
import { Res } from "@saltcorn/types/base_types";

const htmlTypes = ["text/html", "application/xhtml+xml"];
const sanitizedTypes = ["image/svg+xml", "application/mathml+xml"];

// Types browsers never run script from when opened as a document. Everything
// else is sandboxed, including XML: it can contain XHTML or SVG script elements.
// PDF has to be here: the built-in viewer of Chrome does not work in a sandboxed
// document. JavaScript is shown as text when opened, and the CSP specification
// does not allow sandboxed responses as web workers.
const isInert = (mimetype: string): boolean =>
  (/^(image|audio|video|font)\//.test(mimetype) &&
    !mimetype.endsWith("+xml")) ||
  [
    "text/plain",
    "application/pdf",
    "application/javascript",
    "text/javascript",
  ].includes(mimetype);

// keep a policy already set by helmet, if enabled
const setSandbox = (res: Res, allow: string = ""): void => {
  const sandbox = `sandbox${allow ? ` ${allow}` : ""}`;
  const existing = (res as any).get("Content-Security-Policy");
  res.set(
    "Content-Security-Policy",
    existing ? `${existing};${sandbox}` : sandbox
  );
};

/**
 * Set the Cache-Control header for a file
 */
export const setFileCacheControl = (file: File, res: Res): void => {
  const cacheability = file.min_role_read === 100 ? "public" : "private";
  const maxAge = getState()!.getConfig("files_cache_maxage", 86400);
  res.set("Cache-Control", `${cacheability}, max-age=${maxAge}`);
};

/**
 * Send a local (not S3) file for inline display. The caller must already have
 * checked that the user may read the file.
 * @param file
 * @param res
 * @param user_id id of the requesting user, if any
 */
export const serveStoredFile = async (
  file: File,
  res: Res,
  user_id?: number
): Promise<void> => {
  const mimetype = file.mimetype.toLowerCase();
  setFileCacheControl(file, res);

  if (sanitizedTypes.includes(mimetype)) {
    // jsdom is heavy to load (~130ms) and only needed for svg/mathml
    // sanitization, so require it lazily rather than at module load.
    const { JSDOM } = require("jsdom");
    const DOMPurify = createDOMPurify(new JSDOM("").window);
    const contents = await fs.promises.readFile(file.location, "utf-8");
    res.type(mimetype);
    setSandbox(res);
    res.send(DOMPurify.sanitize(contents));
    return;
  }

  if (htmlTypes.includes(mimetype)) {
    if (getState()!.getConfig("file_serve_html")) res.type(mimetype);
    else if (user_id && user_id === file.user_id) {
      // Users see their own files rendered, but in an opaque origin: someone
      // else may have edited the file. No allow-same-origin here!
      res.type(mimetype);
      setSandbox(
        res,
        "allow-scripts allow-forms allow-popups allow-modals allow-downloads"
      );
    } else {
      // The sandbox is for browsers that cached the file as html from an older
      // version: a 304 response updates the policy, but not the type
      res.type("text/plain");
      setSandbox(res);
    }
  } else {
    res.type(mimetype);
    if (!isInert(mimetype)) setSandbox(res);
  }
  res.sendFile(file.location, { dotfiles: "allow" });
};
