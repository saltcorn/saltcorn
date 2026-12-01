/**
 * File Database Access Layer
 * @category saltcorn-data
 * @module models/file
 * @subcategory models
 */

import { asyncMap } from "../utils.js";
import { getState, getAllTenants } from "../db/state.js";
import path from "path";
import fs from "fs";
import fsx from "fs-extended-attributes";
import Field from "./field.js";
import Table from "./table.js";
import db from "../db/index.js";
import { v4 as uuidv4 } from "uuid";
import { join, parse } from "path";
import {
  isS3Enabled as isS3StorageEnabled,
  listS3Folder,
  headObject as headS3Object,
  setObjectMetadata as setS3ObjectMetadata,
  deleteObject as deleteS3Object,
  copyObject as copyS3Object,
  uploadBuffer as uploadBufferToS3,
  downloadBuffer as downloadBufferFromS3,
  buildKeyFromRelative as buildS3KeyFromRelative,
  relativeKeyToPath as relativePathFromS3Key,
  getPublicFileUrl as getS3PublicFileUrl,
  publicUrlToRelativePath,
  type S3HeadResult,
  type S3ListResult,
} from "./internal/s3_helpers.js";
import { mkdir, unlink } from "fs/promises";
import type {
  Where,
  SelectOptions,
  Row,
  PartialSome,
} from "@saltcorn/db-common/internal";
import { renameSync, statSync, existsSync } from "fs";
import mimeTypes from "mime-types";
const { lookup } = mimeTypes;
import type User from "./user.js";
import { AbstractUser } from "@saltcorn/types/model-abstracts/abstract_user";
const posix = path.posix;
const fsp = fs.promises;
declare let window: any;

const ABSOLUTE_URL_RE = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//;

function xattr_set(fp: string, attrName: string, value: string): Promise<void> {
  return new Promise((resolve) => fsx.set(fp, attrName, value, resolve));
}
function xattr_get(fp: string, attrName: string): Promise<string> {
  return new Promise((resolve, reject) =>
    fsx.get(fp, attrName, (err: string | null, attrBuf: Buffer) => {
      if (err) reject(err);
      else resolve(attrBuf?.toString?.("utf8"));
    })
  );
}

const dirCache: Record<string, File[] | null | "building"> = {};
const enableDirCache: Record<string, boolean> = {};
const DEFAULT_MIN_ROLE_READ = 100;

// mobile-app helper: @capacitor/filesystem's writeFile() takes base64 data.
const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result as string;
      resolve(result.substring(result.indexOf(",") + 1));
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });

/**
 * File Descriptor class
 *
 * Architecture tips:
 * 1. Physically Saltcorn stores files on local filesystem of the server, where Saltcorn runs.
 * 2. The path to file store is defined in db.connectObj.file_store.
 * 3. List of files stored in _sc_files table in Saltcorn database.
 * 4. Each tenant has own file list and file storage.
 * 5. This class provides file descriptor and basic functions to manipulate with files.
 * @category saltcorn-data
 */
class File {
  static fixed_user: User | undefined = undefined;
  static sandbox_dir: string | undefined = undefined;
  filename: string;
  location: string;
  mime_super: string;
  mime_sub: string;
  uploaded_at: Date;
  size_kb: number;
  id?: number;
  user_id?: number;
  min_role_read: number;
  s3_store: boolean;
  isDirectory: boolean;

  /**
   * Constructor
   * @param o {object}
   */
  constructor(o: FileCfg) {
    this.filename = o.filename;
    this.location = o.location;
    this.uploaded_at =
      typeof o.uploaded_at === "string" || typeof o.uploaded_at === "number"
        ? new Date(o.uploaded_at)
        : o.uploaded_at;
    this.size_kb = o.size_kb;
    this.id = o.id;
    this.user_id = o.user_id;
    this.mime_super = o.mime_super;
    this.mime_sub = o.mime_sub;
    this.min_role_read = o.min_role_read;
    this.s3_store = !!o.s3_store;
    this.isDirectory = !!o.isDirectory;
    // TBD add checksum this.checksum = o.checksum;
  }

  /**
   * Select list of file descriptors
   * @param where
   * @param selectopts
   * @returns {Promise<*>}
   */
  static async find(
    where?: Where,
    selectopts: SelectOptions = {}
  ): Promise<Array<File>> {
    if (where?.inDB) {
      return [];
    }
    const useS3 = isS3StorageEnabled();
    if (useS3) {
      return await File.findInS3(where, selectopts);
    } else {
      const relativeSearchFolder = where?.folder || "/";
      const tenant = db.getTenantSchema();
      const absoluteFolder = File.normalise_in_base(
        db.connectObj.file_store,
        tenant,
        relativeSearchFolder
      );
      if (absoluteFolder === null) return [];
      this.check_sandbox(absoluteFolder);
      const files: File[] = [];
      const searcher = async (folder: string, recursive?: boolean) => {
        let fileNms: string[];
        try {
          fileNms = await fsp.readdir(
            folder,
            recursive ? { recursive: true } : undefined
          );
        } catch (e) {
          fileNms = [];
        }

        for (const name of fileNms) {
          if (
            (name[0] === "." && !where?.hiddenFiles) ||
            name.startsWith("_resized_")
          )
            continue;
          if (where?.ext) {
            if (!name.toLowerCase().endsWith(`.${where?.ext}`)) continue;
          }
          if (where?.search && path.basename(name).indexOf(where.search) < 0)
            continue;
          const f = await this.from_file_on_disk(
            path.basename(name),
            path.join(folder, path.dirname(name))
          );
          //if (recursive && f.isDirectory) await searcher(f.location, recursive);

          files.push(f);
        }
      };

      if (where?.filename) {
        files.push(
          await this.from_file_on_disk(where?.filename, absoluteFolder)
        );
      } else
        await searcher(absoluteFolder, !!where?.search || selectopts.recursive);

      let pred = (f: File) => true;
      const addPred = (p: Function) => {
        const oldPred = pred;
        pred = (f: File) => oldPred(f) && p(f);
      };
      if (where?.mime_super)
        addPred((f: File) => f.mime_super === where?.mime_super);
      if (where?.mime_sub) addPred((f: File) => f.mime_sub === where?.mime_sub);
      if (where?.isDirectory)
        addPred((f: File) => !!f.isDirectory === !!where?.isDirectory);
      return files.filter(pred);
    }
  }

  static async findImagesForBuilder(): Promise<
    Array<{ id: string; filename: string; location: string }>
  > {
    const images = await this.find(
      { mime_super: "image" },
      { recursive: true }
    );

    return images
      .filter((image) => !image.isDirectory)
      .map((image) => ({
        id: image.field_value,
        filename: image.path_to_serve,
        location: image.field_value,
      }));
  }

  static normalise(fpath: string): string {
    return path.normalize(fpath).replace(/^(\.\.(\/|\\|$))+/, "");
  }

  static normalise_in_base(
    trusted_base: string,
    ...unsafe_paths: string[]
  ): string | null {
    //normalise paths: legacy support for ../files/ paths
    const norm_paths = unsafe_paths.map((p) => File.normalise(p));
    // combine the paths via path.join() which also normalizes
    // traversal sequences
    const joined_path = path.join(trusted_base, ...norm_paths);
    // validate that the resulting path is still within the trusted
    // base
    if (joined_path.startsWith(trusted_base)) return joined_path;
    else return null;
  }

  /**
   * If a sandbox directory is configured on this (sub)class (via
   * File.subClass({ sandbox_dir })), ensure that the given absolute path lies
   * inside the sandbox directory (or is the sandbox directory itself). This is
   * used to confine untrusted code to a directory tree: any File method that
   * touches the filesystem routes the path it is about to access through this
   * guard. Throws if the path escapes the sandbox.
   *
   * Symlinks are resolved (on the longest existing prefix of the path) so that
   * a symlink inside the sandbox cannot be used to read or write outside of it.
   *
   * When no sandbox_dir is set this is a no-op and returns the path unchanged.
   * @param p absolute filesystem path that is about to be accessed
   * @returns the resolved path
   */
  static check_sandbox(p: string): string {
    const sandbox = this.sandbox_dir;
    if (!sandbox) return p;
    const resolvedSandbox = path.resolve(sandbox);
    const within = (candidate: string) =>
      candidate === resolvedSandbox ||
      candidate.startsWith(resolvedSandbox + path.sep);
    const resolved = path.resolve(p);
    // resolve symlinks on the longest existing prefix so a symlink cannot be
    // used to escape the sandbox
    let real = resolved;
    try {
      real = fs.existsSync(resolved)
        ? fs.realpathSync(resolved)
        : path.join(
            fs.realpathSync(path.dirname(resolved)),
            path.basename(resolved)
          );
    } catch (e) {
      // realpath failed (e.g. a parent does not exist yet) - fall back to the
      // lexical resolved path only
    }
    if (!within(resolved) || !within(real))
      throw new Error(
        `File access denied: ${p} is outside the sandbox directory`
      );
    return resolved;
  }

  /**
   * Instance-level sandbox guard. Reads the sandbox_dir from this instance's
   * (sub)class so that File instances created from a sandboxed subclass cannot
   * be used to access files outside the sandbox.
   * @param p path to check, defaults to this.location
   */
  private check_sandbox(p: string = this.location): string {
    return (this.constructor as typeof File).check_sandbox(p);
  }

  static isAbsoluteURL(value?: string): boolean {
    return typeof value === "string" && ABSOLUTE_URL_RE.test(value);
  }

  static fieldValueFromRelative(relPath?: string): string {
    if (!relPath) return relPath || "";
    const cleaned = relPath.replace(/^[\/]+/, "").replace(/\\/g, "/");
    return cleaned;
  }

  static relativePathFromFieldValue(value?: string): string | null {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed) return "";
    if (File.isAbsoluteURL(trimmed)) {
      if (isS3StorageEnabled()) {
        const rel = publicUrlToRelativePath(trimmed);
        if (rel) return rel;
      }
      return null;
    }
    const normalised = File.normalise(trimmed).replace(/\\/g, "/");
    return normalised.startsWith("/") ? normalised.slice(1) : normalised;
  }

  static normalizeFieldValueInput(value?: string): string {
    if (typeof value !== "string") return value || "";
    const relative = File.relativePathFromFieldValue(value);
    if (relative === null) return value.trim();
    return File.fieldValueFromRelative(relative);
  }

  static pathToServeUrl(
    value?: string,
    opts: {
      download?: boolean;
      filename?: string;
      targetPrefix?: string;
      preferDirect?: boolean;
    } = {}
  ): string {
    if (!value) return "";
    const trimmed = value.trim();
    if (File.isAbsoluteURL(trimmed)) return trimmed;
    const relative = File.relativePathFromFieldValue(trimmed);
    if (relative === null) return trimmed;
    if (isS3StorageEnabled()) {
      try {
        const direct = !!getState()?.getConfig("files_direct_s3_links");
        if (direct && opts.preferDirect !== false) {
          return getS3PublicFileUrl(relative, {
            download: opts.download,
            filename: opts.filename || posix.basename(relative),
          });
        }
      } catch (e) {
        // ignore and fall back to proxied serving
      }
    }
    const cleaned = File.fieldValueFromRelative(relative);
    const safePath = cleaned.replace(/^[\/]+/, "");
    const route = opts.download ? "download" : "serve";
    const prefix = opts.targetPrefix || "";
    return `${prefix}/files/${route}/${safePath}`;
  }
  static async rootFolder(): Promise<File> {
    if (isS3StorageEnabled()) return File.directoryFromS3Path("/");
    const tenant = db.getTenantSchema();

    return await this.from_file_on_disk(
      "/",
      path.join(db.connectObj.file_store, tenant)
    );
  }
  static absPathToServePath(absPath: string | number): string {
    if (isS3StorageEnabled()) {
      const rel = File.normalise(`${absPath}`);
      return rel.startsWith("/") ? rel.slice(1) : rel;
    }
    if (typeof absPath === "number") return `${absPath}`;
    const tenant = db.getTenantSchema();
    const s = absPath.replace(path.join(db.connectObj.file_store, tenant), "");
    return s[0] === "/" ? s.substring(1) : s;
  }

  get absolutePath(): string {
    const tenant = db.getTenantSchema();
    const safeDir = File.absPathToServePath(File.normalise(this.location));
    return this.check_sandbox(
      path.join(db.connectObj.file_store, tenant, safeDir)
    );
  }

  /**
   * get all directories in the root folder (tenant root dir for multi-tenant)
   * @param ignoreCache if a cache exists, ignore it
   * @returns
   */
  static async allDirectories(ignoreCache?: boolean): Promise<Array<File>> {
    if (isS3StorageEnabled()) {
      const { files } = await listS3Folder("/", { recursive: true });
      const dirs = new Set<string>(["/"]);
      for (const obj of files) {
        const relPath = obj.relativePath || "";
        const dirName = relPath.includes("/") ? posix.dirname(relPath) : "";
        if (!dirName || dirName === ".") continue;
        const parts = dirName.split("/").filter(Boolean);
        for (let i = 1; i <= parts.length; i++) {
          dirs.add(parts.slice(0, i).join("/"));
        }
      }
      return Array.from(dirs).map((dir) =>
        File.directoryFromS3Path(dir === "" ? "/" : dir)
      );
    }
    const tenant = db.getTenantSchema();
    // a sandboxed subclass must not use or populate the shared (per-tenant)
    // directory cache, which can contain directories outside the sandbox
    if (!ignoreCache && !this.sandbox_dir) {
      const cache = File.getDirCache();
      if (cache === "building") {
        return new Promise((resolve, reject) => {
          function go(waitms: number) {
            const cache = File.getDirCache();
            if (!cache)
              reject(new Error("Timeout in File.allDirectories cache"));
            else if (cache === "building") {
              if (waitms > 120 * 1000)
                reject(new Error("Timeout in File.allDirectories cache"));
              else
                setTimeout(() => {
                  go(waitms * 1.5);
                }, waitms);
            } else resolve(cache);
          }
          go(50);
        });
      } else if (cache) {
        return cache;
      } else if (enableDirCache[tenant]) {
        await File.reallyBuildDirCache();
        const cache = File.getDirCache();
        if (cache && cache !== "building") {
          return cache;
        }
      }
    }
    const root = path.join(db.connectObj.file_store, tenant);
    this.check_sandbox(root);
    const allPaths: string[] = [];
    const iterFolder = async (folder: string) => {
      allPaths.push(folder);
      const files = await fsp.readdir(folder, { withFileTypes: true });
      for (const f of files) {
        if (f.isDirectory()) await iterFolder(path.join(folder, f.name));
      }
    };
    await iterFolder(root);

    return await asyncMap(allPaths, async (p: string) => {
      let relnm = p.replace(root, "");
      if (relnm[0] === "/") relnm = relnm.slice(1);
      const fs = await this.find({ filename: relnm || "/" });
      return fs[0];
    });
  }

  static async buildDirCache() {
    enableDirCache[db.getTenantSchema()] = true;
  }
  static async reallyBuildDirCache() {
    dirCache[db.getTenantSchema()] = "building";
    dirCache[db.getTenantSchema()] = await File.allDirectories(true);
  }

  static getDirCache() {
    return dirCache[db.getTenantSchema()];
  }

  static destroyDirCache() {
    enableDirCache[db.getTenantSchema()] = false;
    dirCache[db.getTenantSchema()] = null;
  }

  private static async findInS3(
    where?: Where,
    selectopts: SelectOptions = {}
  ): Promise<Array<File>> {
    const folder = typeof where?.folder === "string" ? where.folder : "/";
    const recursive = !!selectopts.recursive || !!where?.search;
    const { files, directories } = await listS3Folder(folder, { recursive });
    const results: File[] = [];

    for (const dir of directories) {
      const dirFile = File.directoryFromS3Path(dir || "/");
      if (dirFile.filename?.startsWith(".") && !where?.hiddenFiles) continue;
      results.push(dirFile);
    }

    // resize-cache objects are hidden, like on disk (and not worth a HEAD request each)
    const headResults = await Promise.all(
      files
        .filter(
          (obj) => !posix.basename(obj.relativePath).startsWith("_resized_")
        )
        .map((obj) => headS3Object(obj.relativePath))
    );
    for (const head of headResults) {
      if (!head) continue;
      const file = File.fileFromS3Head(head);
      if (file.filename?.startsWith(".") && !where?.hiddenFiles) continue;
      results.push(file);
    }

    let filtered = results;
    if (where?.filename) {
      filtered = filtered.filter((f) => f.filename === where.filename);
    }
    if (where?.mime_super) {
      filtered = filtered.filter((f) => f.mime_super === where.mime_super);
    }
    if (where?.mime_sub) {
      filtered = filtered.filter((f) => f.mime_sub === where.mime_sub);
    }
    if (where?.isDirectory !== undefined) {
      filtered = filtered.filter(
        (f) => !!f.isDirectory === !!where.isDirectory
      );
    }
    if (where?.search) {
      filtered = filtered.filter((f) => f.filename.includes(where.search));
    }
    return filtered.sort((a, b) => a.filename.localeCompare(b.filename));
  }

  private static async findOneS3(where: Where | string): Promise<File | null> {
    if (typeof where === "string") {
      const safePath = File.normalise(where);
      const head = await headS3Object(safePath);
      return head ? File.fileFromS3Head(head) : null;
    }
    const results = await File.findInS3(where);
    return results[0] || null;
  }

  private static fileFromS3Head(info: S3HeadResult): File {
    const metadata = info.metadata || {};
    const mime =
      metadata.mime_super && metadata.mime_sub
        ? `${metadata.mime_super}/${metadata.mime_sub}`
        : File.nameToMimeType(metadata.filename || info.relativePath) || "";
    const [mime_super, mime_sub] = mime ? mime.split("/") : ["", ""];
    return new File({
      filename: metadata.filename || posix.basename(info.relativePath),
      location: info.relativePath,
      uploaded_at: info.lastModified || new Date(),
      size_kb: Math.max(1, Math.round((info.size || 0) / 1024)),
      mime_super,
      mime_sub,
      min_role_read: metadata.min_role_read || DEFAULT_MIN_ROLE_READ,
      user_id: metadata.user_id,
      s3_store: true,
    });
  }

  private static directoryFromS3Path(dirPath: string): File {
    const normalised = File.normalise(dirPath) || "/";
    const filename = normalised === "/" ? "/" : posix.basename(normalised);
    return new File({
      filename,
      location: normalised,
      uploaded_at: new Date(),
      size_kb: 0,
      mime_super: "",
      mime_sub: "",
      min_role_read: DEFAULT_MIN_ROLE_READ,
      s3_store: true,
      isDirectory: true,
    });
  }

  private static relativeS3Path(key: string): string {
    const normalised = File.normalise(key);
    const rel = relativePathFromS3Key(normalised);
    return rel.startsWith("/") ? rel.slice(1) : rel;
  }

  async is_symlink(): Promise<boolean> {
    this.check_sandbox();
    try {
      let stat = await fsp.lstat(this.location);
      return stat.isSymbolicLink();
    } catch (e) {
      throw new Error("File.is_symlink: File not found: " + this.location);
    }
  }

  static nameToMimeType(filepath: string): string | false {
    const filename = path.basename(filepath);
    if (filename && filename.endsWith(".py")) return "text/x-python";
    return lookup(filename);
  }

  static subClassIfTenant(): typeof File {
    const tenant = db.getTenantSchema();
    const isRoot = tenant === db.connectObj.default_schema;

    if (isRoot) return File;

    const fileStoreBase = path.join(db.connectObj.file_store, tenant);
    return File.subClass({ sandbox_dir: fileStoreBase });
  }

  static subClass({
    user,
    sandbox_dir,
  }: { user?: User; sandbox_dir?: string } = {}): typeof File {
    return class extends this {
      static fixed_user = user || undefined;
      static sandbox_dir = sandbox_dir || undefined;
    };
  }

  static async from_file_on_disk(
    name: string,
    absoluteFolder: string
  ): Promise<File> {
    this.check_sandbox(path.join(absoluteFolder, name));
    let stat;
    try {
      stat = await fsp.stat(path.join(absoluteFolder, name));
    } catch (e) {
      throw new Error("File.from_file_on_disk: File not found: " + name);
    }
    let min_role_read, user_id;
    try {
      min_role_read = +(await xattr_get(
        path.join(absoluteFolder, name),
        "user.saltcorn.min_role_read"
      ));
      if (isNaN(min_role_read)) min_role_read = 100;
    } catch (e) {
      min_role_read = 100;
    }
    try {
      const uid = await xattr_get(
        path.join(absoluteFolder, name),
        "user.saltcorn.user_id"
      );
      //console.log({ name, uid });

      user_id = +uid;
    } catch (e) {}

    const isDirectory = stat.isDirectory();
    const mimetype = File.nameToMimeType(name);
    const [mime_super, mime_sub] = mimetype ? mimetype.split("/") : ["", ""];
    return new this({
      filename: name,
      location: path.join(absoluteFolder, name),
      size_kb: Math.round(stat.size / 1024),
      uploaded_at: stat.birthtime,
      mime_super,
      mime_sub,
      user_id,
      isDirectory,
      min_role_read,
    });
  }

  /**
   * Select one file descriptor
   *
   * @param where
   * @returns {Promise<File|null>}
   */
  static async findOne(where: Where | string): Promise<File | null> {
    if (typeof where === "string") {
      // resize-cache files have no permissions of their own (they would default
      // to public); they are only served through /files/resize, which checks the original
      if (where.split(/[\\/]/).some((part) => part.startsWith("_resized_")))
        return null;
      const state = getState()!;
      const useS3 = isS3StorageEnabled();
      //legacy serving ids
      if (/^\d+$/.test(where)) {
        const legacy_file_id_locations = state?.getConfig(
          "legacy_file_id_locations"
        );
        //console.log("lfil", legacy_file_id_locations);

        if (legacy_file_id_locations?.[where]) {
          const legacy_file = await File.findOne(
            legacy_file_id_locations?.[where]
          );
          return legacy_file;
        }
      }

      if (useS3) {
        const relative = File.relativePathFromFieldValue(where);
        const lookup = relative === null ? where : relative;
        return await File.findOneS3(lookup);
      }
      const tenant = db.getTenantSchema();

      const safeDir = path.normalize(where).replace(/^(\.\.(\/|\\|$))+/, "");
      const absoluteFolder = path.join(
        db.connectObj.file_store,
        tenant,
        safeDir
      );
      const name = path.basename(absoluteFolder);
      const dir = path.dirname(absoluteFolder);
      try {
        return await this.from_file_on_disk(name, dir);
      } catch (e: any) {
        state?.log(2, e?.toString ? e.toString() : e);
        return null;
      }
    }
    const files = await this.find(where);
    return files.length > 0 ? files[0] : null;
  }

  /**
   * Create new folder
   * @param name
   * @param inFolder
   */
  static async new_folder(name: string, inFolder: string = ""): Promise<void> {
    if (isS3StorageEnabled()) {
      const folderName = File.normalise(name).replace(/\\/g, "/");
      const parent = File.normalise(inFolder).replace(/\\/g, "/");
      const target = [parent, folderName]
        .filter((s) => s && s !== ".")
        .join("/");
      const placeholder = target
        ? `${target.replace(/\/$/, "")}/.keep`
        : ".keep";
      await uploadBufferToS3(
        placeholder,
        Buffer.alloc(0),
        "application/octet-stream",
        {
          min_role_read: DEFAULT_MIN_ROLE_READ,
          filename: ".keep",
          mime_super: "application",
          mime_sub: "octet-stream",
        }
      );
      return;
    }
    const tenant = db.getTenantSchema();

    const safeDir = path.normalize(name).replace(/^(\.\.(\/|\\|$))+/, "");
    const safeInDir = path.normalize(inFolder).replace(/^(\.\.(\/|\\|$))+/, "");
    const absoluteFolder = path.join(
      db.connectObj.file_store,
      tenant,
      safeInDir,
      safeDir
    );
    this.check_sandbox(absoluteFolder);
    await mkdir(absoluteFolder, { recursive: true });

    return;
  }

  /**
   * Get path to serve
   */
  get path_to_serve(): string {
    if (this.s3_store) {
      const rel = File.normalise(this.location);
      return rel.startsWith("/") ? rel.slice(1) : rel;
    }
    const tenant = db.getTenantSchema();
    const s = this.location.replace(
      path.join(db.connectObj.file_store, tenant),
      ""
    );
    return s[0] === "/" ? s.substring(1) : s;
  }

  get field_value(): string {
    if (this.isDirectory) return this.path_to_serve;
    return File.fieldValueFromRelative(this.path_to_serve as string);
  }

  /**
   * Get current folder
   */
  get current_folder(): string {
    return path.dirname(this.path_to_serve);
  }
  /**
   * Update File descriptor
   *
   * @param id - primary key
   * @param row - row data
   * @returns {Promise<void>} no returns
   */
  static async update(id: number, row: Row): Promise<void> {
    await db.update("_sc_files", row, id);
  }

  /**
   * Set Min Role to read for file
   * @param min_role_read target Role for file to read
   */
  async set_role(min_role_read: number) {
    this.min_role_read = min_role_read;
    if (this.s3_store) {
      await this.persistS3Metadata();
      return;
    }
    if (this.id) {
      await File.update(this.id, { min_role_read });
    } else {
      this.check_sandbox();
      await xattr_set(
        this.location,
        "user.saltcorn.min_role_read",
        `${min_role_read}`
      );
    }
  }

  /**
   * Set user for file
   * @param user_id target user_id
   */
  async set_user(user_id: number) {
    this.user_id = user_id;
    if (this.s3_store) {
      await this.persistS3Metadata();
      return;
    }
    if (this.id) {
      await File.update(this.id, { user_id });
    } else {
      this.check_sandbox();
      await xattr_set(this.location, "user.saltcorn.user_id", `${user_id}`);
    }
  }

  private async persistS3Metadata() {
    if (!this.s3_store) return;
    await setS3ObjectMetadata(this.location, {
      min_role_read: this.min_role_read,
      user_id: this.user_id,
      mime_super: this.mime_super,
      mime_sub: this.mime_sub,
      filename: this.filename,
    });
  }

  /**
   * Rename file
   * @param filenameIn target file name
   */
  async rename(filenameIn: string): Promise<void> {
    const filename = File.normalise(filenameIn);
    if (this.s3_store) {
      const currentDir = this.location.includes("/")
        ? posix.dirname(this.location)
        : "";
      const newRel = currentDir
        ? `${currentDir}/${filename}`.replace(/\\/g, "/")
        : filename;
      await copyS3Object(this.location, newRel, {
        metadata: {
          min_role_read: this.min_role_read,
          user_id: this.user_id,
          mime_super: this.mime_super,
          mime_sub: this.mime_sub,
          filename,
        },
      });
      await deleteS3Object(this.location);
      await File.update_table_references(this.path_to_serve as string, newRel);
      this.location = newRel;
      this.filename = filename;
      return;
    }
    if (this.id) {
      await File.update(this.id, { filename });
    } else {
      const newPath = path.join(path.dirname(this.location), filename);
      this.check_sandbox(this.location);
      this.check_sandbox(newPath);
      await fsp.rename(this.location, newPath);
      await File.update_table_references(
        this.path_to_serve as string,
        path.join(path.dirname(this.path_to_serve), filename)
      );
      this.location = newPath;
      this.filename = filename;
    }
  }

  /**
   *
   * @param from
   * @param to
   */
  static async update_table_references(from: string, to: string) {
    const fileFields = await Field.find({ type: "File" }, { cached: true });
    const schema = db.getTenantSchemaPrefix();
    const targetValue = File.fieldValueFromRelative(to);
    const fromValues = new Set<string>([from]);
    if (isS3StorageEnabled()) {
      fromValues.add(File.fieldValueFromRelative(from));
    }
    for (const field of fileFields) {
      const table = Table.findOne({ id: field.table_id });
      if (table!.external || table!.provider_name) continue;
      for (const fromValue of fromValues) {
        await db.query(
          `update ${schema}"${db.sqlsanitize(table!.name)}" set "${
            field.name
          }" = $1 where "${field.name}" = $2`,
          [targetValue, fromValue]
        );
      }
    }
  }

  /**
   * Move file to other folder
   * @param newFolder target folder for file
   */
  async move_to_dir(newFolder: string): Promise<void> {
    const newFolderNormd = File.normalise(newFolder);
    if (this.s3_store) {
      const relative = newFolderNormd
        .replace(/\\/g, "/")
        .replace(/^(\/)+/, "")
        .replace(/\/$/, "");
      const newRel = relative ? `${relative}/${this.filename}` : this.filename;
      await copyS3Object(this.location, newRel, {
        metadata: {
          min_role_read: this.min_role_read,
          user_id: this.user_id,
          mime_super: this.mime_super,
          mime_sub: this.mime_sub,
          filename: this.filename,
        },
      });
      await deleteS3Object(this.location);
      await File.update_table_references(this.path_to_serve as string, newRel);
      this.location = newRel;
      return;
    }
    const tenant = db.getTenantSchema();

    const file_store = db.connectObj.file_store;
    const newPath = path.join(
      file_store,
      tenant,
      newFolderNormd,
      this.filename
    );
    this.check_sandbox(this.location);
    this.check_sandbox(newPath);
    await fsp.rename(this.location, newPath);
    await File.update_table_references(
      this.path_to_serve as string,
      path.join(newFolderNormd, this.filename)
    );
    this.location = newPath;
  }
  /**
   * Get absolute path to new file in db.connectObj.file_store.
   *
   * @param suggest - path to file inside file store. If undefined that autogenerated uudv4 is used.
   * @param renameIfExisting
   * @returns {string} - path to file
   */
  static get_new_path(suggest?: string, renameIfExisting?: boolean): string {
    const useS3 = isS3StorageEnabled();
    const tenant = db.getTenantSchema();

    if (useS3) {
      const relative = (suggest || uuidv4()).replace(/\\/g, "/");
      return buildS3KeyFromRelative(relative);
    }

    const file_store = db.connectObj.file_store;

    const newFnm = suggest || uuidv4();
    let newPath = join(file_store, tenant, newFnm);
    this.check_sandbox(newPath);
    if (renameIfExisting && fs.existsSync(newPath)) {
      const dir = path.dirname(newPath);

      const files_in_dir = new Set(fs.readdirSync(dir));
      for (let i = 1; i < 999999999; i++) {
        let newbase = newFnm;

        const ext = path.extname(newFnm);
        const filenoext = path.basename(newFnm, ext);
        const newFileName = `${filenoext}_${i}${ext}`;
        newbase = path.join(path.dirname(newFnm), newFileName);

        newPath = join(file_store, tenant, newbase);
        if (!files_in_dir.has(newFileName)) {
          break;
        }
      }
    }

    return newPath;
  }

  /**
   * Ensure that file_store path is physically exists in file system.
   * In reality just recursively creates full absolute path to db.connectObj.file_store.
   *
   * @returns {Promise<void>}
   */
  // TBD fs errors handling
  static async ensure_file_store(tenant_name?: string): Promise<void> {
    const file_store = db.connectObj.file_store;
    if (tenant_name) {
      await mkdir(path.join(file_store, tenant_name), { recursive: true });
      return;
    }
    if (!getState()?.getConfig("storage_s3_enabled")) {
      await mkdir(file_store, { recursive: true });
      const tenants = getAllTenants();
      for (const tenant of Object.keys(tenants)) {
        await mkdir(path.join(file_store, tenant), { recursive: true });
      }
    }
  }

  /**
   * Create new file
   * @param file
   * @param user_id
   * @param min_role_read
   * @param folder
   * @returns
   */
  static async from_req_files(
    file: {
      mimetype: string;
      name: string;
      mv: Function;
      size: number;
      s3object?: boolean;
    },
    user_id: number | undefined,
    min_role_read: number = 1,
    folder: string = "/"
  ): Promise<File> {
    if (Array.isArray(file)) {
      return (await asyncMap(file, (f: any) =>
        this.from_req_files(f, user_id, min_role_read, folder)
      )) as any;
    } else {
      // get path to file
      const newPath = this.get_new_path(path.join(folder, file.name), true);
      // set mime type
      const [mime_super, mime_sub] = file.mimetype.split("/");
      // move file in file system to newPath
      await file.mv(newPath);
      // create file
      return await this.create({
        filename: path.basename(newPath),
        location: newPath,
        uploaded_at: new Date(),
        size_kb: Math.round(file.size / 1024),
        user_id,
        mime_super,
        mime_sub,
        min_role_read,
        s3_store: !!file.s3object,
      });
    }
  }

  async get_contents(
    encoding?: "utf8" | "base64" | "base64url" | "hex" | "ascii"
  ): Promise<Buffer | string> {
    if (this.s3_store) {
      const buffer = await downloadBufferFromS3(this.location);
      return encoding
        ? (buffer.toString(encoding) as unknown as Buffer)
        : buffer;
    }
    this.check_sandbox();
    return await fsp.readFile(this.location, encoding);
  }
  /**
   * Create new file
   * @param name
   * @param mimetype
   * @param contents
   * @param user_id
   * @param min_role_read
   * @param folder
   * @returns
   */
  static async from_contents(
    name: string,
    mimetype: string,
    contents: string | Buffer | ArrayBuffer,
    user_id: number,
    min_role_read: number = 1,
    folder: string = "/"
  ): Promise<File> {
    // get path to file
    const newPath = this.get_new_path(path.join(folder, name), true);
    // set mime type
    const [mime_super, mime_sub] = mimetype.split("/");
    // move file in file system to newPath
    const contents1 =
      contents instanceof ArrayBuffer ? Buffer.from(contents) : contents;
    if (isS3StorageEnabled()) {
      const relativePath = File.relativeS3Path(newPath);
      await uploadBufferToS3(relativePath, Buffer.from(contents1), mimetype, {
        min_role_read,
        user_id,
        mime_super,
        mime_sub,
        filename: path.basename(name),
      });
      return await File.create({
        filename: path.basename(name),
        location: relativePath,
        uploaded_at: new Date(),
        size_kb: Math.round(contents1.length / 1024),
        user_id,
        mime_super,
        mime_sub,
        min_role_read,
        s3_store: true,
      });
    }
    this.check_sandbox(newPath);
    await fsp.writeFile(newPath, contents1);
    // create file
    const file = await this.create({
      filename: path.basename(newPath),
      location: newPath,
      uploaded_at: new Date(),
      size_kb: contents1.length,
      user_id,
      mime_super,
      mime_sub,
      min_role_read,
    });
    //file.location = File.absPathToServePath(file.location);
    return file;
  }

  async overwrite_contents(
    contents: string | Buffer | ArrayBuffer
  ): Promise<void> {
    const data =
      contents instanceof ArrayBuffer ? Buffer.from(contents) : contents;
    if (this.s3_store) {
      await uploadBufferToS3(this.location, Buffer.from(data), this.mimetype, {
        min_role_read: this.min_role_read,
        user_id: this.user_id,
        mime_super: this.mime_super,
        mime_sub: this.mime_sub,
        filename: this.filename,
      });
      return;
    }
    this.check_sandbox();
    await fsp.writeFile(this.location, data);
  }

  /**
   * Delete file
   * @returns {Promise<{error}>}
   */

  async delete(
    unlinker?: (arg0: File) => Promise<void>
  ): Promise<{ error: string } | void> {
    try {
      // delete file from database
      if (this.id) await db.deleteWhere("_sc_files", { id: this.id });
      // delete name and possible file from file system
      if (this.s3_store) {
        if (this.isDirectory) {
          const { files } = await listS3Folder(this.location, {
            recursive: true,
          });
          for (const obj of files) {
            await deleteS3Object(obj.relativePath);
          }
        } else {
          await deleteS3Object(this.location);
        }
        return;
      }
      this.check_sandbox();
      if (unlinker) await unlinker(this);
      else if (this.isDirectory) {
        //delete all resized before attempting to delete dir

        const fileNms = await fsp.readdir(this.location);

        for (const name of fileNms) {
          if (name.startsWith("_resized_"))
            await unlink(path.join(this.location, name));
        }

        await fsp.rm(this.location, { recursive: true });
      } else await unlink(this.location);
      if (db.reset_sequence) await db.reset_sequence("_sc_files");
      // reload file list cache
    } catch (e: any) {
      console.error(e);
      return { error: e.message };
    }
  }

  /**
   * MIME type of the file
   * @type {string}
   */
  get mimetype(): string {
    if (this.mime_super && this.mime_sub)
      return `${this.mime_super}/${this.mime_sub}`;
    else return "";
  }

  /**
   * Create file
   * @param f
   * @returns {Promise<File>}
   */
  static async create(f: FileCfg): Promise<File> {
    const file = new this(f);
    if (file.s3_store) {
      file.location = File.relativeS3Path(file.location);
      await file.persistS3Metadata();
    } else {
      await file.set_role(file.min_role_read);
      if (file.user_id) await file.set_user(file.user_id);
    }
    return file;
  }

  /**
   * This is a mobile-app function, it uploads a file to the saltcorn server.
   * @param file file to upload
   * @returns JSON response from POST 'file/upload'
   */
  static async upload(
    file: { blob: Blob; fileObj: any } | (Blob & { name?: string })
  ): Promise<any> {
    const state = getState()!;
    const serverUrl = state.mobileConfig?.server_path;
    if (!serverUrl) throw new Error("mobileConfig.server_path is not set");
    const url = `${serverUrl}/files/upload`;
    const csrfToken = state.mobileConfig?.csrfToken;
    // camera-captured files arrive wrapped as {blob, fileObj}; files picked
    // directly via <input type=file> are a plain Blob/File.
    const isWrapped = "blob" in file;
    const blob = isWrapped ? (file as any).blob : file;
    const filename = isWrapped
      ? (file as any).fileObj.name
      : (file as any).name;
    const headers: any = {
      "X-Requested-With": "XMLHttpRequest",
      "X-Saltcorn-Client": "mobile-app",
    };
    if (csrfToken) headers["CSRF-Token"] = csrfToken;
    // Uploaded via @capacitor/file-transfer, not fetch, to avoid a plugin
    // conflict that breaks file uploads. It needs a file on disk, so we
    // write the blob to a temp file and remove it once the upload is done.
    const { Filesystem, FileTransfer } = (globalThis as any).Capacitor.Plugins;
    const tmpPath = `upload_${Date.now()}_${filename}`;
    await Filesystem.writeFile({
      path: tmpPath,
      data: await blobToBase64(blob),
      directory: "CACHE", // Directory.Cache
    });
    try {
      const { uri } = await Filesystem.getUri({
        path: tmpPath,
        directory: "CACHE",
      });
      const result = await FileTransfer.uploadFile({
        url,
        path: uri,
        fileKey: "file",
        mimeType: blob.type,
        headers,
        webFetchExtra: { credentials: "include" },
      });
      const data = JSON.parse(result.response || "{}");
      return data.success;
    } finally {
      await Filesystem.deleteFile({ path: tmpPath, directory: "CACHE" }).catch(
        () => {}
      );
    }
  }

  /**
   * Uploads a file that already exists on disk, e.g. one shared into the
   * app from another app.
   * @param path - local path of the file to upload
   * @param filename - name to give the uploaded file
   * @param mimeType - file's mime type
   */
  static async uploadFromPath(
    path: string,
    filename: string,
    mimeType: string
  ): Promise<any> {
    const state = getState()!;
    const serverUrl = state.mobileConfig?.server_path;
    if (!serverUrl) throw new Error("mobileConfig.server_path is not set");
    const url = `${serverUrl}/files/upload`;
    const csrfToken = state.mobileConfig?.csrfToken;
    const headers: any = {
      "X-Requested-With": "XMLHttpRequest",
      "X-Saltcorn-Client": "mobile-app",
    };
    if (csrfToken) headers["CSRF-Token"] = csrfToken;
    const { FileTransfer } = (globalThis as any).Capacitor.Plugins;
    const result = await FileTransfer.uploadFile({
      url,
      path,
      fileKey: "file",
      mimeType,
      headers,
      webFetchExtra: { credentials: "include" },
    });
    const data = JSON.parse(result.response || "{}");
    return data.success;
  }

  static async set_xattr_of_existing_file(
    name: string,
    absoluteFolder: string,
    user: AbstractUser
  ): Promise<void> {
    if (!user.id)
      throw new Error("Unable to set the attributes, the user has no id");
    const file = await this.from_file_on_disk(name, absoluteFolder);
    await file.set_user(user.id);
    await file.set_role(user.role_id);
  }
}

namespace File {
  export type FileCfg = {
    filename: string;
    location: string;
    uploaded_at: string | number | Date;
    size_kb: number;
    id?: number;
    user_id?: number;
    mime_super: string;
    mime_sub: string;
    min_role_read: number;
    s3_store?: boolean;
    isDirectory?: boolean;
  };
}
type FileCfg = PartialSome<
  File,
  | "filename"
  | "location"
  | "uploaded_at"
  | "size_kb"
  | "mime_super"
  | "mime_sub"
  | "min_role_read"
>;

export default File;
